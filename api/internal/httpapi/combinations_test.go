package httpapi_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/httpapi"
)

func plantRigUnit(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID, kind string) uuid.UUID {
	t.Helper()
	suffix := uuid.NewString()[:8]

	var configID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.axle_configuration (tenant_id, code, name, axle_count)
		 VALUES ($1, $2, 'rig test rig', 1) RETURNING id`,
		tenantID, "RIGTEST-"+suffix,
	).Scan(&configID))

	var vehicleID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.vehicle (tenant_id, fleet_number, configuration_id, unit_kind)
		 VALUES ($1, $2, $3, $4::app.unit_kind) RETURNING id`,
		tenantID, kind+"-"+suffix, configID, kind,
	).Scan(&vehicleID))
	return vehicleID
}

func plantTenantWithHorseAndTrailer(t *testing.T, ctx context.Context, admin *pgx.Conn, label string) (tenantID, horseID, trailerID uuid.UUID) {
	t.Helper()
	tenantID, _ = plantTenant(t, ctx, admin, label)
	return tenantID,
		plantRigUnit(t, ctx, admin, tenantID, "HORSE"),
		plantRigUnit(t, ctx, admin, tenantID, "TRAILER")
}

func fleetNumberOf(t *testing.T, ctx context.Context, admin *pgx.Conn, vehicleID uuid.UUID) string {
	t.Helper()
	var fleet string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT fleet_number FROM app.vehicle WHERE id = $1`, vehicleID).Scan(&fleet))
	return fleet
}

func countCombinations(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID) int {
	t.Helper()
	var n int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.combination WHERE tenant_id = $1`, tenantID).Scan(&n))
	return n
}

type rigBody struct {
	ID                string  `json:"id"`
	MotiveVehicleID   string  `json:"motiveVehicleId"`
	MotiveFleetNumber string  `json:"motiveFleetNumber"`
	EffectiveFrom     string  `json:"effectiveFrom"`
	EffectiveTo       *string `json:"effectiveTo"`
	Members           []struct {
		VehicleID   string  `json:"vehicleId"`
		FleetNumber string  `json:"fleetNumber"`
		Sequence    int     `json:"sequence"`
		Descriptor  *string `json:"descriptor"`
		UnitKind    *string `json:"unitKind"`
	} `json:"members"`
}

func TestCreateCombinationIsOfferedToTheDriver(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, horseID, trailerID := plantTenantWithHorseAndTrailer(t, ctx, admin, "rig-dod")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	plantTrip(t, ctx, admin, tenantID, horseID, driver)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := post(t, h, "/api/combinations", tenantID.String(), controller.String(),
		fmt.Sprintf(`{"motiveVehicleId":%q,"towed":[{"vehicleId":%q,"descriptor":"front"}]}`, horseID, trailerID))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())

	var rig rigBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &rig))
	require.Equal(t, horseID.String(), rig.MotiveVehicleID)
	require.Equal(t, fleetNumberOf(t, ctx, admin, horseID), rig.MotiveFleetNumber)
	require.Len(t, rig.Members, 2)
	require.Equal(t, horseID.String(), rig.Members[0].VehicleID)
	require.Equal(t, 1, rig.Members[0].Sequence)
	require.Nil(t, rig.Members[0].Descriptor)
	require.Equal(t, "HORSE", *rig.Members[0].UnitKind)
	require.Equal(t, trailerID.String(), rig.Members[1].VehicleID)
	require.Equal(t, 2, rig.Members[1].Sequence)
	require.Equal(t, "front", *rig.Members[1].Descriptor)
	require.Equal(t, "TRAILER", *rig.Members[1].UnitKind)
	require.Nil(t, rig.EffectiveTo)

	ctxRec := get(t, h, "/api/capture/vehicles/"+horseID.String(), tenantID.String(), driver.String())
	require.Equal(t, http.StatusOK, ctxRec.Code, ctxRec.Body.String())
	var captured struct {
		Combination *struct {
			ID      string `json:"id"`
			Members []struct {
				VehicleID string `json:"vehicleId"`
			} `json:"members"`
		} `json:"combination"`
	}
	require.NoError(t, json.Unmarshal(ctxRec.Body.Bytes(), &captured))
	require.NotNil(t, captured.Combination, "the driver was not offered the rig the controller set")
	require.Equal(t, rig.ID, captured.Combination.ID)
	require.Len(t, captured.Combination.Members, 2)

	endRec := post(t, h, "/api/combinations/"+rig.ID+"/end", tenantID.String(), controller.String(), `{}`)
	require.Equal(t, http.StatusOK, endRec.Code, endRec.Body.String())
	var ended rigBody
	require.NoError(t, json.Unmarshal(endRec.Body.Bytes(), &ended))
	require.NotNil(t, ended.EffectiveTo, "the ended rig still projects an open effectiveTo")

	ctxRec = get(t, h, "/api/capture/vehicles/"+horseID.String(), tenantID.String(), driver.String())
	require.Equal(t, http.StatusOK, ctxRec.Code, ctxRec.Body.String())
	require.NoError(t, json.Unmarshal(ctxRec.Body.Bytes(), &captured))
	require.Nil(t, captured.Combination, "an ended rig is still offered to the driver")
}

func TestCombinationCapabilities(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, horseID, trailerID := plantTenantWithHorseAndTrailer(t, ctx, admin, "rig-caps")
	technician := plantUser(t, ctx, admin, tenantID, auth.RoleTechnician)
	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	refused := func(t *testing.T, rec *httptest.ResponseRecorder) {
		t.Helper()
		require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
		require.Equal(t, "forbidden", decodeRefusal(t, rec.Body.Bytes()).Code)
	}
	towed := fmt.Sprintf(`{"motiveVehicleId":%q,"towed":[{"vehicleId":%q}]}`, horseID, trailerID)
	endPath := "/api/combinations/" + uuid.NewString() + "/end"

	t.Run("a technician reads the rigs", func(t *testing.T) {
		rec := get(t, h, "/api/combinations", tenantID.String(), technician.String())
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		require.JSONEq(t, `[]`, rec.Body.String())
	})
	t.Run("a driver does not read the rigs", func(t *testing.T) {
		refused(t, get(t, h, "/api/combinations", tenantID.String(), driver.String()))
	})
	for _, who := range []struct {
		name string
		id   uuid.UUID
	}{{"a technician", technician}, {"a driver", driver}} {
		t.Run(who.name+" couples no rig", func(t *testing.T) {
			refused(t, post(t, h, "/api/combinations", tenantID.String(), who.id.String(), towed))
			require.Equal(t, 0, countCombinations(t, ctx, admin, tenantID), "a refused POST still wrote a rig")
		})
		t.Run(who.name+" ends no rig", func(t *testing.T) {
			refused(t, post(t, h, endPath, tenantID.String(), who.id.String(), `{}`))
		})
	}
}

func TestCombinationRefusalIsForwarded(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, horseID, trailerID := plantTenantWithHorseAndTrailer(t, ctx, admin, "rig-refusal")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := post(t, h, "/api/combinations", tenantID.String(), controller.String(),
		fmt.Sprintf(`{"motiveVehicleId":%q,"towed":[{"vehicleId":%q}]}`, trailerID, horseID))
	require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())

	var ref refusalBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, "TY017", ref.Code)
	require.Equal(t,
		fmt.Sprintf("a rig is headed by a horse, rigid or light vehicle; %s is a trailer",
			fleetNumberOf(t, ctx, admin, trailerID)),
		ref.Message)
	require.Equal(t, 0, countCombinations(t, ctx, admin, tenantID))
}

func TestCombinationShapeRefusals(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, horseID, trailerID := plantTenantWithHorseAndTrailer(t, ctx, admin, "rig-shape")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	for _, tc := range []struct {
		name, body, message string
	}{
		{
			name:    "motive is not a uuid",
			body:    fmt.Sprintf(`{"motiveVehicleId":"a horse","towed":[{"vehicleId":%q}]}`, trailerID),
			message: "motiveVehicleId must be a uuid",
		},
		{
			name:    "towed is absent",
			body:    fmt.Sprintf(`{"motiveVehicleId":%q}`, horseID),
			message: "towed is required",
		},
		{
			name:    "a towed id is not a uuid",
			body:    fmt.Sprintf(`{"motiveVehicleId":%q,"towed":[{"vehicleId":"the red one"}]}`, horseID),
			message: "towed[0].vehicleId must be a uuid",
		},
		{
			name: "effectiveOn is not a date",
			body: fmt.Sprintf(`{"motiveVehicleId":%q,"towed":[{"vehicleId":%q}],"effectiveOn":"yesterday"}`,
				horseID, trailerID),
			message: "effectiveOn must be a date as YYYY-MM-DD",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rec := post(t, h, "/api/combinations", tenantID.String(), controller.String(), tc.body)
			require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
			var ref refusalBody
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
			require.Equal(t, "invalid_submission", ref.Code)
			require.Equal(t, tc.message, ref.Message)
		})
	}

	t.Run("the rig in the path is not a uuid", func(t *testing.T) {
		rec := post(t, h, "/api/combinations/not-a-uuid/end", tenantID.String(), controller.String(), `{}`)
		require.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
		require.Equal(t, "bad_request", decodeRefusal(t, rec.Body.Bytes()).Code)
	})

	t.Run("no refusal wrote a rig", func(t *testing.T) {
		require.Equal(t, 0, countCombinations(t, ctx, admin, tenantID))
	})
}

func TestCombinationEmptyTowedIsRefusedBySQL(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, horseID, _ := plantTenantWithHorseAndTrailer(t, ctx, admin, "rig-empty-towed")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := post(t, h, "/api/combinations", tenantID.String(), controller.String(),
		fmt.Sprintf(`{"motiveVehicleId":%q,"towed":[]}`, horseID))
	require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
	var ref refusalBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, "TY017", ref.Code)
	require.Equal(t, "a rig has at least one towed unit; a unit on its own needs no rig", ref.Message)
	require.Equal(t, 0, countCombinations(t, ctx, admin, tenantID))
}

func TestEndCombinationRefusals(t *testing.T) {
	for _, tc := range []struct {
		name        string
		rig         func(t *testing.T, ctx context.Context, admin *pgx.Conn, h http.Handler, tenantID uuid.UUID, controller uuid.UUID) (rigID, endedOn string)
		wantCode    string
		wantMessage string
	}{
		{
			name: "no such rig in this fleet",
			rig: func(t *testing.T, ctx context.Context, admin *pgx.Conn, h http.Handler, tenantID uuid.UUID, controller uuid.UUID) (string, string) {
				return uuid.NewString(), ""
			},
			wantCode:    "TY012",
			wantMessage: "no such rig in this fleet",
		},
		{
			name: "a rig already ended",
			rig: func(t *testing.T, ctx context.Context, admin *pgx.Conn, h http.Handler, tenantID uuid.UUID, controller uuid.UUID) (string, string) {
				horseID := plantRigUnit(t, ctx, admin, tenantID, "HORSE")
				trailerID := plantRigUnit(t, ctx, admin, tenantID, "TRAILER")
				rec := post(t, h, "/api/combinations", tenantID.String(), controller.String(),
					fmt.Sprintf(`{"motiveVehicleId":%q,"towed":[{"vehicleId":%q}],"effectiveOn":"2020-01-05"}`,
						horseID, trailerID))
				require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
				var rig rigBody
				require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &rig))
				endRec := post(t, h, "/api/combinations/"+rig.ID+"/end", tenantID.String(), controller.String(),
					`{"endedOn":"2020-01-06"}`)
				require.Equal(t, http.StatusOK, endRec.Code, endRec.Body.String())
				return rig.ID, "2020-01-07"
			},
			wantCode:    "TY017",
			wantMessage: "this rig ended on",
		},
		{
			name: "an end before the rig's own start",
			rig: func(t *testing.T, ctx context.Context, admin *pgx.Conn, h http.Handler, tenantID uuid.UUID, controller uuid.UUID) (string, string) {
				horseID := plantRigUnit(t, ctx, admin, tenantID, "HORSE")
				trailerID := plantRigUnit(t, ctx, admin, tenantID, "TRAILER")
				rec := post(t, h, "/api/combinations", tenantID.String(), controller.String(),
					fmt.Sprintf(`{"motiveVehicleId":%q,"towed":[{"vehicleId":%q}],"effectiveOn":"2020-02-10"}`,
						horseID, trailerID))
				require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
				var rig rigBody
				require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &rig))
				return rig.ID, "2020-02-01"
			},
			wantCode:    "TY017",
			wantMessage: "it cannot end before that",
		},
		{
			name: "an end in the future",
			rig: func(t *testing.T, ctx context.Context, admin *pgx.Conn, h http.Handler, tenantID uuid.UUID, controller uuid.UUID) (string, string) {
				horseID := plantRigUnit(t, ctx, admin, tenantID, "HORSE")
				trailerID := plantRigUnit(t, ctx, admin, tenantID, "TRAILER")
				rec := post(t, h, "/api/combinations", tenantID.String(), controller.String(),
					fmt.Sprintf(`{"motiveVehicleId":%q,"towed":[{"vehicleId":%q}],"effectiveOn":"2020-01-05"}`,
						horseID, trailerID))
				require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
				var rig rigBody
				require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &rig))
				return rig.ID, "2099-01-01"
			},
			wantCode:    "TY017",
			wantMessage: "never in the future",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := context.Background()
			s, admin := testStore(t, ctx)
			tenantID, _ := plantTenant(t, ctx, admin, "end-refusal")
			controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
			h := httpapi.New(s, httpapi.HeaderActorResolver{})

			rigID, endedOn := tc.rig(t, ctx, admin, h, tenantID, controller)
			body := "{}"
			if endedOn != "" {
				body = fmt.Sprintf(`{"endedOn":%q}`, endedOn)
			}
			rec := post(t, h, "/api/combinations/"+rigID+"/end", tenantID.String(), controller.String(), body)
			require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
			var ref refusalBody
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
			require.Equal(t, tc.wantCode, ref.Code)
			require.Contains(t, ref.Message, tc.wantMessage)
		})
	}
}

func TestCombinationCrossTenantIsInvisible(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantA, coupledHorse, coupledTrailer := plantTenantWithHorseAndTrailer(t, ctx, admin, "rig-xten-a")
	freeHorse := plantRigUnit(t, ctx, admin, tenantA, "HORSE")
	freeTrailer := plantRigUnit(t, ctx, admin, tenantA, "TRAILER")
	tenantB, _ := plantTenant(t, ctx, admin, "rig-xten-b")
	controllerA := plantUser(t, ctx, admin, tenantA, auth.RoleController)
	controllerB := plantUser(t, ctx, admin, tenantB, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := post(t, h, "/api/combinations", tenantA.String(), controllerA.String(),
		fmt.Sprintf(`{"motiveVehicleId":%q,"towed":[{"vehicleId":%q}]}`, coupledHorse, coupledTrailer))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	var rigA rigBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &rigA))

	freePair := fmt.Sprintf(`{"motiveVehicleId":%q,"towed":[{"vehicleId":%q}]}`, freeHorse, freeTrailer)
	rec = post(t, h, "/api/combinations", tenantB.String(), controllerB.String(), freePair)
	require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
	var ref refusalBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, "TY012", ref.Code,
		"tenant B coupled tenant A's units: RLS leaked the rows (got %s)", rec.Body.String())
	require.Equal(t, "no such unit in this fleet", ref.Message)
	require.Equal(t, 0, countCombinations(t, ctx, admin, tenantB))

	rec = post(t, h, "/api/combinations", tenantA.String(), controllerA.String(), freePair)
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())

	rec = post(t, h, "/api/combinations/"+rigA.ID+"/end", tenantB.String(), controllerB.String(), `{}`)
	require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, "TY012", ref.Code,
		"tenant B ended tenant A's rig: RLS leaked the row (got %s)", rec.Body.String())
	require.Equal(t, "no such rig in this fleet", ref.Message)

	var stillOpen bool
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT effective_to IS NULL FROM app.combination WHERE id = $1`, rigA.ID).Scan(&stillOpen))
	require.True(t, stillOpen, "tenant A's rig was ended by tenant B's request")

	rec = post(t, h, "/api/combinations/"+rigA.ID+"/end", tenantA.String(), controllerA.String(), `{}`)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

	rec = get(t, h, "/api/combinations", tenantB.String(), controllerB.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.JSONEq(t, `[]`, rec.Body.String(), "tenant B's rig list carried tenant A's rigs")
}

func TestListCombinationsOrdersOpenFirst(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, openHorse, openTrailer := plantTenantWithHorseAndTrailer(t, ctx, admin, "rig-order")
	olderHorse := plantRigUnit(t, ctx, admin, tenantID, "HORSE")
	olderTrailer := plantRigUnit(t, ctx, admin, tenantID, "TRAILER")
	newerHorse := plantRigUnit(t, ctx, admin, tenantID, "HORSE")
	newerTrailer := plantRigUnit(t, ctx, admin, tenantID, "TRAILER")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := post(t, h, "/api/combinations", tenantID.String(), controller.String(),
		fmt.Sprintf(`{"motiveVehicleId":%q,"towed":[{"vehicleId":%q}],"effectiveOn":"2020-01-03"}`,
			openHorse, openTrailer))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	var open rigBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &open))

	rec = post(t, h, "/api/combinations", tenantID.String(), controller.String(),
		fmt.Sprintf(`{"motiveVehicleId":%q,"towed":[{"vehicleId":%q}],"effectiveOn":"2020-01-06"}`,
			olderHorse, olderTrailer))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	var older rigBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &older))
	rec = post(t, h, "/api/combinations/"+older.ID+"/end", tenantID.String(), controller.String(),
		`{"endedOn":"2020-01-06"}`)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

	rec = post(t, h, "/api/combinations", tenantID.String(), controller.String(),
		fmt.Sprintf(`{"motiveVehicleId":%q,"towed":[{"vehicleId":%q}],"effectiveOn":"2020-01-08"}`,
			newerHorse, newerTrailer))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	var newer rigBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &newer))
	rec = post(t, h, "/api/combinations/"+newer.ID+"/end", tenantID.String(), controller.String(),
		`{"endedOn":"2020-01-08"}`)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

	rec = get(t, h, "/api/combinations?open=true", tenantID.String(), controller.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var openOnly []rigBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &openOnly))
	require.Len(t, openOnly, 1)
	require.Equal(t, open.ID, openOnly[0].ID)
	require.Nil(t, openOnly[0].EffectiveTo)

	rec = get(t, h, "/api/combinations", tenantID.String(), controller.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var all []rigBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &all))
	require.Len(t, all, 3)
	require.Equal(t, open.ID, all[0].ID, "the open rig is not listed first")
	require.Equal(t, newer.ID, all[1].ID, "the more recently started ended rig is not listed before the older one")
	require.Equal(t, older.ID, all[2].ID)
	require.Nil(t, all[0].EffectiveTo)
	require.NotNil(t, all[1].EffectiveTo)
	require.NotNil(t, all[2].EffectiveTo)
	require.Equal(t, openTrailer.String(), all[0].Members[1].VehicleID)
	require.Equal(t, newerTrailer.String(), all[1].Members[1].VehicleID)
	require.Equal(t, olderTrailer.String(), all[2].Members[1].VehicleID)
}

func plantOpenRig(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID, motive uuid.UUID, towed ...uuid.UUID) uuid.UUID {
	t.Helper()
	var rig uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.combination (tenant_id, motive_vehicle_id, effective_from)
		 VALUES ($1, $2, now() - interval '1 hour') RETURNING id`, tenantID, motive).Scan(&rig))
	for i, unit := range append([]uuid.UUID{motive}, towed...) {
		_, err := admin.Exec(ctx,
			`INSERT INTO app.combination_member (tenant_id, combination_id, vehicle_id, sequence)
			 VALUES ($1, $2, $3, $4)`, tenantID, rig, unit, i+1)
		require.NoError(t, err)
	}
	return rig
}

func TestListCombinationsIsDepotScoped(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "rig-list-depot")
	manager := plantUser(t, ctx, admin, tenantID, auth.RoleDepotManager)
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	mineDepot := plantDepotWithVehicle(t, ctx, admin, tenantID).Depot
	elsewhereDepot := plantDepotWithVehicle(t, ctx, admin, tenantID).Depot
	joinDepot(t, ctx, admin, tenantID, manager, mineDepot)
	awayHorse := plantHomedUnit(t, ctx, admin, tenantID, "HORSE", &elsewhereDepot)
	awayTrailer := plantHomedUnit(t, ctx, admin, tenantID, "TRAILER", &elsewhereDepot)
	farHorse := plantHomedUnit(t, ctx, admin, tenantID, "HORSE", &elsewhereDepot)
	myTrailer := plantHomedUnit(t, ctx, admin, tenantID, "TRAILER", &mineDepot)
	away := plantOpenRig(t, ctx, admin, tenantID, awayHorse, awayTrailer)
	shared := plantOpenRig(t, ctx, admin, tenantID, farHorse, myTrailer)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	read := func(actor uuid.UUID) map[string]rigBody {
		t.Helper()
		rec := get(t, h, "/api/combinations", tenantID.String(), actor.String())
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		var rigs []rigBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &rigs))
		out := map[string]rigBody{}
		for _, r := range rigs {
			out[r.ID] = r
		}
		return out
	}
	mine := read(manager)
	require.NotContains(t, mine, away.String(), "a rig wholly outside the manager's depots")
	require.Contains(t, mine, shared.String(), "a rig whose trailer is homed in the manager's depot")
	members := []string{}
	for _, m := range mine[shared.String()].Members {
		members = append(members, m.VehicleID)
	}
	require.Equal(t, []string{farHorse.String(), myTrailer.String()}, members, "the rig comes back whole")
	all := read(controller)
	require.Contains(t, all, away.String())
	require.Contains(t, all, shared.String())
}

func TestCombinationWritesAreDepotScoped(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "rig-write-depot")
	manager := plantUser(t, ctx, admin, tenantID, auth.RoleDepotManager)
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	mineDepot := plantDepotWithVehicle(t, ctx, admin, tenantID).Depot
	elsewhereDepot := plantDepotWithVehicle(t, ctx, admin, tenantID).Depot
	joinDepot(t, ctx, admin, tenantID, manager, mineDepot)
	myHorse := plantHomedUnit(t, ctx, admin, tenantID, "HORSE", &mineDepot)
	myFreeTrailer := plantHomedUnit(t, ctx, admin, tenantID, "TRAILER", &mineDepot)
	awayHorse := plantHomedUnit(t, ctx, admin, tenantID, "HORSE", &elsewhereDepot)
	awayFreeTrailer := plantHomedUnit(t, ctx, admin, tenantID, "TRAILER", &elsewhereDepot)
	awayTrailer := plantHomedUnit(t, ctx, admin, tenantID, "TRAILER", &elsewhereDepot)
	farHorse := plantHomedUnit(t, ctx, admin, tenantID, "HORSE", &elsewhereDepot)
	myTrailer := plantHomedUnit(t, ctx, admin, tenantID, "TRAILER", &mineDepot)
	away := plantOpenRig(t, ctx, admin, tenantID, awayHorse, awayTrailer)
	shared := plantOpenRig(t, ctx, admin, tenantID, farHorse, myTrailer)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	create := func(actor, motive, towed uuid.UUID) *httptest.ResponseRecorder {
		return post(t, h, "/api/combinations", tenantID.String(), actor.String(),
			fmt.Sprintf(`{"motiveVehicleId":%q,"towed":[{"vehicleId":%q}]}`, motive, towed))
	}
	end := func(actor, rig uuid.UUID) *httptest.ResponseRecorder {
		return post(t, h, "/api/combinations/"+rig.String()+"/end", tenantID.String(), actor.String(), `{}`)
	}

	rec := create(manager, awayHorse, awayFreeTrailer)
	require.Equal(t, http.StatusNotFound, rec.Code, rec.Body.String())
	require.Equal(t, "no such unit in this fleet", decodeRefusal(t, rec.Body.Bytes()).Message)
	var n int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.combination WHERE motive_vehicle_id = $1`, awayHorse).Scan(&n))
	require.Equal(t, 1, n, "the refused create wrote no rig")

	rec = end(manager, away)
	require.Equal(t, http.StatusNotFound, rec.Code, rec.Body.String())
	require.Equal(t, "no such rig in this fleet", decodeRefusal(t, rec.Body.Bytes()).Message)
	require.True(t, rigIsOpen(t, ctx, admin, away))

	rec = end(manager, shared)
	require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
	require.Equal(t, "forbidden", decodeRefusal(t, rec.Body.Bytes()).Code)
	require.True(t, rigIsOpen(t, ctx, admin, shared))

	rec = create(manager, myHorse, myFreeTrailer)
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	var mine rigBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &mine))
	rec = end(manager, uuid.MustParse(mine.ID))
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

	require.Equal(t, http.StatusOK, end(controller, shared).Code)
	rec = create(controller, awayHorse, awayFreeTrailer)
	require.Equal(t, http.StatusUnprocessableEntity, rec.Code,
		"the controller reaches the rule, not a scope refusal: the horse still heads its open rig: %s", rec.Body.String())
	require.Equal(t, http.StatusOK, end(controller, away).Code)
	rec = create(controller, awayHorse, awayFreeTrailer)
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
}
