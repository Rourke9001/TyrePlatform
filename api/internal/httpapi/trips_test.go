package httpapi_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sort"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/httpapi"
)

type tripUnitBody struct {
	VehicleID   string `json:"vehicleId"`
	FleetNumber string `json:"fleetNumber"`
}

type tripBody struct {
	ID     string       `json:"id"`
	Motive tripUnitBody `json:"motive"`
	Driver struct {
		UserID      string `json:"userId"`
		DisplayName string `json:"displayName"`
	} `json:"driver"`
	StartedAt string `json:"startedAt"`
	StartedBy *struct {
		UserID string `json:"userId"`
	} `json:"startedBy"`
	EndedAt  *string        `json:"endedAt"`
	Trailers []tripUnitBody `json:"trailers"`
}

type unitTripBody struct {
	Trip     *tripBody     `json:"trip"`
	PulledBy *tripUnitBody `json:"pulledBy"`
}

func plantHomedUnit(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID, kind string, depotID *uuid.UUID) uuid.UUID {
	t.Helper()
	id := plantRigUnit(t, ctx, admin, tenantID, kind)
	_, err := admin.Exec(ctx, `UPDATE app.vehicle SET home_depot_id = $2 WHERE id = $1`, id, depotID)
	require.NoError(t, err)
	return id
}

func startTripBody(motive, driver uuid.UUID, trailers ...uuid.UUID) string {
	ids := make([]string, 0, len(trailers))
	for _, tr := range trailers {
		ids = append(ids, tr.String())
	}
	raw, _ := json.Marshal(map[string]any{
		"motiveVehicleId": motive.String(), "driverUserId": driver.String(), "addTrailers": ids,
	})
	return string(raw)
}

func decodeTrip(t *testing.T, body []byte) tripBody {
	t.Helper()
	var trip tripBody
	require.NoError(t, json.Unmarshal(body, &trip))
	return trip
}

func unitTrip(t *testing.T, h http.Handler, tenantID, actor, unitID uuid.UUID) unitTripBody {
	t.Helper()
	rec := get(t, h, "/api/vehicles/"+unitID.String()+"/trip", tenantID.String(), actor.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var out unitTripBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &out))
	return out
}

func TestStartTripOpensATripAndAddsTrailers(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, horse, first := plantTenantWithHorseAndTrailer(t, ctx, admin, "trip-start")
	second := plantRigUnit(t, ctx, admin, tenantID, "TRAILER")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := post(t, h, "/api/trips", tenantID.String(), controller.String(), startTripBody(horse, driver, second, first))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	trip := decodeTrip(t, rec.Body.Bytes())
	require.Equal(t, horse.String(), trip.Motive.VehicleID)
	require.Equal(t, driver.String(), trip.Driver.UserID)
	require.NotNil(t, trip.StartedBy)
	require.Equal(t, controller.String(), trip.StartedBy.UserID)
	require.Nil(t, trip.EndedAt)
	require.Equal(t, []tripUnitBody{
		{second.String(), fleetNumberOf(t, ctx, admin, second)},
		{first.String(), fleetNumberOf(t, ctx, admin, first)},
	}, trip.Trailers, "the trailers in the order sent")

	panel := unitTrip(t, h, tenantID, controller, horse)
	require.NotNil(t, panel.Trip)
	require.Equal(t, trip.ID, panel.Trip.ID)
	require.Nil(t, panel.PulledBy)
	panel = unitTrip(t, h, tenantID, controller, first)
	require.NotNil(t, panel.PulledBy)
	require.Equal(t, horse.String(), panel.PulledBy.VehicleID)
	require.Equal(t, trip.ID, panel.Trip.ID)

	rec = get(t, h, "/api/my/trip", tenantID.String(), driver.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var mine struct {
		Trip *tripBody `json:"trip"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &mine))
	require.NotNil(t, mine.Trip)
	require.Equal(t, trip.ID, mine.Trip.ID)

	require.ElementsMatch(t,
		[]string{fleetNumberOf(t, ctx, admin, horse), fleetNumberOf(t, ctx, admin, first), fleetNumberOf(t, ctx, admin, second)},
		fleetNumbers(t, get(t, h, "/api/my/vehicles", tenantID.String(), driver.String())))
}

func TestStartTripClosesTheDriversOtherTrip(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, horse, _ := plantTenantWithHorseAndTrailer(t, ctx, admin, "trip-close")
	other := plantRigUnit(t, ctx, admin, tenantID, "HORSE")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := post(t, h, "/api/trips", tenantID.String(), controller.String(), startTripBody(horse, driver))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	first := decodeTrip(t, rec.Body.Bytes())
	rec = post(t, h, "/api/trips", tenantID.String(), controller.String(), startTripBody(other, driver))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())

	var ended *string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT ended_at::text FROM app.trip WHERE id = $1`, first.ID).Scan(&ended))
	require.NotNil(t, ended, "the driver's first trip ended when the second started")
	require.Nil(t, unitTrip(t, h, tenantID, controller, horse).Trip)
}

func TestADepotManagerSeesTheTripOfTheirTrailerBehindAnotherDepotsTruck(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "trip-pulled-away")
	mine := plantDepotWithVehicle(t, ctx, admin, tenantID).Depot
	elsewhere := plantDepotWithVehicle(t, ctx, admin, tenantID).Depot
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	manager := plantUser(t, ctx, admin, tenantID, auth.RoleDepotManager)
	joinDepot(t, ctx, admin, tenantID, manager, mine)
	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	horse := plantHomedUnit(t, ctx, admin, tenantID, "HORSE", &elsewhere)
	trailer := plantHomedUnit(t, ctx, admin, tenantID, "TRAILER", &mine)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	rec := post(t, h, "/api/trips", tenantID.String(), controller.String(), startTripBody(horse, driver, trailer))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	trip := decodeTrip(t, rec.Body.Bytes())

	panel := unitTrip(t, h, tenantID, manager, trailer)
	require.Equal(t, &tripUnitBody{horse.String(), fleetNumberOf(t, ctx, admin, horse)}, panel.PulledBy)
	require.NotNil(t, panel.Trip)
	require.Equal(t, trip.ID, panel.Trip.ID)
	require.Equal(t, http.StatusNotFound,
		get(t, h, "/api/vehicles/"+horse.String()+"/trip", tenantID.String(), manager.String()).Code,
		"the truck itself is another depot's unit")
}

func TestStartTripRefusals(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, horse, trailer := plantTenantWithHorseAndTrailer(t, ctx, admin, "trip-refuse")
	elsewhere := plantRigUnit(t, ctx, admin, tenantID, "HORSE")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	inactive := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	technician := plantUser(t, ctx, admin, tenantID, auth.RoleTechnician)
	_, err := admin.Exec(ctx, `UPDATE app.app_user SET active = false WHERE id = $1`, inactive)
	require.NoError(t, err)
	var rig uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.combination (tenant_id, motive_vehicle_id, effective_from)
		 VALUES ($1, $2, now() - interval '1 hour') RETURNING id`, tenantID, elsewhere).Scan(&rig))
	_, err = admin.Exec(ctx,
		`INSERT INTO app.combination_member (tenant_id, combination_id, vehicle_id, sequence)
		 VALUES ($1, $2, $3, 1), ($1, $2, $4, 2)`, tenantID, rig, elsewhere, trailer)
	require.NoError(t, err)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	cases := []struct {
		name, body, code, message string
	}{
		{"a trailer as the motive", startTripBody(trailer, driver), "TY028",
			"a trip is driven on a horse, rigid or light vehicle; " + fleetNumberOf(t, ctx, admin, trailer) + " is a trailer"},
		{"a trailer coupled elsewhere", startTripBody(horse, driver, trailer), "TY028",
			fleetNumberOf(t, ctx, admin, trailer) + " is coupled to " + fleetNumberOf(t, ctx, admin, elsewhere) +
				"; free it before adding it to this trip"},
		{"an inactive driver", startTripBody(horse, inactive), "TY028",
			displayNameOf(t, ctx, admin, inactive) + " is no longer active"},
		{"a driver whose role cannot capture", startTripBody(horse, technician), "invalid_submission",
			"driverUserId names a user whose role cannot capture inspections"},
		{"no motive", fmt.Sprintf(`{"driverUserId":%q}`, driver), "invalid_submission",
			"motiveVehicleId must be a uuid"},
		{"a trailer id that is not a uuid", fmt.Sprintf(`{"motiveVehicleId":%q,"driverUserId":%q,"addTrailers":["nope"]}`, horse, driver),
			"invalid_submission", "addTrailers[0] must be a uuid"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := post(t, h, "/api/trips", tenantID.String(), controller.String(), tc.body)
			require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
			ref := decodeRefusal(t, rec.Body.Bytes())
			require.Equal(t, tc.code, ref.Code)
			require.Equal(t, tc.message, ref.Message)
		})
	}
	var n int
	require.NoError(t, admin.QueryRow(ctx, `SELECT count(*) FROM app.trip WHERE tenant_id = $1`, tenantID).Scan(&n))
	require.Zero(t, n)
}

func TestEndTrip(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, horse, trailer := plantTenantWithHorseAndTrailer(t, ctx, admin, "trip-end")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := post(t, h, "/api/trips", tenantID.String(), controller.String(), startTripBody(horse, driver, trailer))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	trip := decodeTrip(t, rec.Body.Bytes())

	t.Run("the trip ends and the rig stays coupled", func(t *testing.T) {
		rec := post(t, h, "/api/trips/"+trip.ID+"/end", tenantID.String(), controller.String(), ``)
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		ended := decodeTrip(t, rec.Body.Bytes())
		require.NotNil(t, ended.EndedAt)
		require.Len(t, ended.Trailers, 1)
		var open int
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT count(*) FROM app.combination WHERE motive_vehicle_id = $1 AND effective_to IS NULL`, horse).Scan(&open))
		require.Equal(t, 1, open)
	})
	t.Run("a trip that has ended", func(t *testing.T) {
		rec := post(t, h, "/api/trips/"+trip.ID+"/end", tenantID.String(), controller.String(), ``)
		require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
		ref := decodeRefusal(t, rec.Body.Bytes())
		require.Equal(t, "TY028", ref.Code)
		require.Equal(t, "this trip has already ended; refresh to see who is on the truck now", ref.Message)
	})
	t.Run("a trip that does not exist", func(t *testing.T) {
		rec := post(t, h, "/api/trips/"+uuid.NewString()+"/end", tenantID.String(), controller.String(), ``)
		require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
		ref := decodeRefusal(t, rec.Body.Bytes())
		require.Equal(t, "TY012", ref.Code)
		require.Equal(t, "no such trip in this fleet", ref.Message)
	})
}

func TestTripRoutesAreCapabilityGated(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "trip-gate")
	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	technician := plantUser(t, ctx, admin, tenantID, auth.RoleTechnician)
	depot := plantDepotWithVehicle(t, ctx, admin, tenantID).Depot
	joinDepot(t, ctx, admin, tenantID, technician, depot)
	horse := plantHomedUnit(t, ctx, admin, tenantID, "HORSE", &depot)
	trip := plantTrip(t, ctx, admin, tenantID, horse, driver)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	for role, user := range map[auth.Role]uuid.UUID{auth.RoleDriver: driver, auth.RoleTechnician: technician} {
		require.Equal(t, http.StatusForbidden,
			post(t, h, "/api/trips", tenantID.String(), user.String(), startTripBody(horse, driver)).Code,
			"%s starts a trip", role)
		require.Equal(t, http.StatusForbidden,
			post(t, h, "/api/trips/"+trip.String()+"/end", tenantID.String(), user.String(), ``).Code,
			"%s ends a trip", role)
	}
	require.Equal(t, http.StatusForbidden, get(t, h, "/api/drivers", tenantID.String(), driver.String()).Code)
	require.Equal(t, http.StatusOK,
		get(t, h, "/api/vehicles/"+horse.String()+"/trip", tenantID.String(), technician.String()).Code)
	require.Equal(t, http.StatusForbidden, get(t, h, "/api/my/trip", tenantID.String(), technician.String()).Code)
}

func TestTripWritesAreDepotScoped(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "trip-depot")
	manager := plantUser(t, ctx, admin, tenantID, auth.RoleDepotManager)
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	busy := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	mineDepot := plantDepotWithVehicle(t, ctx, admin, tenantID).Depot
	elsewhereDepot := plantDepotWithVehicle(t, ctx, admin, tenantID).Depot
	joinDepot(t, ctx, admin, tenantID, manager, mineDepot)
	mine := plantHomedUnit(t, ctx, admin, tenantID, "HORSE", &mineDepot)
	away := plantHomedUnit(t, ctx, admin, tenantID, "HORSE", &elsewhereDepot)
	awayTrailer := plantHomedUnit(t, ctx, admin, tenantID, "TRAILER", &elsewhereDepot)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	count := func(t *testing.T, where string, args ...any) (n int) {
		t.Helper()
		require.NoError(t, admin.QueryRow(ctx, `SELECT count(*) FROM app.trip WHERE `+where, args...).Scan(&n))
		return n
	}

	t.Run("a manager starts no trip on another depot's truck", func(t *testing.T) {
		rec := post(t, h, "/api/trips", tenantID.String(), manager.String(), startTripBody(away, driver))
		require.Equal(t, http.StatusNotFound, rec.Code, rec.Body.String())
		require.Equal(t, "no such unit in this fleet", decodeRefusal(t, rec.Body.Bytes()).Message)
		require.Zero(t, count(t, `vehicle_id = $1`, away))
	})

	awayTrip := plantTrip(t, ctx, admin, tenantID, away, busy)
	t.Run("a manager does not end another depot's trip", func(t *testing.T) {
		rec := post(t, h, "/api/trips/"+awayTrip.String()+"/end", tenantID.String(), manager.String(), ``)
		require.Equal(t, http.StatusNotFound, rec.Code, rec.Body.String())
		require.Equal(t, "no such trip in this fleet", decodeRefusal(t, rec.Body.Bytes()).Message)
		require.Equal(t, 1, count(t, `id = $1 AND ended_at IS NULL`, awayTrip))
	})

	var mineTrip tripBody
	t.Run("a manager adds another depot's trailer to their own truck's trip", func(t *testing.T) {
		rec := post(t, h, "/api/trips", tenantID.String(), manager.String(), startTripBody(mine, driver, awayTrailer))
		require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
		mineTrip = decodeTrip(t, rec.Body.Bytes())
	})
	t.Run("a driver on another depot's trip stays on it", func(t *testing.T) {
		rec := post(t, h, "/api/trips", tenantID.String(), manager.String(), startTripBody(mine, busy))
		require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
		ref := decodeRefusal(t, rec.Body.Bytes())
		require.Equal(t, "invalid_submission", ref.Code)
		require.Equal(t, "driverUserId is on the trip with "+fleetNumberOf(t, ctx, admin, away)+
			", outside your depots; end it there first", ref.Message)
		require.Equal(t, 2, count(t, `id IN ($1, $2) AND ended_at IS NULL`, awayTrip, mineTrip.ID), "both trips are still open")
	})
	t.Run("a controller ends any depot's trip", func(t *testing.T) {
		rec := post(t, h, "/api/trips/"+awayTrip.String()+"/end", tenantID.String(), controller.String(), ``)
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	})
}

func TestAUnitThatLeavesTheDepotDuringTheWriteIsRefused(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	for _, tt := range []struct {
		name  string
		path  string
		thing string
		wrote string
		body  func(horse, trailer, driver uuid.UUID) string
	}{
		{"starting a trip", "/api/trips", "unit", "app.trip WHERE", func(horse, _, driver uuid.UUID) string {
			return startTripBody(horse, driver)
		}},
		{"creating a rig", "/api/combinations", "unit", "app.combination WHERE", func(horse, trailer, _ uuid.UUID) string {
			return fmt.Sprintf(`{"motiveVehicleId":%q,"towed":[{"vehicleId":%q}]}`, horse, trailer)
		}},
		{"setting its status", "/api/vehicles/{unit}/status", "unit", "app.vehicle WHERE status = 'PARKED' AND", func(_, _, _ uuid.UUID) string {
			return `{"status":"PARKED"}`
		}},
		{"scheduling its inspection", "/api/vehicles/{unit}/inspection-tasks", "unit", "app.inspection_task WHERE", func(_, _, _ uuid.UUID) string {
			return `{}`
		}},
		{"recording its odometer", "/api/vehicles/{unit}/odometer-readings", "unit", "app.vehicle_odometer_reading WHERE", func(_, _, _ uuid.UUID) string {
			return odometerBody("2026-01-15", 55000)
		}},
		{"voiding its inspection", "/api/inspections/{inspection}/void", "inspection", "app.inspection WHERE state = 'VOIDED' AND", func(_, _, _ uuid.UUID) string {
			return `{"reason":"wrong unit"}`
		}},
		{"taking a tyre off it", "/api/fitments/{fitment}/remove", "fitment", "app.fitment WHERE removed_at IS NOT NULL AND", func(_, _, _ uuid.UUID) string {
			return `{"reason":"WORN","treadMm":"4.0","odometer":1200}`
		}},
		{"fitting a tyre to it", "/api/vehicles/{unit}/fitments", "unit", "app.fitment WHERE fitted_odometer = 1200 AND", func(_, _, _ uuid.UUID) string {
			return `{"tyreId":"{tyre}","positionId":"{position}","treadMm":"9.0","mountOrientation":"MARK_OUTBOARD","odometer":1200}`
		}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			tenantID, _ := plantTenant(t, ctx, admin, "scope-race")
			mine := plantDepotWithVehicle(t, ctx, admin, tenantID).Depot
			elsewhere := plantDepotWithVehicle(t, ctx, admin, tenantID).Depot
			manager := plantUser(t, ctx, admin, tenantID, auth.RoleDepotManager)
			joinDepot(t, ctx, admin, tenantID, manager, mine)
			driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
			horse := plantHomedUnit(t, ctx, admin, tenantID, "HORSE", &mine)
			trailer := plantHomedUnit(t, ctx, admin, tenantID, "TRAILER", &mine)
			var inspection uuid.UUID
			require.NoError(t, admin.QueryRow(ctx,
				`INSERT INTO app.inspection (tenant_id, vehicle_id, user_id, client_uuid, started_at, submitted_at, odometer)
				 VALUES ($1, $2, $3, $4, now(), now(), 1000) RETURNING id`,
				tenantID, horse, driver, uuid.New()).Scan(&inspection))
			plantRemovalReasons(t, ctx, admin, tenantID, "WORN")
			fitment := fitTyreViaActor(t, ctx, s, tenantID, manager,
				plantTyre(t, ctx, admin, tenantID, "RACE-"+uuid.NewString()[:8], nil), horse,
				plantSteerPosition(t, ctx, admin, tenantID, horse, "LEFT"), "9.0", "MARK_OUTBOARD", int64Ptr(1000))
			ids := strings.NewReplacer("{unit}", horse.String(), "{inspection}", inspection.String(), "{fitment}", fitment.String(),
				"{tyre}", plantTyre(t, ctx, admin, tenantID, "STOCK-"+uuid.NewString()[:8], nil).String(),
				"{position}", plantSteerPosition(t, ctx, admin, tenantID, horse, "RIGHT").String())

			move, err := admin.Begin(ctx)
			require.NoError(t, err)
			t.Cleanup(func() { _ = move.Rollback(context.Background()) })
			_, err = move.Exec(ctx, `UPDATE app.vehicle SET home_depot_id = $2 WHERE id = $1`, horse, elsewhere)
			require.NoError(t, err)

			done := make(chan *httptest.ResponseRecorder, 1)
			go func() {
				done <- post(t, h, ids.Replace(tt.path), tenantID.String(), manager.String(), ids.Replace(tt.body(horse, trailer, driver)))
			}()
			awaitWaiterOn(t, ctx, admin, move)
			require.NoError(t, move.Commit(ctx))

			rec := <-done
			require.Equal(t, http.StatusNotFound, rec.Code, rec.Body.String())
			require.Equal(t, "no such "+tt.thing+" in this fleet", decodeRefusal(t, rec.Body.Bytes()).Message)
			var rows int
			require.NoError(t, admin.QueryRow(ctx,
				`SELECT count(*) FROM `+tt.wrote+` tenant_id = $1`, tenantID).Scan(&rows))
			require.Zero(t, rows)
		})
	}
}

func TestDriversListsCapturersAndTheirTrips(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, horse, _ := plantTenantWithHorseAndTrailer(t, ctx, admin, "trip-drivers")
	manager := plantUser(t, ctx, admin, tenantID, auth.RoleDepotManager)
	homeDepot := plantDepotWithVehicle(t, ctx, admin, tenantID).Depot
	otherDepot := plantDepotWithVehicle(t, ctx, admin, tenantID).Depot
	joinDepot(t, ctx, admin, tenantID, manager, homeDepot)
	onTrip := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	joinDepot(t, ctx, admin, tenantID, onTrip, otherDepot)
	idle := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	orgAdmin := plantUser(t, ctx, admin, tenantID, auth.RoleOrgAdmin)
	technician := plantUser(t, ctx, admin, tenantID, auth.RoleTechnician)
	inactive := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	_, err := admin.Exec(ctx, `UPDATE app.app_user SET active = false WHERE id = $1`, inactive)
	require.NoError(t, err)
	plantTrip(t, ctx, admin, tenantID, horse, onTrip)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := get(t, h, "/api/drivers", tenantID.String(), manager.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var drivers []struct {
		UserID string        `json:"userId"`
		OnTrip *tripUnitBody `json:"onTrip"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &drivers))
	got := map[string]*tripUnitBody{}
	for _, d := range drivers {
		got[d.UserID] = d.OnTrip
	}
	require.ElementsMatch(t,
		[]string{onTrip.String(), idle.String(), controller.String(), orgAdmin.String(), manager.String()},
		keys(got), "active users who can capture, a driver homed in another depot among them")
	require.NotNil(t, got[onTrip.String()])
	require.Equal(t, horse.String(), got[onTrip.String()].VehicleID)
	require.Nil(t, got[idle.String()])
	require.NotContains(t, keys(got), technician.String())
	require.NotContains(t, keys(got), inactive.String())
}

func keys(m map[string]*tripUnitBody) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	return out
}

func TestUnitTripCrossTenantIsInvisible(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	_, horseA, _ := plantTenantWithHorseAndTrailer(t, ctx, admin, "trip-xten-a")
	tenantB, _ := plantTenant(t, ctx, admin, "trip-xten-b")
	controllerB := plantUser(t, ctx, admin, tenantB, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := get(t, h, "/api/vehicles/"+horseA.String()+"/trip", tenantB.String(), controllerB.String())
	require.Equal(t, http.StatusNotFound, rec.Code, rec.Body.String())
	require.Equal(t, "no such unit in this fleet", decodeRefusal(t, rec.Body.Bytes()).Message)
}

const (
	endOfYesterday  = `(app.tenant_today(t.timezone)::timestamp AT TIME ZONE t.timezone) - interval '1 microsecond'`
	thisMorning     = `(app.tenant_today(t.timezone)::timestamp + interval '6 hours') AT TIME ZONE t.timezone`
	endOfToday      = `((app.tenant_today(t.timezone) + 1)::timestamp AT TIME ZONE t.timezone) - interval '1 microsecond'`
	startOfTomorrow = `(app.tenant_today(t.timezone) + 1)::timestamp AT TIME ZONE t.timezone`
)

func plantTaskDue(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID, id, unit uuid.UUID, instant string) {
	t.Helper()
	_, err := admin.Exec(ctx, `
		INSERT INTO app.inspection_task (id, tenant_id, vehicle_id, due_at, created_at)
		SELECT $2, t.id, $3, (`+instant+`), now() - interval '12 hours'
		  FROM app.tenant t WHERE t.id = $1`, tenantID, id, unit)
	require.NoError(t, err)
}

type tripBlockerBody struct {
	TaskID      string `json:"taskId"`
	FleetNumber string `json:"fleetNumber"`
	DueAt       string `json:"dueAt"`
}

func tripBlockers(t *testing.T, h http.Handler, tenantID, actor, motive uuid.UUID, added ...string) []tripBlockerBody {
	t.Helper()
	path := "/api/vehicles/" + motive.String() + "/trip-blockers"
	if len(added) > 0 {
		path += "?addTrailers=" + strings.Join(added, ",")
	}
	rec := get(t, h, path, tenantID.String(), actor.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var out []tripBlockerBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &out))
	return out
}

func taskIDs(blockers []tripBlockerBody) []string {
	ids := make([]string, 0, len(blockers))
	for _, b := range blockers {
		ids = append(ids, b.TaskID)
	}
	return ids
}

func TestStartTripIsBlockedByADueInspection(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, horse, trailer := plantTenantWithHorseAndTrailer(t, ctx, admin, "trip-gate-due")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	horseTask, trailerTask := uuid.New(), uuid.New()
	plantTaskDue(t, ctx, admin, tenantID, horseTask, horse, endOfYesterday)
	plantTaskDue(t, ctx, admin, tenantID, trailerTask, trailer, endOfToday)

	t.Run("the refusal names the unit and the day", func(t *testing.T) {
		var yesterday string
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT (app.tenant_today(timezone) - 1)::text FROM app.tenant WHERE id = $1`, tenantID).Scan(&yesterday))
		rec := post(t, h, "/api/trips", tenantID.String(), controller.String(), startTripBody(horse, driver))
		require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
		ref := decodeRefusal(t, rec.Body.Bytes())
		require.Equal(t, "TY028", ref.Code)
		require.Equal(t, "a trip cannot start before its due inspections are done: "+
			fleetNumberOf(t, ctx, admin, horse)+" due "+yesterday, ref.Message)
		var n int
		require.NoError(t, admin.QueryRow(ctx, `SELECT count(*) FROM app.trip WHERE tenant_id = $1`, tenantID).Scan(&n))
		require.Zero(t, n)
	})
	t.Run("the list names the truck's own task", func(t *testing.T) {
		got := tripBlockers(t, h, tenantID, controller, horse)
		require.Len(t, got, 1)
		require.Equal(t, horseTask.String(), got[0].TaskID)
		require.Equal(t, fleetNumberOf(t, ctx, admin, horse), got[0].FleetNumber)
		require.NotEmpty(t, got[0].DueAt)
	})
	t.Run("an added trailer's task follows the truck's", func(t *testing.T) {
		require.Equal(t, []string{horseTask.String(), trailerTask.String()},
			taskIDs(tripBlockers(t, h, tenantID, controller, horse, trailer.String())))
	})
	t.Run("a driver may not read the list", func(t *testing.T) {
		require.Equal(t, http.StatusForbidden,
			get(t, h, "/api/vehicles/"+horse.String()+"/trip-blockers", tenantID.String(), driver.String()).Code)
	})
}

func TestADueInspectionBlocksNoTripWhileTheSettingIsOff(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, horse, trailer := plantTenantWithHorseAndTrailer(t, ctx, admin, "trip-gate-off")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	plantTaskDue(t, ctx, admin, tenantID, uuid.New(), horse, endOfYesterday)
	plantTaskDue(t, ctx, admin, tenantID, uuid.New(), trailer, endOfToday)
	require.Len(t, tripBlockers(t, h, tenantID, controller, horse, trailer.String()), 2, "the control: both block while it is on")

	plantSettings(t, ctx, admin, tenantID, map[string]string{"due_inspection_blocks_trip": "false"})
	require.Empty(t, tripBlockers(t, h, tenantID, controller, horse, trailer.String()))
	rec := post(t, h, "/api/trips", tenantID.String(), controller.String(), startTripBody(horse, driver))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
}

func TestAnInspectionDueTomorrowBlocksNoTrip(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, horse, _ := plantTenantWithHorseAndTrailer(t, ctx, admin, "trip-gate-tomorrow")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	plantSettings(t, ctx, admin, tenantID, map[string]string{"due_inspection_blocks_trip": "true"})
	plantTaskDue(t, ctx, admin, tenantID, uuid.New(), horse, startOfTomorrow)

	require.Empty(t, tripBlockers(t, h, tenantID, controller, horse))
	rec := post(t, h, "/api/trips", tenantID.String(), controller.String(), startTripBody(horse, driver))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
}

func TestTripBlockersReadByWalkOrderThenDueTimeThenTask(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, horse, trailer := plantTenantWithHorseAndTrailer(t, ctx, admin, "trip-gate-order")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	plantOpenRig(t, ctx, admin, tenantID, horse, trailer)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	ids := []uuid.UUID{uuid.New(), uuid.New(), uuid.New()}
	sort.Slice(ids, func(i, j int) bool { return ids[i].String() < ids[j].String() })
	plantTaskDue(t, ctx, admin, tenantID, ids[1], horse, thisMorning)
	plantTaskDue(t, ctx, admin, tenantID, ids[0], horse, endOfToday)
	plantTaskDue(t, ctx, admin, tenantID, ids[2], horse, endOfToday)
	trailerTask := uuid.New()
	plantTaskDue(t, ctx, admin, tenantID, trailerTask, trailer, endOfToday)

	repeated := []string{trailer.String(), horse.String(), trailer.String()}
	require.Equal(t, []string{ids[1].String(), ids[0].String(), ids[2].String(), trailerTask.String()},
		taskIDs(tripBlockers(t, h, tenantID, controller, horse, repeated...)), "however often a unit is named")
}

func TestTripBlockersStayInScope(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "trip-gate-scope")
	manager := plantUser(t, ctx, admin, tenantID, auth.RoleDepotManager)
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	mineDepot := plantDepotWithVehicle(t, ctx, admin, tenantID).Depot
	awayDepot := plantDepotWithVehicle(t, ctx, admin, tenantID).Depot
	joinDepot(t, ctx, admin, tenantID, manager, mineDepot)
	mine := plantHomedUnit(t, ctx, admin, tenantID, "HORSE", &mineDepot)
	away := plantHomedUnit(t, ctx, admin, tenantID, "HORSE", &awayDepot)
	towed := plantHomedUnit(t, ctx, admin, tenantID, "TRAILER", &awayDepot)
	free := plantHomedUnit(t, ctx, admin, tenantID, "TRAILER", &awayDepot)
	plantOpenRig(t, ctx, admin, tenantID, away, towed)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	awayTask, towedTask, freeTask := uuid.New(), uuid.New(), uuid.New()
	for task, unit := range map[uuid.UUID]uuid.UUID{awayTask: away, towedTask: towed, freeTask: free} {
		plantTaskDue(t, ctx, admin, tenantID, task, unit, endOfYesterday)
	}
	var yesterday string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT (app.tenant_today(timezone) - 1)::text FROM app.tenant WHERE id = $1`, tenantID).Scan(&yesterday))

	require.Equal(t, []string{awayTask.String(), towedTask.String()},
		taskIDs(tripBlockers(t, h, tenantID, controller, away)), "the control")
	for name, actor := range map[string]uuid.UUID{"manager": manager, "controller": controller} {
		require.Empty(t, tripBlockers(t, h, tenantID, actor, mine, away.String()), "%s naming another depot's horse", name)
		require.Empty(t, tripBlockers(t, h, tenantID, actor, mine, towed.String()), "%s naming a trailer another truck tows", name)
		require.Equal(t, []string{freeTask.String()}, taskIDs(tripBlockers(t, h, tenantID, actor, mine, free.String())),
			"%s naming a free trailer elsewhere, judged through the motive", name)
	}

	rec := post(t, h, "/api/trips", tenantID.String(), manager.String(), startTripBody(mine, driver, away))
	require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
	ref := decodeRefusal(t, rec.Body.Bytes())
	require.Equal(t, "TY028", ref.Code)
	require.Equal(t, "only a trailer is added to a trip; "+fleetNumberOf(t, ctx, admin, away)+" is a horse", ref.Message)
	require.NotContains(t, ref.Message, yesterday, "the refusal names no due day")
	var n int
	require.NoError(t, admin.QueryRow(ctx, `SELECT count(*) FROM app.trip WHERE tenant_id = $1`, tenantID).Scan(&n))
	require.Zero(t, n)
}
