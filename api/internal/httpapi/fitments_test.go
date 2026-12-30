package httpapi_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/httpapi"
	"tyreplatform/api/internal/store"
)

type fitWarningBody struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

type fitmentCreatedBody struct {
	FitmentID string           `json:"fitmentId"`
	Warnings  []fitWarningBody `json:"warnings"`
}

type rotationCreatedBody struct {
	Moves []struct {
		TyreID    string `json:"tyreId"`
		FitmentID string `json:"fitmentId"`
	} `json:"moves"`
}

func plantRetreadTyre(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID, code string) uuid.UUID {
	t.Helper()
	var tyreID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.tyre (tenant_id, display_code, new_tread_mm, rand_per_mm, status, retread_count)
		 VALUES ($1, $2, 14.0, 250.0000, 'RETREAD'::app.tyre_status, 1) RETURNING id`,
		tenantID, code,
	).Scan(&tyreID))
	return tyreID
}

func plantRetreadPolicy(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID, axleClass string, permitted bool) {
	t.Helper()
	_, err := admin.Exec(ctx,
		`INSERT INTO app.threshold_policy
		   (tenant_id, axle_class, retread_threshold_mm, max_retreads, retreads_permitted, effective_from)
		 VALUES ($1, $2::app.axle_class, 4.0, 2, $3, '-infinity')`,
		tenantID, axleClass, permitted)
	require.NoError(t, err)
}

func fitBody(tyreID, positionID uuid.UUID, treadMm string, odometer *int64) string {
	odo := "null"
	if odometer != nil {
		odo = fmt.Sprintf("%d", *odometer)
	}
	return fmt.Sprintf(
		`{"tyreId":%q,"positionId":%q,"treadMm":%q,"mountOrientation":"MARK_OUTBOARD","odometer":%s}`,
		tyreID, positionID, treadMm, odo)
}

func fitmentAt(t *testing.T, h http.Handler, vehicleID, tenantID, userID, positionCode string) *unitPositionBody {
	t.Helper()
	rec := get(t, h, "/api/vehicles/"+vehicleID, tenantID, userID)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var body unitBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	for i := range body.Positions {
		if body.Positions[i].Code == positionCode {
			return &body.Positions[i]
		}
	}
	t.Fatalf("no position %s on unit %s", positionCode, vehicleID)
	return nil
}

func TestFitTyreHappyPath(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantUnitFixture(t, ctx, admin, "fit-happy")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	tyreID := plantTyre(t, ctx, admin, f.Tenant, "FIT-HAPPY-"+uuid.NewString()[:8], nil)

	occurredAt := time.Now().Add(-time.Hour).UTC().Format(time.RFC3339)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	rec := post(t, h, "/api/vehicles/"+f.Trailer.String()+"/fitments", f.Tenant.String(), controller.String(),
		fmt.Sprintf(`{"tyreId":%q,"positionId":%q,"treadMm":"9.5","mountOrientation":"MARK_OUTBOARD","occurredAt":%q}`,
			tyreID, f.LeftPos, occurredAt))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	require.Contains(t, rec.Body.String(), `"warnings":[]`, "no warnings must marshal as [], not null")

	var created fitmentCreatedBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &created))
	fitted := fitmentAt(t, h, f.Trailer.String(), f.Tenant.String(), controller.String(), "1L").Fitment
	require.NotNil(t, fitted, "the unit read shows the casing that was just fitted")

	t.Run("the unit read shows the fitment the answer named", func(t *testing.T) {
		_, err := uuid.Parse(created.FitmentID)
		require.NoError(t, err)
		require.Equal(t, created.FitmentID, fitted.FitmentID)
		require.Equal(t, tyreID.String(), fitted.TyreID)
		require.Equal(t, "MARK_OUTBOARD", fitted.MountOrientation)
	})
	t.Run("the fitment is dated at the instant the request sent", func(t *testing.T) {
		require.Equal(t, occurredAt, fitted.FittedAt)
	})
	t.Run("the same position on another unit stays empty", func(t *testing.T) {
		require.Nil(t, fitmentAt(t, h, f.Horse.String(), f.Tenant.String(), controller.String(), "1L").Fitment)
	})
}

func plantSteerPosition(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID, vehicleID uuid.UUID, side string) uuid.UUID {
	t.Helper()
	var configID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT configuration_id FROM app.vehicle WHERE tenant_id = $1 AND id = $2`,
		tenantID, vehicleID).Scan(&configID))
	var posID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.position
		   (tenant_id, configuration_id, code, sequence, axle_number, axle_class, side, slot, is_spare)
		 VALUES ($1, $2, '1' || left($3, 1), CASE $3 WHEN 'LEFT' THEN 1 ELSE 2 END, 1,
		         'STEER'::app.axle_class, $3::text::app.side, 'SINGLE'::app.fitment_slot, false)
		 RETURNING id`,
		tenantID, configID, side,
	).Scan(&posID))
	return posID
}

func TestFitTyreIsDepotScoped(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "fit-depot")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	manager := plantUser(t, ctx, admin, tenantID, auth.RoleDepotManager)
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	mineUnit := plantDepotWithVehicle(t, ctx, admin, tenantID)
	joinDepot(t, ctx, admin, tenantID, manager, mineUnit.Depot)
	elsewhereUnit := plantDepotWithVehicle(t, ctx, admin, tenantID)

	mine, elsewhere := mineUnit.Vehicle, elsewhereUnit.Vehicle
	minePos := plantSteerPosition(t, ctx, admin, tenantID, mine, "LEFT")
	elsewherePos := plantSteerPosition(t, ctx, admin, tenantID, elsewhere, "LEFT")

	suffix := uuid.NewString()[:8]
	mineTyre := plantTyre(t, ctx, admin, tenantID, "FIT-DEP-MINE-"+suffix, nil)
	elsewhereTyre := plantTyre(t, ctx, admin, tenantID, "FIT-DEP-ELSE-"+suffix, nil)

	rec := post(t, h, "/api/vehicles/"+elsewhere.String()+"/fitments",
		tenantID.String(), manager.String(), fitBody(elsewhereTyre, elsewherePos, "9.0", int64Ptr(1000)))
	require.Equal(t, http.StatusNotFound, rec.Code, rec.Body.String())
	var ref refusalBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, "not_found", ref.Code)

	var open int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.fitment WHERE vehicle_id = $1 AND removed_at IS NULL`,
		elsewhere).Scan(&open))
	require.Zero(t, open)

	require.Equal(t, http.StatusCreated,
		post(t, h, "/api/vehicles/"+mine.String()+"/fitments",
			tenantID.String(), manager.String(), fitBody(mineTyre, minePos, "9.0", int64Ptr(1000))).Code)
	require.Equal(t, http.StatusCreated,
		post(t, h, "/api/vehicles/"+elsewhere.String()+"/fitments",
			tenantID.String(), controller.String(), fitBody(elsewhereTyre, elsewherePos, "9.0", int64Ptr(1000))).Code)
}

func TestFitOnHorseWithoutOdometerIsTY009(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantUnitFixture(t, ctx, admin, "fit-ty009")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	tyreID := plantTyre(t, ctx, admin, f.Tenant, "FIT-TY009-"+uuid.NewString()[:8], nil)

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	rec := post(t, h, "/api/vehicles/"+f.Horse.String()+"/fitments", f.Tenant.String(), controller.String(),
		fitBody(tyreID, f.LeftPos, "9.5", nil))
	require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())

	var ref refusalBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, "TY009", ref.Code)
	require.Equal(t, "fitment odometer is required for a unit that has one", ref.Message)

	var landed int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.fitment WHERE tyre_id = $1`, tyreID).Scan(&landed))
	require.Zero(t, landed, "a refused fit leaves no fitment behind")
}

func TestFitOnOccupiedPositionIs409PositionOccupied(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantUnitFixture(t, ctx, admin, "fit-occupied")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	suffix := uuid.NewString()[:8]
	first := plantTyre(t, ctx, admin, f.Tenant, "FIT-OCC-A-"+suffix, nil)
	second := plantTyre(t, ctx, admin, f.Tenant, "FIT-OCC-B-"+suffix, nil)

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	path := "/api/vehicles/" + f.Trailer.String() + "/fitments"
	require.Equal(t, http.StatusCreated,
		post(t, h, path, f.Tenant.String(), controller.String(), fitBody(first, f.LeftPos, "9.5", nil)).Code)

	rec := post(t, h, path, f.Tenant.String(), controller.String(), fitBody(second, f.LeftPos, "9.0", nil))
	require.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())

	var ref refusalBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, "position_occupied", ref.Code)

	var landed int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.fitment WHERE tyre_id = $1`, second).Scan(&landed))
	require.Zero(t, landed, "the refused fit opened no second row on the position")
}

func TestFitReturnsWarningsWithoutBlocking(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantUnitFixture(t, ctx, admin, "fit-warning")
	plantRetreadPolicy(t, ctx, admin, f.Tenant, "STEER", false)
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	tyreID := plantRetreadTyre(t, ctx, admin, f.Tenant, "FIT-WARN-"+uuid.NewString()[:8])

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	rec := post(t, h, "/api/vehicles/"+f.Horse.String()+"/fitments", f.Tenant.String(), controller.String(),
		fitBody(tyreID, f.LeftPos, "9.5", int64Ptr(50000)))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())

	var created fitmentCreatedBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &created))
	require.Len(t, created.Warnings, 1)
	require.Equal(t, "RETREAD_ON_NON_PERMITTED_AXLE", created.Warnings[0].Code)
	require.NotEmpty(t, created.Warnings[0].Message)

	fitted := fitmentAt(t, h, f.Horse.String(), f.Tenant.String(), controller.String(), "1L")
	require.NotNil(t, fitted.Fitment, "a warning is advice; the casing is on the unit")
	require.Equal(t, tyreID.String(), fitted.Fitment.TyreID)
}

func TestRemoveFitmentWritesProvenance(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantUnitFixture(t, ctx, admin, "remove-provenance")
	plantRemovalReasons(t, ctx, admin, f.Tenant, "WORN", "DAMAGED")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	tyreID := plantTyre(t, ctx, admin, f.Tenant, "REM-PROV-"+uuid.NewString()[:8], nil)

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	fitRec := post(t, h, "/api/vehicles/"+f.Horse.String()+"/fitments", f.Tenant.String(), controller.String(),
		fitBody(tyreID, f.LeftPos, "10.0", int64Ptr(10000)))
	require.Equal(t, http.StatusCreated, fitRec.Code, fitRec.Body.String())
	var created fitmentCreatedBody
	require.NoError(t, json.Unmarshal(fitRec.Body.Bytes(), &created))

	rec := post(t, h, "/api/fitments/"+created.FitmentID+"/remove", f.Tenant.String(), controller.String(),
		`{"reason":"WORN","treadMm":"4.0","odometer":10500}`)
	require.Equal(t, http.StatusNoContent, rec.Code, rec.Body.String())

	histRec := get(t, h, "/api/vehicles/"+f.Horse.String()+"/fitments", f.Tenant.String(), controller.String())
	require.Equal(t, http.StatusOK, histRec.Code, histRec.Body.String())
	var rows []fitmentHistoryBody
	require.NoError(t, json.Unmarshal(histRec.Body.Bytes(), &rows))
	require.Len(t, rows, 1)
	require.Equal(t, created.FitmentID, rows[0].FitmentID)
	require.NotNil(t, rows[0].RemovedAt)
	require.NotNil(t, rows[0].RemovalReason)
	require.Equal(t, "WORN", *rows[0].RemovalReason)
	require.Equal(t, "MEASURED", rows[0].DistanceSource)
	require.NotNil(t, rows[0].DistanceKm)
	require.Equal(t, int64(500), *rows[0].DistanceKm)

	require.Nil(t, fitmentAt(t, h, f.Horse.String(), f.Tenant.String(), controller.String(), "1L").Fitment,
		"the position is empty once the fitment is closed")
}

func TestRemoveFitmentIsDepotScoped(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "remove-depot")
	plantRemovalReasons(t, ctx, admin, tenantID, "WORN")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	manager := plantUser(t, ctx, admin, tenantID, auth.RoleDepotManager)
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	mineUnit := plantDepotWithVehicle(t, ctx, admin, tenantID)
	joinDepot(t, ctx, admin, tenantID, manager, mineUnit.Depot)
	elsewhereUnit := plantDepotWithVehicle(t, ctx, admin, tenantID)

	fitted := func(unit uuid.UUID, code string) string {
		position := plantSteerPosition(t, ctx, admin, tenantID, unit, "LEFT")
		tyre := plantTyre(t, ctx, admin, tenantID, code+uuid.NewString()[:8], nil)
		rec := post(t, h, "/api/vehicles/"+unit.String()+"/fitments", tenantID.String(), controller.String(),
			fitBody(tyre, position, "9.0", int64Ptr(1000)))
		require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
		var created fitmentCreatedBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &created))
		return created.FitmentID
	}
	mine, elsewhere := fitted(mineUnit.Vehicle, "REM-MINE-"), fitted(elsewhereUnit.Vehicle, "REM-ELSE-")
	remove := func(fitment string, who uuid.UUID) *httptest.ResponseRecorder {
		return post(t, h, "/api/fitments/"+fitment+"/remove", tenantID.String(), who.String(),
			`{"reason":"WORN","treadMm":"4.0","odometer":1200}`)
	}

	refused := remove(elsewhere, manager)
	require.Equal(t, http.StatusNotFound, refused.Code, refused.Body.String())
	require.Equal(t, refused.Body.String(), remove(uuid.NewString(), manager).Body.String(),
		"a fitment in another depot and one that does not exist get the same answer")
	var open bool
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT removed_at IS NULL FROM app.fitment WHERE id = $1`, elsewhere).Scan(&open))
	require.True(t, open, "the refused removal closed nothing")

	require.Equal(t, http.StatusNoContent, remove(mine, manager).Code)
	require.Equal(t, http.StatusNoContent, remove(elsewhere, controller).Code)
	require.Equal(t, refused.Body.String(), remove(elsewhere, manager).Body.String(),
		"nobody outside the depot learns that the fitment is closed")
}

func TestAnInspectionAndAMovementOfItsTyreAreBothSaved(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	for _, tt := range []struct {
		name     string
		movement func(t *testing.T, f captureRig, inspection string) (inspected, path, body string)
		code     int
	}{
		{"taking it off", func(t *testing.T, f captureRig, inspection string) (string, string, string) {
			var fitment uuid.UUID
			require.NoError(t, admin.QueryRow(ctx,
				`SELECT id FROM app.fitment WHERE vehicle_id = $1 AND removed_at IS NULL`, f.Horse).Scan(&fitment))
			return inspection, "/api/fitments/" + fitment.String() + "/remove", `{"reason":"WORN","treadMm":"4.0","odometer":60000}`
		}, http.StatusNoContent},
		{"fitting it again from stock", func(t *testing.T, f captureRig, inspection string) (string, string, string) {
			var fitted, free uuid.UUID
			require.NoError(t, admin.QueryRow(ctx,
				`SELECT tyre_id FROM app.fitment WHERE vehicle_id = $1 AND removed_at IS NULL`, f.Horse).Scan(&fitted))
			require.NoError(t, admin.QueryRow(ctx,
				`SELECT p.id FROM app.position p JOIN app.vehicle v ON v.configuration_id = p.configuration_id
				  WHERE v.id = $1 AND p.code = '1R'`, f.Horse).Scan(&free))
			stock := plantTyre(t, ctx, admin, f.Tenant, "STOCK-"+uuid.NewString()[:8], nil)
			return strings.Replace(inspection, fitted.String(), stock.String(), 1),
				"/api/vehicles/" + f.Horse.String() + "/fitments", fitBody(stock, free, "9.0", int64Ptr(60000))
		}, http.StatusCreated},
	} {
		t.Run(tt.name, func(t *testing.T) {
			f := plantCaptureFixture(t, ctx, admin, "move-submit")
			plantRemovalReasons(t, ctx, admin, f.Tenant, "WORN")
			depot := plantDepotWithVehicle(t, ctx, admin, f.Tenant).Depot
			_, err := admin.Exec(ctx, `UPDATE app.vehicle SET home_depot_id = $2 WHERE id = $1`, f.Horse, depot)
			require.NoError(t, err)
			manager := plantUser(t, ctx, admin, f.Tenant, auth.RoleDepotManager)
			joinDepot(t, ctx, admin, f.Tenant, manager, depot)
			driver := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
			plantTrip(t, ctx, admin, f.Tenant, f.Horse, driver)
			inspection, path, body := tt.movement(t, f, withTaskID(t, captureFixture(t, ctx, admin, f.Tenant, f.Horse),
				plantOpenTask(t, ctx, admin, f.Tenant, f.Horse, "2099-01-01T21:59:59Z")))

			hold, err := admin.Begin(ctx)
			require.NoError(t, err)
			t.Cleanup(func() { _ = hold.Rollback(context.Background()) })
			_, err = hold.Exec(ctx, `SELECT 1 FROM app.vehicle WHERE id = $1 FOR SHARE`, f.Horse)
			require.NoError(t, err)

			submitted, moved := make(chan *httptest.ResponseRecorder, 1), make(chan *httptest.ResponseRecorder, 1)
			go func() {
				submitted <- post(t, h, "/api/inspections", f.Tenant.String(), driver.String(), inspection)
			}()
			awaitWaiterOn(t, ctx, admin, hold)
			go func() { moved <- post(t, h, path, f.Tenant.String(), manager.String(), body) }()
			awaitQueueBehind(t, ctx, admin, hold, 2)
			require.NoError(t, hold.Commit(ctx))

			submit, movement := <-submitted, <-moved
			require.Equal(t, http.StatusCreated, submit.Code, submit.Body.String())
			require.Equal(t, tt.code, movement.Code, movement.Body.String())
		})
	}
}

func TestRotateTyresIsDepotScoped(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "rotate-depot")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	manager := plantUser(t, ctx, admin, tenantID, auth.RoleDepotManager)
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	mineUnit := plantDepotWithVehicle(t, ctx, admin, tenantID)
	joinDepot(t, ctx, admin, tenantID, manager, mineUnit.Depot)
	elsewhereUnit := plantDepotWithVehicle(t, ctx, admin, tenantID)

	mine, elsewhere := mineUnit.Vehicle, elsewhereUnit.Vehicle
	mineLeft := plantSteerPosition(t, ctx, admin, tenantID, mine, "LEFT")
	mineRight := plantSteerPosition(t, ctx, admin, tenantID, mine, "RIGHT")
	elsewhereLeft := plantSteerPosition(t, ctx, admin, tenantID, elsewhere, "LEFT")
	elsewhereRight := plantSteerPosition(t, ctx, admin, tenantID, elsewhere, "RIGHT")

	suffix := uuid.NewString()[:8]
	mineLeftTyre := plantTyre(t, ctx, admin, tenantID, "ROT-DEP-MINE-L-"+suffix, nil)
	mineRightTyre := plantTyre(t, ctx, admin, tenantID, "ROT-DEP-MINE-R-"+suffix, nil)
	elsewhereLeftTyre := plantTyre(t, ctx, admin, tenantID, "ROT-DEP-ELSE-L-"+suffix, nil)
	elsewhereRightTyre := plantTyre(t, ctx, admin, tenantID, "ROT-DEP-ELSE-R-"+suffix, nil)

	require.Equal(t, http.StatusCreated,
		post(t, h, "/api/vehicles/"+mine.String()+"/fitments", tenantID.String(), controller.String(),
			fitBody(mineLeftTyre, mineLeft, "9.0", int64Ptr(1000))).Code)
	require.Equal(t, http.StatusCreated,
		post(t, h, "/api/vehicles/"+mine.String()+"/fitments", tenantID.String(), controller.String(),
			fitBody(mineRightTyre, mineRight, "8.0", int64Ptr(1000))).Code)
	require.Equal(t, http.StatusCreated,
		post(t, h, "/api/vehicles/"+elsewhere.String()+"/fitments", tenantID.String(), controller.String(),
			fitBody(elsewhereLeftTyre, elsewhereLeft, "9.0", int64Ptr(1000))).Code)
	require.Equal(t, http.StatusCreated,
		post(t, h, "/api/vehicles/"+elsewhere.String()+"/fitments", tenantID.String(), controller.String(),
			fitBody(elsewhereRightTyre, elsewhereRight, "8.0", int64Ptr(1000))).Code)

	swap := fmt.Sprintf(`{"moves":[{"tyreId":%q,"toPositionId":%q,"treadMm":"8.5"},
	                              {"tyreId":%q,"toPositionId":%q,"treadMm":"7.5"}],"odometer":1500}`,
		elsewhereLeftTyre, elsewhereRight, elsewhereRightTyre, elsewhereLeft)
	rec := post(t, h, "/api/vehicles/"+elsewhere.String()+"/rotations",
		tenantID.String(), manager.String(), swap)
	require.Equal(t, http.StatusNotFound, rec.Code, rec.Body.String())
	var ref refusalBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, "not_found", ref.Code)

	left := fitmentAt(t, h, elsewhere.String(), tenantID.String(), controller.String(), "1L")
	right := fitmentAt(t, h, elsewhere.String(), tenantID.String(), controller.String(), "1R")
	require.NotNil(t, left.Fitment)
	require.NotNil(t, right.Fitment)
	require.Equal(t, elsewhereLeftTyre.String(), left.Fitment.TyreID, "the refused rotation moved nothing")
	require.Equal(t, elsewhereRightTyre.String(), right.Fitment.TyreID, "the refused rotation moved nothing")

	mineSwap := fmt.Sprintf(`{"moves":[{"tyreId":%q,"toPositionId":%q,"treadMm":"8.5"},
	                              {"tyreId":%q,"toPositionId":%q,"treadMm":"7.5"}],"odometer":1500}`,
		mineLeftTyre, mineRight, mineRightTyre, mineLeft)
	require.Equal(t, http.StatusCreated,
		post(t, h, "/api/vehicles/"+mine.String()+"/rotations", tenantID.String(), manager.String(), mineSwap).Code)
	require.Equal(t, http.StatusCreated,
		post(t, h, "/api/vehicles/"+elsewhere.String()+"/rotations", tenantID.String(), controller.String(), swap).Code)
}

func TestRotateMovesEveryTyreOrNone(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantUnitFixture(t, ctx, admin, "rotate-atomic")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	suffix := uuid.NewString()[:8]
	leftTyre := plantTyre(t, ctx, admin, f.Tenant, "ROT-L-"+suffix, nil)
	rightTyre := plantTyre(t, ctx, admin, f.Tenant, "ROT-R-"+suffix, nil)

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	fitPath := "/api/vehicles/" + f.Trailer.String() + "/fitments"
	require.Equal(t, http.StatusCreated,
		post(t, h, fitPath, f.Tenant.String(), controller.String(), fitBody(leftTyre, f.LeftPos, "9.0", nil)).Code)
	require.Equal(t, http.StatusCreated,
		post(t, h, fitPath, f.Tenant.String(), controller.String(), fitBody(rightTyre, f.RightPos, "8.0", nil)).Code)

	rotatePath := "/api/vehicles/" + f.Trailer.String() + "/rotations"
	swap := fmt.Sprintf(`{"moves":[{"tyreId":%q,"toPositionId":%q,"treadMm":"8.5"},
	                              {"tyreId":%q,"toPositionId":%q,"treadMm":"7.5"}]}`,
		leftTyre, f.RightPos, rightTyre, f.LeftPos)
	rec := post(t, h, rotatePath, f.Tenant.String(), controller.String(), swap)
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())

	var rotated rotationCreatedBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &rotated))
	require.Len(t, rotated.Moves, 2)
	byTyre := map[string]string{}
	for _, m := range rotated.Moves {
		_, err := uuid.Parse(m.FitmentID)
		require.NoError(t, err, "every move answers the fitment it opened")
		byTyre[m.TyreID] = m.FitmentID
	}
	requireSwapped := func(t *testing.T) {
		t.Helper()
		left := fitmentAt(t, h, f.Trailer.String(), f.Tenant.String(), controller.String(), "1L").Fitment
		right := fitmentAt(t, h, f.Trailer.String(), f.Tenant.String(), controller.String(), "1R").Fitment
		require.NotNil(t, left)
		require.NotNil(t, right)
		require.Equal(t, rightTyre.String(), left.TyreID)
		require.Equal(t, leftTyre.String(), right.TyreID)
		require.Equal(t, byTyre[rightTyre.String()], left.FitmentID, "no fitment was closed and reopened")
		require.Equal(t, byTyre[leftTyre.String()], right.FitmentID, "no fitment was closed and reopened")
	}

	t.Run("a swap answers and opens a fitment for each tyre", requireSwapped)
	t.Run("one bad move of two moves neither", func(t *testing.T) {
		bad := fmt.Sprintf(`{"moves":[{"tyreId":%q,"toPositionId":%q,"treadMm":"8.0"},
	                             {"tyreId":%q,"toPositionId":%q,"treadMm":"0"}]}`,
			leftTyre, f.LeftPos, rightTyre, f.RightPos)
		badRec := post(t, h, rotatePath, f.Tenant.String(), controller.String(), bad)
		require.Equal(t, http.StatusUnprocessableEntity, badRec.Code, badRec.Body.String())
		var ref refusalBody
		require.NoError(t, json.Unmarshal(badRec.Body.Bytes(), &ref))
		require.Equal(t, "TY014", ref.Code)
		requireSwapped(t)
	})
	t.Run("an empty set of moves is refused", func(t *testing.T) {
		emptyRec := post(t, h, rotatePath, f.Tenant.String(), controller.String(), `{"moves":[]}`)
		require.Equal(t, http.StatusUnprocessableEntity, emptyRec.Code, emptyRec.Body.String())
		var emptyRef refusalBody
		require.NoError(t, json.Unmarshal(emptyRec.Body.Bytes(), &emptyRef))
		require.Equal(t, "TY014", emptyRef.Code)
		require.Equal(t, "a rotation is two or more moves", emptyRef.Message)
		requireSwapped(t)
	})
}

func TestFitmentWritesAreCapabilityGated(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantUnitFixture(t, ctx, admin, "fitment-gate")
	plantRemovalReasons(t, ctx, admin, f.Tenant, "WORN")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	technician := plantUser(t, ctx, admin, f.Tenant, auth.RoleTechnician)
	suffix := uuid.NewString()[:8]
	fitted := plantTyre(t, ctx, admin, f.Tenant, "GATE-FITTED-"+suffix, nil)
	spare := plantTyre(t, ctx, admin, f.Tenant, "GATE-SPARE-"+suffix, nil)

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	fitRec := post(t, h, "/api/vehicles/"+f.Trailer.String()+"/fitments", f.Tenant.String(), controller.String(),
		fitBody(fitted, f.LeftPos, "9.0", nil))
	require.Equal(t, http.StatusCreated, fitRec.Code, fitRec.Body.String())
	var created fitmentCreatedBody
	require.NoError(t, json.Unmarshal(fitRec.Body.Bytes(), &created))

	for _, tt := range []struct{ name, path, body string }{
		{"fit", "/api/vehicles/" + f.Trailer.String() + "/fitments", fitBody(spare, f.RightPos, "9.0", nil)},
		{"remove", "/api/fitments/" + created.FitmentID + "/remove", `{"reason":"WORN","treadMm":"4.0"}`},
		{"rotate", "/api/vehicles/" + f.Trailer.String() + "/rotations", fmt.Sprintf(
			`{"moves":[{"tyreId":%q,"toVehicleId":%q,"toPositionId":%q,"treadMm":"8.0"},
			           {"tyreId":%q,"toPositionId":%q,"treadMm":"8.0"}],
			  "odometers":{%q:1200}}`,
			fitted, f.Trailer, f.RightPos, spare, f.LeftPos, f.Trailer)},
	} {
		t.Run(tt.name, func(t *testing.T) {
			rec := post(t, h, tt.path, f.Tenant.String(), technician.String(), tt.body)
			require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
		})
	}
}

func TestFitmentWriteCrossTenantIsInvisible(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	a := plantUnitFixture(t, ctx, admin, "fitment-xten-a")
	controllerA := plantUser(t, ctx, admin, a.Tenant, auth.RoleController)
	suffix := uuid.NewString()[:8]
	leftTyreA := plantTyre(t, ctx, admin, a.Tenant, "XTEN-L-"+suffix, nil)
	rightTyreA := plantTyre(t, ctx, admin, a.Tenant, "XTEN-R-"+suffix, nil)

	tenantB, _ := plantTenant(t, ctx, admin, "fitment-xten-b")
	plantRemovalReasons(t, ctx, admin, tenantB, "WORN")
	controllerB := plantUser(t, ctx, admin, tenantB, auth.RoleController)
	tyreB := plantTyre(t, ctx, admin, tenantB, "XTEN-B-"+suffix, nil)

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	fitPathA := "/api/vehicles/" + a.Trailer.String() + "/fitments"
	fitA := func(tyreID, positionID uuid.UUID, tread string) string {
		rec := post(t, h, fitPathA, a.Tenant.String(), controllerA.String(), fitBody(tyreID, positionID, tread, nil))
		require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
		var created fitmentCreatedBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &created))
		return created.FitmentID
	}
	leftFit := fitA(leftTyreA, a.LeftPos, "9.0")
	rightFit := fitA(rightTyreA, a.RightPos, "8.0")

	refuses := func(t *testing.T, rec *httptest.ResponseRecorder, message string) {
		t.Helper()
		require.Equal(t, http.StatusUnprocessableEntity, rec.Code,
			"tenant B reached tenant A's row: RLS leaked it (got %s)", rec.Body.String())
		var ref refusalBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
		require.Equal(t, "TY012", ref.Code)
		require.Equal(t, message, ref.Message)
	}

	t.Run("remove", func(t *testing.T) {
		refuses(t, post(t, h, "/api/fitments/"+leftFit+"/remove", tenantB.String(), controllerB.String(),
			`{"reason":"WORN","treadMm":"4.0"}`), "no such fitment in this fleet")
	})

	t.Run("fit", func(t *testing.T) {
		refuses(t, post(t, h, "/api/vehicles/"+a.Trailer.String()+"/fitments", tenantB.String(), controllerB.String(),
			fitBody(tyreB, a.SparePos, "9.0", nil)), "no such unit in this fleet")
	})

	t.Run("rotate", func(t *testing.T) {
		swap := fmt.Sprintf(`{"moves":[{"tyreId":%q,"toVehicleId":%q,"toPositionId":%q,"treadMm":"8.5"},
		                              {"tyreId":%q,"toPositionId":%q,"treadMm":"7.5"}],
		                      "odometers":{%q:1200}}`,
			leftTyreA, a.Trailer, a.RightPos, rightTyreA, a.LeftPos, a.Trailer)
		refuses(t, post(t, h, "/api/vehicles/"+a.Trailer.String()+"/rotations", tenantB.String(), controllerB.String(),
			swap), "no such unit in this fleet")
	})

	for _, want := range []struct {
		fitmentID string
		position  uuid.UUID
	}{{leftFit, a.LeftPos}, {rightFit, a.RightPos}} {
		var positionID uuid.UUID
		var removedAt *string
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT position_id, removed_at::text FROM app.fitment WHERE id = $1`,
			want.fitmentID).Scan(&positionID, &removedAt))
		require.Equal(t, want.position, positionID, "tenant A's fitment did not move")
		require.Nil(t, removedAt, "tenant A's fitment is still open")
	}
	var strayed int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.fitment WHERE tyre_id = $1`, tyreB).Scan(&strayed))
	require.Zero(t, strayed, "tenant B's casing was not fitted to another fleet's unit")
}

func TestFitmentWriteRefusesMalformedFields(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantUnitFixture(t, ctx, admin, "fit-malformed")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	tyreID := plantTyre(t, ctx, admin, f.Tenant, "MALFORMED-"+uuid.NewString()[:8], nil)

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	path := "/api/vehicles/" + f.Trailer.String() + "/fitments"

	badInstant := post(t, h, path, f.Tenant.String(), controller.String(), fmt.Sprintf(
		`{"tyreId":%q,"positionId":%q,"treadMm":"9.0","mountOrientation":"MARK_OUTBOARD","occurredAt":"yesterday"}`,
		tyreID, f.LeftPos))
	require.Equal(t, http.StatusUnprocessableEntity, badInstant.Code, badInstant.Body.String())
	var instantRef refusalBody
	require.NoError(t, json.Unmarshal(badInstant.Body.Bytes(), &instantRef))
	require.Equal(t, "invalid_submission", instantRef.Code)
	require.Contains(t, instantRef.Message, "occurredAt")

	badOrientation := post(t, h, path, f.Tenant.String(), controller.String(), fmt.Sprintf(
		`{"tyreId":%q,"positionId":%q,"treadMm":"9.0","mountOrientation":"SIDEWAYS"}`,
		tyreID, f.LeftPos))
	require.Equal(t, http.StatusUnprocessableEntity, badOrientation.Code, badOrientation.Body.String())

	var landed int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.fitment WHERE tyre_id = $1`, tyreID).Scan(&landed))
	require.Zero(t, landed, "neither refusal wrote a fitment")
}

func TestWriteAimedAtAnotherTenantIsRefused_Fitment(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	a := plantUnitFixture(t, ctx, admin, "fitment-withcheck-a")
	b := plantUnitFixture(t, ctx, admin, "fitment-withcheck-b")
	userA := plantUser(t, ctx, admin, a.Tenant, auth.RoleController)
	userB := plantUser(t, ctx, admin, b.Tenant, auth.RoleController)
	tyreB := plantTyre(t, ctx, admin, b.Tenant, "SMUGGLED-FIT-"+uuid.NewString()[:8], nil)

	err := s.InActorTx(ctx, store.ActorKey{TenantID: a.Tenant, UserID: userA}, func(tx pgx.Tx, _ auth.Actor) error {
		_, err := tx.Exec(ctx,
			`INSERT INTO app.fitment (tenant_id, tyre_id, vehicle_id, position_id, fitted_at,
			                          fitted_odometer, fitted_tread_mm, mount_orientation, created_by)
			 VALUES ($1, $2, $3, $4, now(), 1000, 9.0, 'MARK_OUTBOARD'::app.mount_orientation, $5)`,
			b.Tenant, tyreB, b.Trailer, b.LeftPos, userB)
		return err
	})
	require.Error(t, err, "a fitment aimed at another tenant was accepted")
	requireRowPolicyRefusal(t, err, "fitment")

	var landed int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.fitment WHERE tyre_id = $1`, tyreB).Scan(&landed))
	require.Zero(t, landed)
}

func TestFitmentTextLengthIsCheckedBeforeTheRole(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "text-cap")
	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	long := strings.Repeat("x", 201)
	fitPath := "/api/vehicles/" + uuid.NewString() + "/fitments"
	removePath := "/api/fitments/" + uuid.NewString() + "/remove"
	returnPath := "/api/retread-jobs/" + uuid.NewString() + "/return"

	fitWithReason := func(reason string) string {
		return fmt.Sprintf(
			`{"tyreId":%q,"positionId":%q,"treadMm":"9.0","mountOrientation":"MARK_OUTBOARD","reason":%q}`,
			uuid.NewString(), uuid.NewString(), reason)
	}

	for _, tc := range []struct{ name, path, body, field string }{
		{"fit reason", fitPath, fitWithReason(long), "reason"},
		{"removal reason", removePath, fmt.Sprintf(`{"reason":%q,"treadMm":"4.0"}`, long), "reason"},
		{"backdate reason", removePath,
			fmt.Sprintf(`{"reason":"WORN","treadMm":"4.0","backdateReason":%q}`, long), "backdateReason"},
		{"retread report reference", returnPath,
			fmt.Sprintf(`{"returnedOn":"2026-09-01","casingAccepted":true,"reportReference":%q}`, long),
			"reportReference"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rec := post(t, h, tc.path, tenantID.String(), driver.String(), tc.body)
			require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
			var ref refusalBody
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
			require.Equal(t, "invalid_submission", ref.Code)
			require.Contains(t, ref.Message, tc.field, "the refusal names the field the caller sent")
		})
	}

	for _, tc := range []struct{ name, path, body string }{
		{"fit", fitPath, fitWithReason(strings.Repeat("x", 200))},
		{"remove", removePath, fmt.Sprintf(`{"reason":"WORN","treadMm":"4.0","backdateReason":%q}`,
			strings.Repeat("x", 200))},
		{"retread return", returnPath,
			fmt.Sprintf(`{"returnedOn":"2026-09-01","casingAccepted":true,"reportReference":%q}`,
				strings.Repeat("x", 200))},
	} {
		t.Run(tc.name+" at the cap reaches the gate", func(t *testing.T) {
			rec := post(t, h, tc.path, tenantID.String(), driver.String(), tc.body)
			require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
		})
	}
}

func TestFitmentSurfaceEndpointsAreCapabilityGated(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantUnitFixture(t, ctx, admin, "fitment-gate")
	driver := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	technician := plantUser(t, ctx, admin, f.Tenant, auth.RoleTechnician)
	tyreID := plantRemovedTyre(t, ctx, admin, f.Tenant, "GATE-"+uuid.NewString()[:8])
	retreader, _ := plantDepotOfType(t, ctx, admin, f.Tenant, "RETREADER")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	dispatchBody := fmt.Sprintf(`{"destination":"AT_RETREADER","depotId":%q}`, retreader)

	for _, tc := range []struct {
		name   string
		method string
		path   string
		body   string
		actor  uuid.UUID
		want   int
	}{
		{"depots admit a technician", http.MethodGet, "/api/depots", "", technician, http.StatusOK},
		{"depots refuse a driver", http.MethodGet, "/api/depots", "", driver, http.StatusForbidden},

		{"open fitments refuse a driver", http.MethodGet, "/api/fitments?open=true", "", driver, http.StatusForbidden},
		{"open fitments admit a technician", http.MethodGet, "/api/fitments?open=true", "", technician, http.StatusOK},

		{"unit fitments refuse a driver", http.MethodGet, "/api/vehicles/" + f.Horse.String() + "/fitments", "",
			driver, http.StatusForbidden},
		{"unit fitments admit a technician", http.MethodGet, "/api/vehicles/" + f.Horse.String() + "/fitments", "",
			technician, http.StatusOK},

		{"dispatch refuses a driver", http.MethodPost, "/api/tyres/" + tyreID.String() + "/dispatch", dispatchBody,
			driver, http.StatusForbidden},
		{"dispatch refuses a technician", http.MethodPost, "/api/tyres/" + tyreID.String() + "/dispatch", dispatchBody,
			technician, http.StatusForbidden},

		{"return refuses a driver", http.MethodPost, "/api/tyres/" + tyreID.String() + "/return", `{}`,
			driver, http.StatusForbidden},
		{"return refuses a technician", http.MethodPost, "/api/tyres/" + tyreID.String() + "/return", `{}`,
			technician, http.StatusForbidden},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var rec *httptest.ResponseRecorder
			if tc.method == http.MethodGet {
				rec = get(t, h, tc.path, f.Tenant.String(), tc.actor.String())
			} else {
				rec = post(t, h, tc.path, f.Tenant.String(), tc.actor.String(), tc.body)
			}
			require.Equal(t, tc.want, rec.Code, rec.Body.String())
			if tc.want != http.StatusForbidden {
				return
			}
			var ref refusalBody
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
			require.Equal(t, "forbidden", ref.Code)
			require.Equal(t, "this action is not permitted for this role", ref.Message)
		})
	}

	var state string
	var jobs int
	require.NoError(t, admin.QueryRow(ctx, `SELECT state::text FROM app.tyre WHERE id = $1`, tyreID).Scan(&state))
	require.Equal(t, "REMOVED", state)
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.retread_job WHERE tyre_id = $1`, tyreID).Scan(&jobs))
	require.Zero(t, jobs)
}

func plantRotationRig(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID, motive, trailer uuid.UUID) {
	t.Helper()
	var combinationID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.combination (tenant_id, motive_vehicle_id, effective_from)
		 VALUES ($1, $2, now() - interval '1 hour') RETURNING id`,
		tenantID, motive,
	).Scan(&combinationID))
	_, err := admin.Exec(ctx,
		`INSERT INTO app.combination_member (tenant_id, combination_id, vehicle_id, sequence, descriptor)
		 VALUES ($1, $2, $3, 1, 'Horse'), ($1, $2, $4, 2, 'Trailer')`,
		tenantID, combinationID, motive, trailer)
	require.NoError(t, err)
}

func TestRotateCrossesUnitsAndReadsAnOdometerPerUnit(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantUnitFixture(t, ctx, admin, "rotate-rig")
	plantRotationRig(t, ctx, admin, f.Tenant, f.Horse, f.Trailer)
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	suffix := uuid.NewString()[:8]
	trailerTyre := plantTyre(t, ctx, admin, f.Tenant, "RIG-T-"+suffix, nil)
	horseTyre := plantTyre(t, ctx, admin, f.Tenant, "RIG-H-"+suffix, nil)

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	require.Equal(t, http.StatusCreated, post(t, h, "/api/vehicles/"+f.Trailer.String()+"/fitments",
		f.Tenant.String(), controller.String(), fitBody(trailerTyre, f.LeftPos, "9.0", nil)).Code)
	require.Equal(t, http.StatusCreated, post(t, h, "/api/vehicles/"+f.Horse.String()+"/fitments",
		f.Tenant.String(), controller.String(), fitBody(horseTyre, f.RightPos, "8.0", int64Ptr(1000))).Code)

	rotatePath := "/api/vehicles/" + f.Trailer.String() + "/rotations"
	moves := fmt.Sprintf(
		`{"tyreId":%q,"toVehicleId":%q,"toPositionId":%q,"treadMm":"8.5"},
		 {"tyreId":%q,"toPositionId":%q,"treadMm":"7.5"}`,
		trailerTyre, f.Horse, f.LeftPos, horseTyre, f.RightPos)

	control := post(t, h, rotatePath, f.Tenant.String(), controller.String(),
		`{"moves":[`+moves+`]}`)
	require.Equal(t, http.StatusUnprocessableEntity, control.Code, control.Body.String())
	var controlRef refusalBody
	require.NoError(t, json.Unmarshal(control.Body.Bytes(), &controlRef))
	require.Equal(t, "TY009", controlRef.Code, "the horse's closure has no reading to record")

	rec := post(t, h, rotatePath, f.Tenant.String(), controller.String(),
		fmt.Sprintf(`{"moves":[%s],"odometers":{%q:1200}}`, moves, f.Horse))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	var rotated rotationCreatedBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &rotated))
	require.Len(t, rotated.Moves, 2)

	at := func(vehicleID uuid.UUID, code string) *unitPositionBody {
		return fitmentAt(t, h, vehicleID.String(), f.Tenant.String(), controller.String(), code)
	}
	crossed := at(f.Horse, "1L")
	require.NotNil(t, crossed.Fitment, "the move naming a destination unit crossed to it")
	require.Equal(t, trailerTyre.String(), crossed.Fitment.TyreID)
	stayed := at(f.Trailer, "1R")
	require.NotNil(t, stayed.Fitment, "the move naming no destination landed on the anchor")
	require.Equal(t, horseTyre.String(), stayed.Fitment.TyreID)
	require.Nil(t, at(f.Trailer, "1L").Fitment, "the crossed casing left the trailer")
	require.Nil(t, at(f.Horse, "1R").Fitment, "the casing that came off the horse left it")

	require.NotNil(t, crossed.Fitment.FittedOdometer, "the horse's reading opened the fitment on it")
	require.Equal(t, int64(1200), *crossed.Fitment.FittedOdometer)
	require.Nil(t, stayed.Fitment.FittedOdometer, "a trailer has no reading to record")

	back := fmt.Sprintf(
		`{"moves":[{"tyreId":%q,"toVehicleId":%q,"toPositionId":%q,"treadMm":"8.0"},
		           {"tyreId":%q,"toVehicleId":%q,"toPositionId":%q,"treadMm":"7.0"}],
		  "odometers":{%q:1400}}`,
		trailerTyre, f.Trailer, f.LeftPos, horseTyre, f.Horse, f.RightPos,
		strings.ToUpper(f.Horse.String()))
	backRec := post(t, h, rotatePath, f.Tenant.String(), controller.String(), back)
	require.Equal(t, http.StatusCreated, backRec.Code, backRec.Body.String())
	returned := at(f.Horse, "1R")
	require.NotNil(t, returned.Fitment)
	require.Equal(t, horseTyre.String(), returned.Fitment.TyreID)
	require.NotNil(t, returned.Fitment.FittedOdometer, "an uppercase key still reads as this unit's")
	require.Equal(t, int64(1400), *returned.Fitment.FittedOdometer)
}

func TestRotateNormalisesTheLoneOdometer(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantUnitFixture(t, ctx, admin, "rotate-lone-odo")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	suffix := uuid.NewString()[:8]
	leftTyre := plantTyre(t, ctx, admin, f.Tenant, "LONE-L-"+suffix, nil)
	rightTyre := plantTyre(t, ctx, admin, f.Tenant, "LONE-R-"+suffix, nil)

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	fitPath := "/api/vehicles/" + f.Horse.String() + "/fitments"
	require.Equal(t, http.StatusCreated, post(t, h, fitPath, f.Tenant.String(), controller.String(),
		fitBody(leftTyre, f.LeftPos, "9.0", int64Ptr(1000))).Code)
	require.Equal(t, http.StatusCreated, post(t, h, fitPath, f.Tenant.String(), controller.String(),
		fitBody(rightTyre, f.RightPos, "8.0", int64Ptr(1000))).Code)

	rec := post(t, h, "/api/vehicles/"+f.Horse.String()+"/rotations", f.Tenant.String(), controller.String(),
		fmt.Sprintf(`{"moves":[{"tyreId":%q,"toPositionId":%q,"treadMm":"8.5"},
		                       {"tyreId":%q,"toPositionId":%q,"treadMm":"7.5"}],
		              "odometer":1500}`,
			leftTyre, f.RightPos, rightTyre, f.LeftPos))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())

	for _, code := range []string{"1L", "1R"} {
		at := fitmentAt(t, h, f.Horse.String(), f.Tenant.String(), controller.String(), code)
		require.NotNil(t, at.Fitment)
		require.NotNil(t, at.Fitment.FittedOdometer, "the lone reading is the anchor unit's")
		require.Equal(t, int64(1500), *at.Fitment.FittedOdometer)
	}
}

func TestARotationThatNamesNoOdometerStillMovesTheTyres(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantUnitFixture(t, ctx, admin, "rotate-no-odometer")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	suffix := uuid.NewString()[:8]
	leftTyre := plantTyre(t, ctx, admin, f.Tenant, "NOODO-L-"+suffix, nil)
	rightTyre := plantTyre(t, ctx, admin, f.Tenant, "NOODO-R-"+suffix, nil)

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	unitPath := "/api/vehicles/" + f.Trailer.String()
	require.Equal(t, http.StatusCreated, post(t, h, unitPath+"/fitments", f.Tenant.String(), controller.String(),
		fitBody(leftTyre, f.LeftPos, "9.0", nil)).Code)
	require.Equal(t, http.StatusCreated, post(t, h, unitPath+"/fitments", f.Tenant.String(), controller.String(),
		fitBody(rightTyre, f.RightPos, "8.0", nil)).Code)

	rec := post(t, h, unitPath+"/rotations", f.Tenant.String(), controller.String(),
		fmt.Sprintf(`{"moves":[{"tyreId":%q,"toPositionId":%q,"treadMm":"8.5"},
		                       {"tyreId":%q,"toPositionId":%q,"treadMm":"7.5"}]}`,
			leftTyre, f.RightPos, rightTyre, f.LeftPos))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())

	left := fitmentAt(t, h, f.Trailer.String(), f.Tenant.String(), controller.String(), "1L")
	require.NotNil(t, left.Fitment)
	require.Equal(t, rightTyre.String(), left.Fitment.TyreID)
	require.Nil(t, left.Fitment.FittedOdometer)
}

func TestRotateRefusesContradictoryAndMalformedFields(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantUnitFixture(t, ctx, admin, "rotate-shapes")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	suffix := uuid.NewString()[:8]
	leftTyre := plantTyre(t, ctx, admin, f.Tenant, "SHAPE-L-"+suffix, nil)
	rightTyre := plantTyre(t, ctx, admin, f.Tenant, "SHAPE-R-"+suffix, nil)

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	fitPath := "/api/vehicles/" + f.Horse.String() + "/fitments"
	require.Equal(t, http.StatusCreated, post(t, h, fitPath, f.Tenant.String(), controller.String(),
		fitBody(leftTyre, f.LeftPos, "9.0", int64Ptr(1000))).Code)
	require.Equal(t, http.StatusCreated, post(t, h, fitPath, f.Tenant.String(), controller.String(),
		fitBody(rightTyre, f.RightPos, "8.0", int64Ptr(1000))).Code)

	swap := func(extra string) string {
		return fmt.Sprintf(`{"moves":[{"tyreId":%q,"toPositionId":%q,"treadMm":"8.5"},
		                              {"tyreId":%q,"toPositionId":%q,"treadMm":"7.5"}]%s}`,
			leftTyre, f.RightPos, rightTyre, f.LeftPos, extra)
	}
	rotatePath := "/api/vehicles/" + f.Horse.String() + "/rotations"

	for _, tt := range []struct {
		name        string
		body        string
		status      int
		code        string
		wantMessage string
	}{
		{
			name:        "the odometer given two ways",
			body:        swap(fmt.Sprintf(`,"odometer":1500,"odometers":{%q:1500}`, f.Horse)),
			status:      http.StatusUnprocessableEntity,
			code:        "invalid_submission",
			wantMessage: "odometer and odometers cannot both be given; a reading belongs to one unit",
		},
		{
			name:        "an odometer that is not a number",
			body:        swap(`,"odometer":"1500"`),
			status:      http.StatusBadRequest,
			code:        "malformed_json",
			wantMessage: "malformed json",
		},
		{
			name:        "a reading that is not a number",
			body:        swap(fmt.Sprintf(`,"odometers":{%q:"1500"}`, f.Horse)),
			status:      http.StatusBadRequest,
			code:        "malformed_json",
			wantMessage: "malformed json",
		},
		{
			name: "a destination that is not a uuid",
			body: fmt.Sprintf(`{"moves":[{"tyreId":%q,"toVehicleId":"not-a-unit","toPositionId":%q,"treadMm":"8.5"},
			                             {"tyreId":%q,"toPositionId":%q,"treadMm":"7.5"}],
			                    "odometers":{%q:1500}}`,
				leftTyre, f.RightPos, rightTyre, f.LeftPos, f.Horse),
			status:      http.StatusUnprocessableEntity,
			code:        "invalid_submission",
			wantMessage: "moves[0].toVehicleId must be a uuid",
		},
		{
			name:        "an odometers key that is not a uuid",
			body:        swap(fmt.Sprintf(`,"odometers":{"not-a-unit":1500,%q:1500}`, f.Horse)),
			status:      http.StatusUnprocessableEntity,
			code:        "invalid_submission",
			wantMessage: "odometers.not-a-unit must be a uuid",
		},
	} {
		t.Run(tt.name, func(t *testing.T) {
			rec := post(t, h, rotatePath, f.Tenant.String(), controller.String(), tt.body)
			require.Equal(t, tt.status, rec.Code, rec.Body.String())
			var ref refusalBody
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
			require.Equal(t, tt.code, ref.Code)
			require.Equal(t, tt.wantMessage, ref.Message)
		})
	}

	ok := post(t, h, rotatePath, f.Tenant.String(), controller.String(),
		swap(fmt.Sprintf(`,"odometers":{%q:1500}`, f.Horse)))
	require.Equal(t, http.StatusCreated, ok.Code, ok.Body.String())

	var closed int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.fitment WHERE tyre_id = ANY($1) AND removed_at IS NOT NULL`,
		[]uuid.UUID{leftTyre, rightTyre}).Scan(&closed))
	require.Equal(t, 2, closed, "only the control's rotation closed a fitment")
}

type movementUnderTest struct {
	tenantID   uuid.UUID
	controller uuid.UUID
	path       string
	body       map[string]any
	reasonKey  string
	stamped    func(t *testing.T) (time.Time, *string)
}

func (m movementUnderTest) send(t *testing.T, h http.Handler, extra map[string]any) *httptest.ResponseRecorder {
	t.Helper()
	body := map[string]any{}
	for k, v := range m.body {
		body[k] = v
	}
	for k, v := range extra {
		body[k] = v
	}
	raw, err := json.Marshal(body)
	require.NoError(t, err)
	return post(t, h, m.path, m.tenantID.String(), m.controller.String(), string(raw))
}

func setUpMovement(t *testing.T, ctx context.Context, admin *pgx.Conn, h http.Handler, kind string) movementUnderTest {
	t.Helper()
	f := plantUnitFixture(t, ctx, admin, "day-"+kind)
	plantRemovalReasons(t, ctx, admin, f.Tenant, "WORN")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	fitted := func(pos uuid.UUID) (uuid.UUID, string) {
		tyreID := plantTyre(t, ctx, admin, f.Tenant, "DAY-"+uuid.NewString()[:8], nil)
		rec := post(t, h, "/api/vehicles/"+f.Trailer.String()+"/fitments", f.Tenant.String(), controller.String(),
			fmt.Sprintf(`{"tyreId":%q,"positionId":%q,"treadMm":"10.0","mountOrientation":"MARK_OUTBOARD","occurredAt":%q,"reason":"fitted from the sheet"}`,
				tyreID, pos, tenantDaysAgo(t, ctx, admin, f.Tenant, 5).Format(time.RFC3339)))
		require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
		var created fitmentCreatedBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &created))
		return tyreID, created.FitmentID
	}
	read := func(query string, arg any) func(t *testing.T) (time.Time, *string) {
		return func(t *testing.T) (time.Time, *string) {
			t.Helper()
			var at time.Time
			var why *string
			require.NoError(t, admin.QueryRow(ctx, query, arg).Scan(&at, &why))
			return at, why
		}
	}
	m := movementUnderTest{tenantID: f.Tenant, controller: controller, reasonKey: "backdateReason"}
	switch kind {
	case "fit":
		tyreID := plantTyre(t, ctx, admin, f.Tenant, "DAY-"+uuid.NewString()[:8], nil)
		m.path = "/api/vehicles/" + f.Trailer.String() + "/fitments"
		m.body = map[string]any{"tyreId": tyreID, "positionId": f.LeftPos, "treadMm": "10.0",
			"mountOrientation": "MARK_OUTBOARD"}
		m.reasonKey = "reason"
		m.stamped = read(`SELECT f.fitted_at, e.reason FROM app.fitment f
		                   JOIN app.tyre_event e ON e.tyre_id = f.tyre_id AND e.type = 'FITTED'
		                  WHERE f.tyre_id = $1`, tyreID)
	case "remove":
		_, fitmentID := fitted(f.LeftPos)
		m.path = "/api/fitments/" + fitmentID + "/remove"
		m.body = map[string]any{"reason": "WORN", "treadMm": "4.0"}
		m.stamped = read(`SELECT f.removed_at, e.payload->>'backdate_reason' FROM app.fitment f
		                   JOIN app.tyre_event e ON e.tyre_id = f.tyre_id AND e.type = 'REMOVED'
		                  WHERE f.id = $1`, fitmentID)
	case "rotate":
		left, _ := fitted(f.LeftPos)
		right, _ := fitted(f.RightPos)
		m.path = "/api/vehicles/" + f.Trailer.String() + "/rotations"
		m.body = map[string]any{"moves": []map[string]any{
			{"tyreId": left, "toPositionId": f.RightPos, "treadMm": "9.0"},
			{"tyreId": right, "toPositionId": f.LeftPos, "treadMm": "9.0"},
		}}
		m.stamped = read(`SELECT f.fitted_at, e.payload->>'backdate_reason' FROM app.fitment f
		                   JOIN app.tyre_event e ON e.payload->>'fitment_id' = f.id::text AND e.type = 'ROTATED'
		                  WHERE f.tyre_id = $1 AND f.removed_at IS NULL`, left)
	default:
		t.Fatalf("no movement %s", kind)
	}
	return m
}

func tenantMidnight(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID, day string) time.Time {
	t.Helper()
	var at time.Time
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT ($2::date)::timestamp AT TIME ZONE timezone FROM app.tenant WHERE id = $1`,
		tenantID, day).Scan(&at))
	return at
}

var dayMovements = []string{"fit", "remove", "rotate"}

func TestMovementsTakeTheDayTheyHappened(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	for _, kind := range dayMovements {
		t.Run(kind, func(t *testing.T) {
			m := setUpMovement(t, ctx, admin, h, kind)
			day := tenantDateAgo(t, ctx, admin, m.tenantID, 2)
			rec := m.send(t, h, map[string]any{"occurredOn": day, m.reasonKey: "job card"})
			require.Less(t, rec.Code, 300, rec.Body.String())
			at, why := m.stamped(t)
			require.True(t, tenantMidnight(t, ctx, admin, m.tenantID, day).Equal(at),
				"the %s landed at %s, not the tenant's start of %s", kind, at, day)
			require.NotNil(t, why)
			require.Equal(t, "job card", *why)
		})
	}
}

func TestMovementsRefuseADayThatIsNotOne(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	for _, kind := range dayMovements {
		t.Run(kind, func(t *testing.T) {
			m := setUpMovement(t, ctx, admin, h, kind)
			rec := m.send(t, h, map[string]any{"occurredOn": "2026-13-01", m.reasonKey: "job card"})
			require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
			var ref refusalBody
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
			require.Equal(t, refusalBody{Code: "invalid_submission",
				Message: "occurredOn must be a date as YYYY-MM-DD"}, ref)
		})
	}
}

func TestMovementsRefuseADayAndAnInstantTogether(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	for _, kind := range dayMovements {
		t.Run(kind, func(t *testing.T) {
			m := setUpMovement(t, ctx, admin, h, kind)
			rec := m.send(t, h, map[string]any{
				"occurredOn": tenantDateAgo(t, ctx, admin, m.tenantID, 1),
				"occurredAt": time.Now().Add(-time.Hour).UTC().Format(time.RFC3339),
				m.reasonKey:  "job card",
			})
			require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
			var ref refusalBody
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
			require.Equal(t, refusalBody{Code: "invalid_submission",
				Message: "occurredOn and occurredAt cannot both be given; a movement names a day or an instant"}, ref)
		})
	}
}

func TestMovementsRefuseAnEarlierDayWithNoReason(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	for _, kind := range dayMovements {
		t.Run(kind, func(t *testing.T) {
			m := setUpMovement(t, ctx, admin, h, kind)
			rec := m.send(t, h, map[string]any{"occurredOn": tenantDateAgo(t, ctx, admin, m.tenantID, 2)})
			require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
			var ref refusalBody
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
			require.Equal(t, refusalBody{Code: "TY014",
				Message: "a movement recorded for an earlier day records why"}, ref)
		})
	}
}

func TestAMovementIntoAPositionWaitsOutAConcurrentWriterOfIt(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	s, admin := testStore(t, ctx)
	for _, kind := range []string{"fit", "rotate"} {
		t.Run(kind, func(t *testing.T) {
			f := plantUnitFixture(t, ctx, admin, "race-"+kind)
			plantRemovalReasons(t, ctx, admin, f.Tenant, "WORN")
			controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
			key := store.ActorKey{TenantID: f.Tenant, UserID: controller}
			tyre := func() uuid.UUID {
				return plantTyre(t, ctx, admin, f.Tenant, "RACE-"+uuid.NewString()[:8], nil)
			}
			const fitSQL = `SELECT fitment_id FROM app.fit_tyre($1, $2, $3, 10.0, 'MARK_OUTBOARD',
			                  p_reason => 'job card',
			                  p_occurred_on => (SELECT app.tenant_today(t.timezone) FROM app.tenant t) - $4::int)`
			fitFor := func(tx pgx.Tx, tyreID, pos uuid.UUID, days int) (uuid.UUID, error) {
				var fit uuid.UUID
				err := tx.QueryRow(ctx, fitSQL, tyreID, f.Trailer, pos, days).Scan(&fit)
				return fit, err
			}

			var move func(tx pgx.Tx) error
			switch kind {
			case "fit":
				y := tyre()
				move = func(tx pgx.Tx) error {
					_, err := fitFor(tx, y, f.LeftPos, 5)
					return err
				}
			case "rotate":
				x, w := tyre(), tyre()
				require.NoError(t, s.InActorTx(ctx, key, func(tx pgx.Tx, _ auth.Actor) error {
					if _, err := fitFor(tx, x, f.RightPos, 10); err != nil {
						return err
					}
					_, err := fitFor(tx, w, f.SparePos, 10)
					return err
				}))
				moves, err := json.Marshal([]map[string]any{
					{"tyre_id": x, "to_position_id": f.LeftPos, "tread_mm": 9.0},
					{"tyre_id": w, "to_position_id": f.RightPos, "tread_mm": 9.0},
				})
				require.NoError(t, err)
				move = func(tx pgx.Tx) error {
					_, err := tx.Exec(ctx,
						`SELECT app.rotate_tyres($1, $2::jsonb, p_backdate_reason => 'job card',
						        p_occurred_on => (SELECT app.tenant_today(t.timezone) FROM app.tenant t) - 5)`,
						f.Trailer, string(moves))
					return err
				}
			}

			fittedThenRemoved := tyre()
			secondErr := runWhileWriterHolds(t, ctx, s, admin, key, writerRace{
				first: func(tx pgx.Tx) error {
					fit, err := fitFor(tx, fittedThenRemoved, f.LeftPos, 4)
					if err != nil {
						return err
					}
					_, err = tx.Exec(ctx,
						`SELECT app.remove_tyre($1, 'WORN', 9.0, p_backdate_reason => 'job card',
						        p_occurred_on => (SELECT app.tenant_today(t.timezone) FROM app.tenant t) - 3)`,
						fit)
					return err
				},
				second: func() error {
					return s.InActorTx(ctx, key, func(tx pgx.Tx, _ auth.Actor) error { return move(tx) })
				},
			})

			var overlaps int
			require.NoError(t, admin.QueryRow(ctx,
				`SELECT count(*) FROM app.fitment a
				   JOIN app.fitment b ON b.vehicle_id = a.vehicle_id AND b.position_id = a.position_id
				                     AND a.id < b.id
				  WHERE a.vehicle_id = $1
				    AND tstzrange(a.fitted_at, a.removed_at) && tstzrange(b.fitted_at, b.removed_at)`,
				f.Trailer).Scan(&overlaps))
			require.Zero(t, overlaps, "two fitments of one position overlap; the second writer's %s went in: %v", kind, secondErr)
			var pgErr *pgconn.PgError
			require.ErrorAs(t, secondErr, &pgErr)
			require.Equal(t, "TY012", pgErr.Code, pgErr.Message)
			require.Contains(t, pgErr.Message, "position 1L on UNIT-OTHER-")
			require.Contains(t, pgErr.Message, "was vacated at")
		})
	}
}
