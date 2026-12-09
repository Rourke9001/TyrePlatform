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

// plantRetreadTyre is plantTyre for a casing that has been round once. The
// pair (status, retread_count) is what retread_count_matches_status (000001)
// admits, and app.fit_tyre's FR-FIT-006 branch reads the status alone.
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

// plantRetreadPolicy plants FR-CFG-044's per-class rule as the class's
// -infinity baseline (SRS §5.1, errata E1): in force at every instant
// app.fit_tyre reads at, and the one instant before now() a first row may
// carry (U70). The threshold and cap have no default (rule 5); a fit reads
// neither off a class row (U5).
func plantRetreadPolicy(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID, axleClass string, permitted bool) {
	t.Helper()
	_, err := admin.Exec(ctx,
		`INSERT INTO app.threshold_policy
		   (tenant_id, axle_class, retread_threshold_mm, max_retreads, retreads_permitted, effective_from)
		 VALUES ($1, $2::app.axle_class, 4.0, 2, $3, '-infinity')`,
		tenantID, axleClass, permitted)
	require.NoError(t, err)
}

// fitBody is the request every fit test sends, so a field name changing on
// the wire breaks in one place rather than in every test that fits.
func fitBody(tyreID, positionID uuid.UUID, treadMm string, odometer *int64) string {
	odo := "null"
	if odometer != nil {
		odo = fmt.Sprintf("%d", *odometer)
	}
	return fmt.Sprintf(
		`{"tyreId":%q,"positionId":%q,"treadMm":%q,"mountOrientation":"MARK_OUTBOARD","odometer":%s}`,
		tyreID, positionID, treadMm, odo)
}

// fitmentAt answers the fitment the unit read shows at one position code, or
// nil for an empty position, the client-visible proof that a write landed
// on the unit it named. Position ids repeat across units of one axle
// configuration (lesson 2026-08-26), so "the fit landed" is only ever an
// assertion about a named unit's own read.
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

// The fit answers 201 with the id it minted and an empty warning list, and
// the unit read then shows the casing where it was put. "other" is a TRAILER
// so no odometer is the realistic shape (000025 exempts one) rather than a
// value this test has to invent; "mine" shares the configuration and so the
// identical position id, and its 1L must stay empty. A query keyed on the
// position alone would show the fit on both units.
func TestFitTyreHappyPath(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, mine, other, leftPos, _, _ := plantUnitFixture(t, ctx, admin, "fit-happy")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	tyreID := plantTyre(t, ctx, admin, tenantID, "FIT-HAPPY-"+uuid.NewString()[:8], nil)

	// occurredAt is sent explicitly here, the one place it is: it is the
	// field a workshop uses to record this morning's fit at lunchtime, it
	// reaches app.fit_tyre as a timestamptz through COALESCE, and no other
	// test would notice it never arriving. An hour back is inside
	// FR-FIT-016's 24-hour window, so no justification is required with it.
	occurredAt := time.Now().Add(-time.Hour).UTC().Format(time.RFC3339)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	rec := post(t, h, "/api/vehicles/"+other.String()+"/fitments", tenantID.String(), controller.String(),
		fmt.Sprintf(`{"tyreId":%q,"positionId":%q,"treadMm":"9.5","mountOrientation":"MARK_OUTBOARD","occurredAt":%q}`,
			tyreID, leftPos, occurredAt))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	require.Contains(t, rec.Body.String(), `"warnings":[]`, "no warnings must marshal as [], not null")

	var created fitmentCreatedBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &created))
	_, err := uuid.Parse(created.FitmentID)
	require.NoError(t, err, "the response carries the fitment id it minted")
	require.Empty(t, created.Warnings)

	fitted := fitmentAt(t, h, other.String(), tenantID.String(), controller.String(), "1L")
	require.NotNil(t, fitted.Fitment, "the unit read shows the casing that was just fitted")
	require.Equal(t, tyreID.String(), fitted.Fitment.TyreID)
	require.Equal(t, created.FitmentID, fitted.Fitment.FitmentID)
	require.Equal(t, "MARK_OUTBOARD", fitted.Fitment.MountOrientation)

	fittedAt, err := time.Parse(time.RFC3339, fitted.Fitment.FittedAt)
	require.NoError(t, err)
	require.WithinDuration(t, time.Now().Add(-time.Hour), fittedAt, time.Minute,
		"the fit was recorded at the instant the request named, not at now()")

	elsewhere := fitmentAt(t, h, mine.String(), tenantID.String(), controller.String(), "1L")
	require.Nil(t, elsewhere.Fitment, "the same position id on the other unit stays empty")
}

// plantDepotPosition gives a plantDepotWithVehicle unit, which plants no
// positions of its own, one steer-left position on the configuration that
// unit actually reads back, since each call to plantDepotWithVehicle mints a
// fresh axle configuration and no INSERT can serve two units at once.
func plantDepotPosition(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID, vehicleID uuid.UUID) uuid.UUID {
	t.Helper()
	var configID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT configuration_id FROM app.vehicle WHERE tenant_id = $1 AND id = $2`,
		tenantID, vehicleID).Scan(&configID))
	var posID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.position
		   (tenant_id, configuration_id, code, sequence, axle_number, axle_class, side, slot, is_spare)
		 VALUES ($1, $2, '1L', 1, 1, 'STEER'::app.axle_class, 'LEFT'::app.side, 'SINGLE'::app.fitment_slot, false)
		 RETURNING id`,
		tenantID, configID,
	).Scan(&posID))
	return posID
}

// FR-AUT-008 (errata D1) scopes a depot manager's writes to their own depots,
// and these four predate that decision (ADR-0013's accepted gap, TYRE-226).
// The controller making the same call is the control: without it, a handler
// that refused everyone would pass.
func TestFitTyreIsDepotScoped(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "fit-depot")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	manager := plantUser(t, ctx, admin, tenantID, auth.RoleDepotManager)
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	mineDepot, mineFleet := plantDepotWithVehicle(t, ctx, admin, tenantID)
	joinDepot(t, ctx, admin, tenantID, manager, mineDepot)
	_, elsewhereFleet := plantDepotWithVehicle(t, ctx, admin, tenantID)

	unitID := func(fleet string) uuid.UUID {
		var id uuid.UUID
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT id FROM app.vehicle WHERE tenant_id = $1 AND fleet_number = $2`, tenantID, fleet).Scan(&id))
		return id
	}
	mine, elsewhere := unitID(mineFleet), unitID(elsewhereFleet)
	minePos := plantDepotPosition(t, ctx, admin, tenantID, mine)
	elsewherePos := plantDepotPosition(t, ctx, admin, tenantID, elsewhere)

	suffix := uuid.NewString()[:8]
	mineTyre := plantTyre(t, ctx, admin, tenantID, "FIT-DEP-MINE-"+suffix, nil)
	elsewhereTyre := plantTyre(t, ctx, admin, tenantID, "FIT-DEP-ELSE-"+suffix, nil)

	rec := post(t, h, "/api/vehicles/"+elsewhere.String()+"/fitments",
		tenantID.String(), manager.String(), fitBody(elsewhereTyre, elsewherePos, "9.0", int64Ptr(1000)))
	require.Equal(t, http.StatusNotFound, rec.Code, rec.Body.String())
	var ref refusalBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, "not_found", ref.Code)

	// the refused write must not have written
	var open int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.fitment WHERE vehicle_id = $1 AND removed_at IS NULL`,
		elsewhere).Scan(&open))
	require.Zero(t, open)

	// control: the same call on the manager's own unit, and the controller's
	// on the out-of-depot one, both land
	require.Equal(t, http.StatusCreated,
		post(t, h, "/api/vehicles/"+mine.String()+"/fitments",
			tenantID.String(), manager.String(), fitBody(mineTyre, minePos, "9.0", int64Ptr(1000))).Code)
	require.Equal(t, http.StatusCreated,
		post(t, h, "/api/vehicles/"+elsewhere.String()+"/fitments",
			tenantID.String(), controller.String(), fitBody(elsewhereTyre, elsewherePos, "9.0", int64Ptr(1000))).Code)
}

// ADR-0012's TY009 deferral discharged: the trigger in 000025 fires through
// app.fit_tyre on a unit that has an odometer, and submitStatus is what turns
// it into a 422 the client can act on rather than a 500 the outbox retries
// for ever. Removing the TY009 entry from submitStatus must fail this test.
func TestFitOnHorseWithoutOdometerIsTY009(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, mine, _, leftPos, _, _ := plantUnitFixture(t, ctx, admin, "fit-ty009")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	tyreID := plantTyre(t, ctx, admin, tenantID, "FIT-TY009-"+uuid.NewString()[:8], nil)

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	rec := post(t, h, "/api/vehicles/"+mine.String()+"/fitments", tenantID.String(), controller.String(),
		fitBody(tyreID, leftPos, "9.5", nil))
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

// Occupancy is one_open_fitment_per_position's alone (000001). app.fit_tyre
// deliberately carries no pre-check, so the raw 23505 reaches Go and
// conflictCodes is what names it for a caller. Both tyres are IN_STOCK, so
// the second fit passes every check the function does make and can only be
// refused by the index.
func TestFitOnOccupiedPositionIs409PositionOccupied(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _, other, leftPos, _, _ := plantUnitFixture(t, ctx, admin, "fit-occupied")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	suffix := uuid.NewString()[:8]
	first := plantTyre(t, ctx, admin, tenantID, "FIT-OCC-A-"+suffix, nil)
	second := plantTyre(t, ctx, admin, tenantID, "FIT-OCC-B-"+suffix, nil)

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	path := "/api/vehicles/" + other.String() + "/fitments"
	require.Equal(t, http.StatusCreated,
		post(t, h, path, tenantID.String(), controller.String(), fitBody(first, leftPos, "9.5", nil)).Code)

	rec := post(t, h, path, tenantID.String(), controller.String(), fitBody(second, leftPos, "9.0", nil))
	require.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())

	var ref refusalBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
	require.Equal(t, "position_occupied", ref.Code)

	var landed int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.fitment WHERE tyre_id = $1`, second).Scan(&landed))
	require.Zero(t, landed, "the refused fit opened no second row on the position")
}

// FR-FIT-006/U11: the platform reports the tenant's configured policy, it
// does not decide what may be fitted. The warning reaches the wire AND the
// fitment lands. A handler that turned a warning into a refusal would pass
// the first assertion and fail the last.
func TestFitReturnsWarningsWithoutBlocking(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, mine, _, leftPos, _, _ := plantUnitFixture(t, ctx, admin, "fit-warning")
	plantRetreadPolicy(t, ctx, admin, tenantID, "STEER", false)
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	tyreID := plantRetreadTyre(t, ctx, admin, tenantID, "FIT-WARN-"+uuid.NewString()[:8])

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	rec := post(t, h, "/api/vehicles/"+mine.String()+"/fitments", tenantID.String(), controller.String(),
		fitBody(tyreID, leftPos, "9.5", int64Ptr(50000)))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())

	var created fitmentCreatedBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &created))
	require.Len(t, created.Warnings, 1)
	require.Equal(t, "RETREAD_ON_NON_PERMITTED_AXLE", created.Warnings[0].Code)
	require.NotEmpty(t, created.Warnings[0].Message)

	fitted := fitmentAt(t, h, mine.String(), tenantID.String(), controller.String(), "1L")
	require.NotNil(t, fitted.Fitment, "a warning is advice; the casing is on the unit")
	require.Equal(t, tyreID.String(), fitted.Fitment.TyreID)
}

// FR-FIT-009/CR-012: a removal that carries both odometers records the
// distance AND the provenance it was derived under, read back through the
// history the manager actually sees.
func TestRemoveFitmentWritesProvenance(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, mine, _, leftPos, _, _ := plantUnitFixture(t, ctx, admin, "remove-provenance")
	plantRemovalReasons(t, ctx, admin, tenantID, "WORN", "DAMAGED")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	tyreID := plantTyre(t, ctx, admin, tenantID, "REM-PROV-"+uuid.NewString()[:8], nil)

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	fitRec := post(t, h, "/api/vehicles/"+mine.String()+"/fitments", tenantID.String(), controller.String(),
		fitBody(tyreID, leftPos, "10.0", int64Ptr(10000)))
	require.Equal(t, http.StatusCreated, fitRec.Code, fitRec.Body.String())
	var created fitmentCreatedBody
	require.NoError(t, json.Unmarshal(fitRec.Body.Bytes(), &created))

	rec := post(t, h, "/api/fitments/"+created.FitmentID+"/remove", tenantID.String(), controller.String(),
		`{"reason":"WORN","treadMm":"4.0","odometer":10500}`)
	require.Equal(t, http.StatusNoContent, rec.Code, rec.Body.String())

	histRec := get(t, h, "/api/vehicles/"+mine.String()+"/fitments", tenantID.String(), controller.String())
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

	require.Nil(t, fitmentAt(t, h, mine.String(), tenantID.String(), controller.String(), "1L").Fitment,
		"the position is empty once the fitment is closed")
}

// plantDepotPositions gives a plantDepotWithVehicle unit the two running
// positions TestRotateTyresIsDepotScoped needs to have something to rotate,
// on the configuration that unit actually reads back, plantUnitFixture's
// column list and enum labels, copied exactly.
func plantDepotPositions(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID, vehicleID uuid.UUID) (left, right uuid.UUID) {
	t.Helper()
	var configID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT configuration_id FROM app.vehicle WHERE tenant_id = $1 AND id = $2`,
		tenantID, vehicleID).Scan(&configID))
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.position
		   (tenant_id, configuration_id, code, sequence, axle_number, axle_class, side, slot, is_spare)
		 VALUES ($1, $2, '1L', 1, 1, 'STEER'::app.axle_class, 'LEFT'::app.side, 'SINGLE'::app.fitment_slot, false)
		 RETURNING id`,
		tenantID, configID,
	).Scan(&left))
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.position
		   (tenant_id, configuration_id, code, sequence, axle_number, axle_class, side, slot, is_spare)
		 VALUES ($1, $2, '1R', 2, 1, 'STEER'::app.axle_class, 'RIGHT'::app.side, 'SINGLE'::app.fitment_slot, false)
		 RETURNING id`,
		tenantID, configID,
	).Scan(&right))
	return left, right
}

// FR-AUT-008's depot narrowing for a write that predates it; TestFitTyreIsDepotScoped
// carries why, and why the controller is the control (TYRE-226).
func TestRotateTyresIsDepotScoped(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "rotate-depot")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	manager := plantUser(t, ctx, admin, tenantID, auth.RoleDepotManager)
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	mineDepot, mineFleet := plantDepotWithVehicle(t, ctx, admin, tenantID)
	joinDepot(t, ctx, admin, tenantID, manager, mineDepot)
	_, elsewhereFleet := plantDepotWithVehicle(t, ctx, admin, tenantID)

	unitID := func(fleet string) uuid.UUID {
		var id uuid.UUID
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT id FROM app.vehicle WHERE tenant_id = $1 AND fleet_number = $2`, tenantID, fleet).Scan(&id))
		return id
	}
	mine, elsewhere := unitID(mineFleet), unitID(elsewhereFleet)
	mineLeft, mineRight := plantDepotPositions(t, ctx, admin, tenantID, mine)
	elsewhereLeft, elsewhereRight := plantDepotPositions(t, ctx, admin, tenantID, elsewhere)

	suffix := uuid.NewString()[:8]
	mineLeftTyre := plantTyre(t, ctx, admin, tenantID, "ROT-DEP-MINE-L-"+suffix, nil)
	mineRightTyre := plantTyre(t, ctx, admin, tenantID, "ROT-DEP-MINE-R-"+suffix, nil)
	elsewhereLeftTyre := plantTyre(t, ctx, admin, tenantID, "ROT-DEP-ELSE-L-"+suffix, nil)
	elsewhereRightTyre := plantTyre(t, ctx, admin, tenantID, "ROT-DEP-ELSE-R-"+suffix, nil)

	// fit as the controller, whose reach is tenant-wide, so both units carry
	// something to rotate regardless of which depot this test is proving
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

	// the refused rotation must not have moved anything
	left := fitmentAt(t, h, elsewhere.String(), tenantID.String(), controller.String(), "1L")
	right := fitmentAt(t, h, elsewhere.String(), tenantID.String(), controller.String(), "1R")
	require.NotNil(t, left.Fitment)
	require.NotNil(t, right.Fitment)
	require.Equal(t, elsewhereLeftTyre.String(), left.Fitment.TyreID, "the refused rotation moved nothing")
	require.Equal(t, elsewhereRightTyre.String(), right.Fitment.TyreID, "the refused rotation moved nothing")

	// control: the manager's own unit, and the controller's on the
	// out-of-depot one, both land
	mineSwap := fmt.Sprintf(`{"moves":[{"tyreId":%q,"toPositionId":%q,"treadMm":"8.5"},
	                              {"tyreId":%q,"toPositionId":%q,"treadMm":"7.5"}],"odometer":1500}`,
		mineLeftTyre, mineRight, mineRightTyre, mineLeft)
	require.Equal(t, http.StatusCreated,
		post(t, h, "/api/vehicles/"+mine.String()+"/rotations", tenantID.String(), manager.String(), mineSwap).Code)
	require.Equal(t, http.StatusCreated,
		post(t, h, "/api/vehicles/"+elsewhere.String()+"/rotations", tenantID.String(), controller.String(), swap).Code)
}

// FR-FIT-010/FR-FIT-014: a rotation is one set of moves or none of them.
// The valid swap runs first, so the 201 shape the unit screen's rotation form
// consumes is exercised and the "unchanged" assertion afterwards has a
// non-trivial state to be unchanged from. A rotation asserted only against a
// fresh unit would pass an implementation that silently wrote nothing at all.
func TestRotateIsAtomic(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _, other, leftPos, rightPos, _ := plantUnitFixture(t, ctx, admin, "rotate-atomic")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	suffix := uuid.NewString()[:8]
	leftTyre := plantTyre(t, ctx, admin, tenantID, "ROT-L-"+suffix, nil)
	rightTyre := plantTyre(t, ctx, admin, tenantID, "ROT-R-"+suffix, nil)

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	fitPath := "/api/vehicles/" + other.String() + "/fitments"
	require.Equal(t, http.StatusCreated,
		post(t, h, fitPath, tenantID.String(), controller.String(), fitBody(leftTyre, leftPos, "9.0", nil)).Code)
	require.Equal(t, http.StatusCreated,
		post(t, h, fitPath, tenantID.String(), controller.String(), fitBody(rightTyre, rightPos, "8.0", nil)).Code)

	rotatePath := "/api/vehicles/" + other.String() + "/rotations"
	swap := fmt.Sprintf(`{"moves":[{"tyreId":%q,"toPositionId":%q,"treadMm":"8.5"},
	                              {"tyreId":%q,"toPositionId":%q,"treadMm":"7.5"}]}`,
		leftTyre, rightPos, rightTyre, leftPos)
	rec := post(t, h, rotatePath, tenantID.String(), controller.String(), swap)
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
	require.Contains(t, byTyre, leftTyre.String())
	require.Contains(t, byTyre, rightTyre.String())

	// The second move's tread is outside the range every move records in, so
	// the set is refused: TY014, and the wire code has to be mapped for it
	// to arrive as anything but a 500.
	bad := fmt.Sprintf(`{"moves":[{"tyreId":%q,"toPositionId":%q,"treadMm":"8.0"},
	                             {"tyreId":%q,"toPositionId":%q,"treadMm":"0"}]}`,
		leftTyre, leftPos, rightTyre, rightPos)
	badRec := post(t, h, rotatePath, tenantID.String(), controller.String(), bad)
	require.Equal(t, http.StatusUnprocessableEntity, badRec.Code, badRec.Body.String())
	var ref refusalBody
	require.NoError(t, json.Unmarshal(badRec.Body.Bytes(), &ref))
	require.Equal(t, "TY014", ref.Code)

	// An empty set is refused by the function, not by Go: the length rule is
	// TY014's and this pins that no second copy of it grew here (ADR-0013 d.5).
	emptyRec := post(t, h, rotatePath, tenantID.String(), controller.String(), `{"moves":[]}`)
	require.Equal(t, http.StatusUnprocessableEntity, emptyRec.Code, emptyRec.Body.String())
	var emptyRef refusalBody
	require.NoError(t, json.Unmarshal(emptyRec.Body.Bytes(), &emptyRef))
	require.Equal(t, "TY014", emptyRef.Code)
	require.Equal(t, "a rotation is two or more moves", emptyRef.Message)

	// Not merely "unchanged from the start": the unit still shows the state
	// the valid swap left it in, down to the fitment ids. A refused set that
	// had closed and reopened one row would carry the right tyres on new
	// fitments and pass a tyre-id-only assertion.
	left := fitmentAt(t, h, other.String(), tenantID.String(), controller.String(), "1L")
	right := fitmentAt(t, h, other.String(), tenantID.String(), controller.String(), "1R")
	require.NotNil(t, left.Fitment)
	require.NotNil(t, right.Fitment)
	require.Equal(t, rightTyre.String(), left.Fitment.TyreID, "the refused rotation moved nothing")
	require.Equal(t, leftTyre.String(), right.Fitment.TyreID, "the refused rotation moved nothing")
	require.Equal(t, byTyre[rightTyre.String()], left.Fitment.FitmentID, "no fitment was closed and reopened")
	require.Equal(t, byTyre[leftTyre.String()], right.Fitment.FitmentID, "no fitment was closed and reopened")
}

// D6: every fitment write is ManageAssets, which a TECHNICIAN does not hold
// (it holds ViewFleet alone). Each body is well-formed so the refusal is
// provably the capability gate and not Go's shape validation, which runs
// before the transaction opens.
func TestFitmentWritesAreCapabilityGated(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _, other, leftPos, rightPos, _ := plantUnitFixture(t, ctx, admin, "fitment-gate")
	plantRemovalReasons(t, ctx, admin, tenantID, "WORN")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	technician := plantUser(t, ctx, admin, tenantID, auth.RoleTechnician)
	suffix := uuid.NewString()[:8]
	fitted := plantTyre(t, ctx, admin, tenantID, "GATE-FITTED-"+suffix, nil)
	spare := plantTyre(t, ctx, admin, tenantID, "GATE-SPARE-"+suffix, nil)

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	fitRec := post(t, h, "/api/vehicles/"+other.String()+"/fitments", tenantID.String(), controller.String(),
		fitBody(fitted, leftPos, "9.0", nil))
	require.Equal(t, http.StatusCreated, fitRec.Code, fitRec.Body.String())
	var created fitmentCreatedBody
	require.NoError(t, json.Unmarshal(fitRec.Body.Bytes(), &created))

	for _, tt := range []struct{ name, path, body string }{
		{"fit", "/api/vehicles/" + other.String() + "/fitments", fitBody(spare, rightPos, "9.0", nil)},
		{"remove", "/api/fitments/" + created.FitmentID + "/remove", `{"reason":"WORN","treadMm":"4.0"}`},
		// The destination and the per-unit reading are carried here too: the
		// capability is asked before any of them reaches SQL, so a field added
		// to this body must not open a path around the gate.
		{"rotate", "/api/vehicles/" + other.String() + "/rotations", fmt.Sprintf(
			`{"moves":[{"tyreId":%q,"toVehicleId":%q,"toPositionId":%q,"treadMm":"8.0"},
			           {"tyreId":%q,"toPositionId":%q,"treadMm":"8.0"}],
			  "odometers":{%q:1200}}`,
			fitted, other, rightPos, spare, leftPos, other)},
	} {
		t.Run(tt.name, func(t *testing.T) {
			rec := post(t, h, tt.path, tenantID.String(), technician.String(), tt.body)
			require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
		})
	}
}

// The handler-level invisibility probe, on every function-backed write
// (D6), not only the one that names a fitment id. Tenant A carries two open
// fitments on a TRAILER, so no removal-odometer rule applies (000025) and a
// rotation of the pair is a legal set; tenant B carries the removal_reasons
// vocabulary its request names and an IN_STOCK casing of its own. Each
// subtest is therefore refused by exactly one thing, RLS hiding tenant A's
// row, and each pins the message of the lookup that did the hiding, because
// a leak answers a DIFFERENT refusal rather than the same one differently
// worded (see each subtest).
func TestFitmentWriteCrossTenantIsInvisible(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantA, _, otherA, leftPosA, rightPosA, sparePosA := plantUnitFixture(t, ctx, admin, "fitment-xten-a")
	controllerA := plantUser(t, ctx, admin, tenantA, auth.RoleController)
	suffix := uuid.NewString()[:8]
	leftTyreA := plantTyre(t, ctx, admin, tenantA, "XTEN-L-"+suffix, nil)
	rightTyreA := plantTyre(t, ctx, admin, tenantA, "XTEN-R-"+suffix, nil)

	tenantB, _ := plantTenant(t, ctx, admin, "fitment-xten-b")
	plantRemovalReasons(t, ctx, admin, tenantB, "WORN")
	controllerB := plantUser(t, ctx, admin, tenantB, auth.RoleController)
	tyreB := plantTyre(t, ctx, admin, tenantB, "XTEN-B-"+suffix, nil)

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	fitPathA := "/api/vehicles/" + otherA.String() + "/fitments"
	fitA := func(tyreID, positionID uuid.UUID, tread string) string {
		rec := post(t, h, fitPathA, tenantA.String(), controllerA.String(), fitBody(tyreID, positionID, tread, nil))
		require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
		var created fitmentCreatedBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &created))
		return created.FitmentID
	}
	leftFit := fitA(leftTyreA, leftPosA, "9.0")
	rightFit := fitA(rightTyreA, rightPosA, "8.0")

	refuses := func(t *testing.T, rec *httptest.ResponseRecorder, message string) {
		t.Helper()
		require.Equal(t, http.StatusUnprocessableEntity, rec.Code,
			"tenant B reached tenant A's row: RLS leaked it (got %s)", rec.Body.String())
		var ref refusalBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
		require.Equal(t, "TY012", ref.Code)
		require.Equal(t, message, ref.Message)
	}

	// A leak would let this SUCCEED outright: the fitment is open, its unit
	// is a TRAILER so no removal odometer is required, and "WORN" is in
	// tenant B's own vocabulary.
	t.Run("remove", func(t *testing.T) {
		refuses(t, post(t, h, "/api/fitments/"+leftFit+"/remove", tenantB.String(), controllerB.String(),
			`{"reason":"WORN","treadMm":"4.0"}`), "no such fitment in this fleet")
	})

	// The casing named is tenant B's own and IN_STOCK, so app.fit_tyre's
	// three TY012 tyre-state guards all pass before the unit is ever looked
	// up: no such tyre, already FITTED, and any state other than IN_STOCK.
	// The refusal below can only be the unit lookup, and only RLS can make
	// that one fail. A leak could not answer this same refusal differently
	// worded: it would get past the lookup to fitment_vehicle_id_fkey, whose
	// composite (tenant_id, vehicle_id) pair is unsatisfiable across tenants,
	// and answer 23503 as invalid_submission, so the code is pinned as well
	// as the message.
	t.Run("fit", func(t *testing.T) {
		refuses(t, post(t, h, "/api/vehicles/"+otherA.String()+"/fitments", tenantB.String(), controllerB.String(),
			fitBody(tyreB, sparePosA, "9.0", nil)), "no such unit in this fleet")
	})

	// A leak would let this SUCCEED outright too: both fitments are open on
	// one TRAILER and the two moves are a legal swap, which is why the unit
	// lookup app.rotate_tyres opens with is the only thing that can refuse it.
	t.Run("rotate", func(t *testing.T) {
		// Both fields name tenant A's own unit, so the anchor lookup is
		// still the only thing that can refuse this. A destination and a
		// per-unit reading are read long after it.
		swap := fmt.Sprintf(`{"moves":[{"tyreId":%q,"toVehicleId":%q,"toPositionId":%q,"treadMm":"8.5"},
		                              {"tyreId":%q,"toPositionId":%q,"treadMm":"7.5"}],
		                      "odometers":{%q:1200}}`,
			leftTyreA, otherA, rightPosA, rightTyreA, leftPosA, otherA)
		refuses(t, post(t, h, "/api/vehicles/"+otherA.String()+"/rotations", tenantB.String(), controllerB.String(),
			swap), "no such unit in this fleet")
	})

	// Tenant A's two fitments are still the same open rows on the same
	// positions, and tenant B's casing is on nothing.
	for _, want := range []struct {
		fitmentID string
		position  uuid.UUID
	}{{leftFit, leftPosA}, {rightFit, rightPosA}} {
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

// Shape refusals the handler owns, answered before any transaction opens
// (ADR-0013 d.5), and the one it deliberately does not own. An instant that
// will not parse and an orientation outside app.mount_orientation would both
// otherwise reach a cast unnamed. instantField's note (fitments.go) says
// why the handler names them first.
func TestFitmentWriteRefusesMalformedFields(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _, other, leftPos, _, _ := plantUnitFixture(t, ctx, admin, "fit-malformed")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	tyreID := plantTyre(t, ctx, admin, tenantID, "MALFORMED-"+uuid.NewString()[:8], nil)

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	path := "/api/vehicles/" + other.String() + "/fitments"

	// Parsed in Go, so the field is named back to the caller; a raw
	// "yesterday" reaching $7::timestamptz is a 500.
	badInstant := post(t, h, path, tenantID.String(), controller.String(), fmt.Sprintf(
		`{"tyreId":%q,"positionId":%q,"treadMm":"9.0","mountOrientation":"MARK_OUTBOARD","occurredAt":"yesterday"}`,
		tyreID, leftPos))
	require.Equal(t, http.StatusUnprocessableEntity, badInstant.Code, badInstant.Body.String())
	var instantRef refusalBody
	require.NoError(t, json.Unmarshal(badInstant.Body.Bytes(), &instantRef))
	require.Equal(t, "invalid_submission", instantRef.Code)
	require.Contains(t, instantRef.Message, "occurredAt")

	// The enum cast is the authority on which orientations exist (D13), so
	// this arrives as 22P02 and is mapped, not as a list duplicated in Go.
	badOrientation := post(t, h, path, tenantID.String(), controller.String(), fmt.Sprintf(
		`{"tyreId":%q,"positionId":%q,"treadMm":"9.0","mountOrientation":"SIDEWAYS"}`,
		tyreID, leftPos))
	require.Equal(t, http.StatusUnprocessableEntity, badOrientation.Code, badOrientation.Body.String())

	var landed int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.fitment WHERE tyre_id = $1`, tyreID).Scan(&landed))
	require.Zero(t, landed, "neither refusal wrote a fitment")
}

// The WITH CHECK half, which no handler can reach: every handler binds
// tenant_id from the session, so only a raw insert naming another tenant
// exercises it (admin_test.go's TestWriteAimedAtAnotherTenantIsRefused).
// Every id is tenant B's own and created_by is a real tenant-B user, so the
// composite FKs (000017) cannot be what refuses this row. The one thing
// wrong with it is that tenant A is writing it (lesson 2026-08-28).
func TestWriteAimedAtAnotherTenantIsRefused_Fitment(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantA, _, _, _, _, _ := plantUnitFixture(t, ctx, admin, "fitment-withcheck-a")
	tenantB, _, otherB, leftPosB, _, _ := plantUnitFixture(t, ctx, admin, "fitment-withcheck-b")
	userA := plantUser(t, ctx, admin, tenantA, auth.RoleController)
	userB := plantUser(t, ctx, admin, tenantB, auth.RoleController)
	tyreB := plantTyre(t, ctx, admin, tenantB, "SMUGGLED-FIT-"+uuid.NewString()[:8], nil)

	err := s.InActorTx(ctx, store.ActorKey{TenantID: tenantA, UserID: userA}, func(tx pgx.Tx, _ auth.Actor) error {
		_, err := tx.Exec(ctx,
			`INSERT INTO app.fitment (tenant_id, tyre_id, vehicle_id, position_id, fitted_at,
			                          fitted_odometer, fitted_tread_mm, mount_orientation, created_by)
			 VALUES ($1, $2, $3, $4, now(), 1000, 9.0, 'MARK_OUTBOARD'::app.mount_orientation, $5)`,
			tenantB, tyreB, otherB, leftPosB, userB)
		return err
	})
	require.Error(t, err, "a fitment aimed at another tenant was accepted")

	var pgErr *pgconn.PgError
	require.ErrorAs(t, err, &pgErr)
	// 42501 is insufficient_privilege, which is how row-level security
	// refuses a write it will not admit.
	require.Equal(t, "42501", pgErr.Code)
	// By name: the table is audited, and audit_log's policy answers 42501
	// too (docs/lessons.md 2026-09-08).
	require.Contains(t, pgErr.Message, `row-level security policy for table "fitment"`)

	var landed int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.fitment WHERE tyre_id = $1`, tyreB).Scan(&landed))
	require.Zero(t, landed)
}

// maxTextLen on the four free-text fields the fitment surface added. The
// actor is a DRIVER, which holds none of the capabilities these three
// handlers require, so a 422 is only possible if the length check runs
// before withActor opens a transaction, and the control at the end (the same
// actor, the same route, a short value) is what shows the 403 is otherwise
// what this actor gets. Nothing is planted beyond the tenant and the user:
// every id below is a random uuid, and a handler that reached the database
// with one would answer 404 or a refusal rather than 422.
func TestFitmentTextFieldsAreLengthCapped(t *testing.T) {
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

	// The control: the same routes and the same actor, with the capped field at
	// maxTextLen rather than one over. Each answers 403, so the 422s above are
	// the cap, not the route, the actor or anything else in the request. The
	// remove route has one control for its two capped fields: it holds
	// backdateReason at the cap beside a short reason, so it is a one-field
	// delta from the backdate-reason row and not from the removal-reason one.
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

// The five surfaces B5 added whose capability gate nothing asserted. Each
// row's 403 can only come from the require() call named beside it: withActor
// answers 403 in exactly two places (httpapi.go's errForbidden branch and its
// store.ErrNoSuchActor branch), and every actor below is a live user of the
// tenant it calls with, so the second branch cannot fire.
//
// The TECHNICIAN rows are what make the ManageAssets ones discriminate. That
// role holds ViewFleet and nothing else (auth.go's capabilities map), so the
// same actor is admitted to the three ViewFleet reads and refused the two
// ManageAssets surfaces, the gate under test is the capability itself, not
// tenant membership and not the route.
func TestFitmentSurfaceEndpointsAreCapabilityGated(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, mine, _, _, _, _ := plantUnitFixture(t, ctx, admin, "fitment-gate")
	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	technician := plantUser(t, ctx, admin, tenantID, auth.RoleTechnician)
	tyreID := plantRemovedTyre(t, ctx, admin, tenantID, "GATE-"+uuid.NewString()[:8])
	retreader, _ := plantDepotOfType(t, ctx, admin, tenantID, "RETREADER")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	// A dispatch body that would otherwise be accepted: destination, depotId
	// and the date are all validated ahead of withActor (tyres.go's
	// dispatchTyre), so a malformed one would answer 422 and prove nothing
	// about the gate behind it.
	dispatchBody := fmt.Sprintf(`{"destination":"AT_RETREADER","depotId":%q}`, retreader)

	for _, tc := range []struct {
		name   string
		method string
		path   string
		body   string
		actor  uuid.UUID
		want   int
	}{
		// units.go listDepots: require(a, auth.ViewFleet), since the
		// dashboard's depot filter is a read a TECHNICIAN must reach
		// (FR-DSH-011, U42). The TECHNICIAN row proves the gate is ViewFleet
		// and not ManageAssets; holding no depot, the technician now reads
		// only their own depots, none (FR-AUT-023).
		{"depots admit a technician", http.MethodGet, "/api/depots", "", technician, http.StatusOK},
		{"depots refuse a driver", http.MethodGet, "/api/depots", "", driver, http.StatusForbidden},

		// units.go listOpenFitments: require(a, auth.ViewFleet). open=true is
		// on the path because the unsupported-filter 400 is written before
		// withActor is entered, so a bare /api/fitments would answer 400 and
		// never reach the gate.
		{"open fitments refuse a driver", http.MethodGet, "/api/fitments?open=true", "", driver, http.StatusForbidden},
		{"open fitments admit a technician", http.MethodGet, "/api/fitments?open=true", "", technician, http.StatusOK},

		// units.go listUnitFitments: require(a, auth.ViewFleet).
		{"unit fitments refuse a driver", http.MethodGet, "/api/vehicles/" + mine.String() + "/fitments", "",
			driver, http.StatusForbidden},
		{"unit fitments admit a technician", http.MethodGet, "/api/vehicles/" + mine.String() + "/fitments", "",
			technician, http.StatusOK},

		// tyres.go dispatchTyre: require(a, auth.ManageAssets).
		{"dispatch refuses a driver", http.MethodPost, "/api/tyres/" + tyreID.String() + "/dispatch", dispatchBody,
			driver, http.StatusForbidden},
		{"dispatch refuses a technician", http.MethodPost, "/api/tyres/" + tyreID.String() + "/dispatch", dispatchBody,
			technician, http.StatusForbidden},

		// tyres.go returnTyreToStock: require(a, auth.ManageAssets). An empty
		// body is a valid request here, depotId is optional, so the refusal
		// cannot be a validation one.
		{"return refuses a driver", http.MethodPost, "/api/tyres/" + tyreID.String() + "/return", `{}`,
			driver, http.StatusForbidden},
		{"return refuses a technician", http.MethodPost, "/api/tyres/" + tyreID.String() + "/return", `{}`,
			technician, http.StatusForbidden},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var rec *httptest.ResponseRecorder
			if tc.method == http.MethodGet {
				rec = get(t, h, tc.path, tenantID.String(), tc.actor.String())
			} else {
				rec = post(t, h, tc.path, tenantID.String(), tc.actor.String(), tc.body)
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

	// Nothing the refused writes named moved: a 403 is refused before
	// app.dispatch_tyre and app.return_tyre_to_stock are ever called.
	var state string
	var jobs int
	require.NoError(t, admin.QueryRow(ctx, `SELECT state::text FROM app.tyre WHERE id = $1`, tyreID).Scan(&state))
	require.Equal(t, "REMOVED", state)
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.retread_job WHERE tyre_id = $1`, tyreID).Scan(&jobs))
	require.Zero(t, jobs)
}

// plantRotationRig couples plantUnitFixture's two units into one open rig, so
// a rotation anchored on either has the other in scope (U16, FR-VEH-031). The
// motive unit goes in as member 1, the order every rig is written in (000037's
// U7); the start is backdated because the scope is resolved at the rotation's
// own instant, against a `effective_from <=` that a row stamped in the same
// statement does not reliably satisfy.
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

// A rotation crosses the units of one rig, and each unit's reading is its own
// (U15, U20, FR-FIT-002). The horse is the only unit here that has an
// odometer, which is what makes the control real: the same set with no
// odometers key is refused TY009 by the closure of the horse's fitment, so a
// reading reaching the function is the only way the set below can land.
func TestRotateCrossesUnitsAndReadsAnOdometerPerUnit(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, horse, trailer, leftPos, rightPos, _ := plantUnitFixture(t, ctx, admin, "rotate-rig")
	plantRotationRig(t, ctx, admin, tenantID, horse, trailer)
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	suffix := uuid.NewString()[:8]
	trailerTyre := plantTyre(t, ctx, admin, tenantID, "RIG-T-"+suffix, nil)
	horseTyre := plantTyre(t, ctx, admin, tenantID, "RIG-H-"+suffix, nil)

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	require.Equal(t, http.StatusCreated, post(t, h, "/api/vehicles/"+trailer.String()+"/fitments",
		tenantID.String(), controller.String(), fitBody(trailerTyre, leftPos, "9.0", nil)).Code)
	require.Equal(t, http.StatusCreated, post(t, h, "/api/vehicles/"+horse.String()+"/fitments",
		tenantID.String(), controller.String(), fitBody(horseTyre, rightPos, "8.0", int64Ptr(1000))).Code)

	// Anchored on the trailer: the trailer's casing names the horse as its
	// destination and the horse's casing names none, so the second move is the
	// one that has to land on the unit the request was addressed to (U17).
	rotatePath := "/api/vehicles/" + trailer.String() + "/rotations"
	moves := fmt.Sprintf(
		`{"tyreId":%q,"toVehicleId":%q,"toPositionId":%q,"treadMm":"8.5"},
		 {"tyreId":%q,"toPositionId":%q,"treadMm":"7.5"}`,
		trailerTyre, horse, leftPos, horseTyre, rightPos)

	control := post(t, h, rotatePath, tenantID.String(), controller.String(),
		`{"moves":[`+moves+`]}`)
	require.Equal(t, http.StatusUnprocessableEntity, control.Code, control.Body.String())
	var controlRef refusalBody
	require.NoError(t, json.Unmarshal(control.Body.Bytes(), &controlRef))
	require.Equal(t, "TY009", controlRef.Code, "the horse's closure has no reading to record")

	rec := post(t, h, rotatePath, tenantID.String(), controller.String(),
		fmt.Sprintf(`{"moves":[%s],"odometers":{%q:1200}}`, moves, horse))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	var rotated rotationCreatedBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &rotated))
	require.Len(t, rotated.Moves, 2)

	at := func(vehicleID uuid.UUID, code string) *unitPositionBody {
		return fitmentAt(t, h, vehicleID.String(), tenantID.String(), controller.String(), code)
	}
	crossed := at(horse, "1L")
	require.NotNil(t, crossed.Fitment, "the move naming a destination unit crossed to it")
	require.Equal(t, trailerTyre.String(), crossed.Fitment.TyreID)
	stayed := at(trailer, "1R")
	require.NotNil(t, stayed.Fitment, "the move naming no destination landed on the anchor")
	require.Equal(t, horseTyre.String(), stayed.Fitment.TyreID)
	require.Nil(t, at(trailer, "1L").Fitment, "the crossed casing left the trailer")
	require.Nil(t, at(horse, "1R").Fitment, "the casing that came off the horse left it")

	require.NotNil(t, crossed.Fitment.FittedOdometer, "the horse's reading opened the fitment on it")
	require.Equal(t, int64(1200), *crossed.Fitment.FittedOdometer)
	require.Nil(t, stayed.Fitment.FittedOdometer, "a trailer has no reading to record")

	// Keys exactly as the API returned them. fitments.go's odometerPayload
	// says why.
	back := fmt.Sprintf(
		`{"moves":[{"tyreId":%q,"toVehicleId":%q,"toPositionId":%q,"treadMm":"8.0"},
		           {"tyreId":%q,"toVehicleId":%q,"toPositionId":%q,"treadMm":"7.0"}],
		  "odometers":{%q:1400}}`,
		trailerTyre, trailer, leftPos, horseTyre, horse, rightPos,
		strings.ToUpper(horse.String()))
	backRec := post(t, h, rotatePath, tenantID.String(), controller.String(), back)
	require.Equal(t, http.StatusCreated, backRec.Code, backRec.Body.String())
	returned := at(horse, "1R")
	require.NotNil(t, returned.Fitment)
	require.Equal(t, horseTyre.String(), returned.Fitment.TyreID)
	require.NotNil(t, returned.Fitment.FittedOdometer, "an uppercase key still reads as this unit's")
	require.Equal(t, int64(1400), *returned.Fitment.FittedOdometer)
}

// One odometer means the unit the request is addressed to. FR-FIT-002 records
// a reading per unit, so the single value is normalised into that shape here;
// reaching the function as a bare number is a payload of the wrong type.
func TestRotateNormalisesTheLoneOdometer(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, horse, _, leftPos, rightPos, _ := plantUnitFixture(t, ctx, admin, "rotate-lone-odo")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	suffix := uuid.NewString()[:8]
	leftTyre := plantTyre(t, ctx, admin, tenantID, "LONE-L-"+suffix, nil)
	rightTyre := plantTyre(t, ctx, admin, tenantID, "LONE-R-"+suffix, nil)

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	fitPath := "/api/vehicles/" + horse.String() + "/fitments"
	require.Equal(t, http.StatusCreated, post(t, h, fitPath, tenantID.String(), controller.String(),
		fitBody(leftTyre, leftPos, "9.0", int64Ptr(1000))).Code)
	require.Equal(t, http.StatusCreated, post(t, h, fitPath, tenantID.String(), controller.String(),
		fitBody(rightTyre, rightPos, "8.0", int64Ptr(1000))).Code)

	rec := post(t, h, "/api/vehicles/"+horse.String()+"/rotations", tenantID.String(), controller.String(),
		fmt.Sprintf(`{"moves":[{"tyreId":%q,"toPositionId":%q,"treadMm":"8.5"},
		                       {"tyreId":%q,"toPositionId":%q,"treadMm":"7.5"}],
		              "odometer":1500}`,
			leftTyre, rightPos, rightTyre, leftPos))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())

	for _, code := range []string{"1L", "1R"} {
		at := fitmentAt(t, h, horse.String(), tenantID.String(), controller.String(), code)
		require.NotNil(t, at.Fitment)
		require.NotNil(t, at.Fitment.FittedOdometer, "the lone reading is the anchor unit's")
		require.Equal(t, int64(1500), *at.Fitment.FittedOdometer)
	}
}

// The shapes this handler refuses before a transaction opens, and the one
// contradiction it will not resolve. fitments.go's odometerPayload says why.
func TestRotateRefusesContradictoryAndMalformedFields(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, horse, _, leftPos, rightPos, _ := plantUnitFixture(t, ctx, admin, "rotate-shapes")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	suffix := uuid.NewString()[:8]
	leftTyre := plantTyre(t, ctx, admin, tenantID, "SHAPE-L-"+suffix, nil)
	rightTyre := plantTyre(t, ctx, admin, tenantID, "SHAPE-R-"+suffix, nil)

	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	fitPath := "/api/vehicles/" + horse.String() + "/fitments"
	require.Equal(t, http.StatusCreated, post(t, h, fitPath, tenantID.String(), controller.String(),
		fitBody(leftTyre, leftPos, "9.0", int64Ptr(1000))).Code)
	require.Equal(t, http.StatusCreated, post(t, h, fitPath, tenantID.String(), controller.String(),
		fitBody(rightTyre, rightPos, "8.0", int64Ptr(1000))).Code)

	// The one body every case below varies, so each is refused by the field it
	// names and not by a second thing wrong with it.
	swap := func(extra string) string {
		return fmt.Sprintf(`{"moves":[{"tyreId":%q,"toPositionId":%q,"treadMm":"8.5"},
		                              {"tyreId":%q,"toPositionId":%q,"treadMm":"7.5"}]%s}`,
			leftTyre, rightPos, rightTyre, leftPos, extra)
	}
	rotatePath := "/api/vehicles/" + horse.String() + "/rotations"

	// exact, not contains, wherever one case's expected text is a prefix of
	// another's: "odometer" is a substring of "odometers", so a decoder that
	// answered "odometers" for both would satisfy a contains-check on each.
	// The odometers case also catches a caller's map key leaking into the
	// refusal through a handler (ADR-0012); request_internal_test.go holds
	// typeErrorField's other paths.
	for _, tt := range []struct {
		name     string
		body     string
		status   int
		code     string
		contains []string
		exact    string
	}{
		{
			name:     "the odometer given two ways",
			body:     swap(fmt.Sprintf(`,"odometer":1500,"odometers":{%q:1500}`, horse)),
			status:   http.StatusUnprocessableEntity,
			code:     "invalid_submission",
			contains: []string{"odometer", "odometers"},
		},
		{
			name:   "an odometer that is not a number",
			body:   swap(`,"odometer":"1500"`),
			status: http.StatusBadRequest,
			code:   "malformed_json",
			exact:  "odometer holds a value of the wrong type",
		},
		{
			name:   "a reading that is not a number",
			body:   swap(fmt.Sprintf(`,"odometers":{%q:"1500"}`, horse)),
			status: http.StatusBadRequest,
			code:   "malformed_json",
			exact:  "odometers holds a value of the wrong type",
		},
		{
			// In SQL the destination is cast before any refusal can name it,
			// so a malformed one arrives there as a bare 22P02; this side is
			// the only guard that can point a form at the move it came from.
			name: "a destination that is not a uuid",
			body: fmt.Sprintf(`{"moves":[{"tyreId":%q,"toVehicleId":"not-a-unit","toPositionId":%q,"treadMm":"8.5"},
			                             {"tyreId":%q,"toPositionId":%q,"treadMm":"7.5"}],
			                    "odometers":{%q:1500}}`,
				leftTyre, rightPos, rightTyre, leftPos, horse),
			status:   http.StatusUnprocessableEntity,
			code:     "invalid_submission",
			contains: []string{"moves[0].toVehicleId"},
		},
		{
			// Beside a key that IS a unit of this rotation, so the alternative
			// to this side naming the field is app.rotate_tyres' own TY014
			// about a key it does not recognise, not a set that lands.
			name:     "an odometers key that is not a uuid",
			body:     swap(fmt.Sprintf(`,"odometers":{"not-a-unit":1500,%q:1500}`, horse)),
			status:   http.StatusUnprocessableEntity,
			code:     "invalid_submission",
			contains: []string{"odometers.not-a-unit"},
		},
	} {
		t.Run(tt.name, func(t *testing.T) {
			rec := post(t, h, rotatePath, tenantID.String(), controller.String(), tt.body)
			require.Equal(t, tt.status, rec.Code, rec.Body.String())
			var ref refusalBody
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
			require.Equal(t, tt.code, ref.Code)
			for _, want := range tt.contains {
				require.Contains(t, ref.Message, want)
			}
			if tt.exact != "" {
				require.Equal(t, tt.exact, ref.Message)
			}
		})
	}

	// The control: the same set, the same actor, one well-formed reading.
	// Without it every case above would also pass against a route that refused
	// everything.
	ok := post(t, h, rotatePath, tenantID.String(), controller.String(),
		swap(fmt.Sprintf(`,"odometers":{%q:1500}`, horse)))
	require.Equal(t, http.StatusCreated, ok.Code, ok.Body.String())

	// Two closures, one per casing: none of the refusals above closed a row.
	var closed int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.fitment WHERE tyre_id = ANY($1) AND removed_at IS NOT NULL`,
		[]uuid.UUID{leftTyre, rightTyre}).Scan(&closed))
	require.Equal(t, 2, closed, "only the control's rotation closed a fitment")
}

// movementUnderTest is one of the three unit movements, set up on a tenant
// of its own: where it posts, its body before a day or a reason is added,
// the wire name of its back-date reason, and a read of the instant it wrote
// and the reason it stored (TYRE-240).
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

// setUpMovement plants a fit, a removal or a rotation on the fixture's
// trailer, whose casings need no odometer (000025). A removal's and a
// rotation's casings are fitted five days back, so nothing of theirs is
// recorded on the day each case names.
func setUpMovement(t *testing.T, ctx context.Context, admin *pgx.Conn, h http.Handler, kind string) movementUnderTest {
	t.Helper()
	tenantID, _, other, leftPos, rightPos, _ := plantUnitFixture(t, ctx, admin, "day-"+kind)
	plantRemovalReasons(t, ctx, admin, tenantID, "WORN")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	fitted := func(pos uuid.UUID) (uuid.UUID, string) {
		tyreID := plantTyre(t, ctx, admin, tenantID, "DAY-"+uuid.NewString()[:8], nil)
		rec := post(t, h, "/api/vehicles/"+other.String()+"/fitments", tenantID.String(), controller.String(),
			fmt.Sprintf(`{"tyreId":%q,"positionId":%q,"treadMm":"10.0","mountOrientation":"MARK_OUTBOARD","occurredAt":%q,"reason":"fitted from the sheet"}`,
				tyreID, pos, tenantDaysAgo(t, ctx, admin, tenantID, 5).Format(time.RFC3339)))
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
	m := movementUnderTest{tenantID: tenantID, controller: controller, reasonKey: "backdateReason"}
	switch kind {
	case "fit":
		tyreID := plantTyre(t, ctx, admin, tenantID, "DAY-"+uuid.NewString()[:8], nil)
		m.path = "/api/vehicles/" + other.String() + "/fitments"
		m.body = map[string]any{"tyreId": tyreID, "positionId": leftPos, "treadMm": "10.0",
			"mountOrientation": "MARK_OUTBOARD"}
		m.reasonKey = "reason"
		m.stamped = read(`SELECT f.fitted_at, e.reason FROM app.fitment f
		                   JOIN app.tyre_event e ON e.tyre_id = f.tyre_id AND e.type = 'FITTED'
		                  WHERE f.tyre_id = $1`, tyreID)
	case "remove":
		_, fitmentID := fitted(leftPos)
		m.path = "/api/fitments/" + fitmentID + "/remove"
		m.body = map[string]any{"reason": "WORN", "treadMm": "4.0"}
		m.stamped = read(`SELECT f.removed_at, e.payload->>'backdate_reason' FROM app.fitment f
		                   JOIN app.tyre_event e ON e.tyre_id = f.tyre_id AND e.type = 'REMOVED'
		                  WHERE f.id = $1`, fitmentID)
	case "rotate":
		left, _ := fitted(leftPos)
		right, _ := fitted(rightPos)
		m.path = "/api/vehicles/" + other.String() + "/rotations"
		m.body = map[string]any{"moves": []map[string]any{
			{"tyreId": left, "toPositionId": rightPos, "treadMm": "9.0"},
			{"tyreId": right, "toPositionId": leftPos, "treadMm": "9.0"},
		}}
		m.stamped = read(`SELECT f.fitted_at, e.payload->>'backdate_reason' FROM app.fitment f
		                   JOIN app.tyre_event e ON e.payload->>'fitment_id' = f.id::text AND e.type = 'ROTATED'
		                  WHERE f.tyre_id = $1 AND f.removed_at IS NULL`, left)
	default:
		t.Fatalf("no movement %s", kind)
	}
	return m
}

// tenantMidnight is the tenant's start of a day, read on the admin
// connection from the tenant's own zone, never Go's (rule 6).
func tenantMidnight(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID, day string) time.Time {
	t.Helper()
	var at time.Time
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT ($2::date)::timestamp AT TIME ZONE timezone FROM app.tenant WHERE id = $1`,
		tenantID, day).Scan(&at))
	return at
}

var dayMovements = []string{"fit", "remove", "rotate"}

// FR-FIT-016 as amended (U253): the day reaches SQL as text, and the row
// lands at the tenant's start of that day carrying the reason, where the
// movement's own event keeps it.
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

// waitUntilBlocked polls until the backend is waiting on a lock, so the test
// releases the other session only once this one has read and is waiting.
func waitUntilBlocked(t *testing.T, ctx context.Context, admin *pgx.Conn, pid uint32) {
	t.Helper()
	deadline := time.Now().Add(15 * time.Second)
	for time.Now().Before(deadline) {
		var waiting *string
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1`, pid).Scan(&waiting))
		if waiting != nil && *waiting == "Lock" {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("backend %d never waited on a lock", pid)
}

// BR-FIT-002 between two sessions (TYRE-240 F1). Session B fits a casing
// into a position for four days back, takes it off for three days back, and
// holds its transaction open. Session A then fits, or rotates, another
// casing into the same position for five days back. Its reads see committed
// rows only, so unless the pair's writers queue, A finds the position empty
// and its row goes in once B commits, open across B's closed span.
func TestAMovementIntoAPositionWaitsOutAConcurrentWriterOfIt(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	s, admin := testStore(t, ctx)
	for _, kind := range []string{"fit", "rotate"} {
		t.Run(kind, func(t *testing.T) {
			tenantID, _, other, leftPos, rightPos, sparePos := plantUnitFixture(t, ctx, admin, "race-"+kind)
			plantRemovalReasons(t, ctx, admin, tenantID, "WORN")
			controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
			key := store.ActorKey{TenantID: tenantID, UserID: controller}
			tyre := func() uuid.UUID {
				return plantTyre(t, ctx, admin, tenantID, "RACE-"+uuid.NewString()[:8], nil)
			}
			const fitSQL = `SELECT fitment_id FROM app.fit_tyre($1, $2, $3, 10.0, 'MARK_OUTBOARD',
			                  p_reason => 'job card',
			                  p_occurred_on => (SELECT app.tenant_today(t.timezone) FROM app.tenant t) - $4::int)`
			fitFor := func(tx pgx.Tx, tyreID, pos uuid.UUID, days int) (uuid.UUID, error) {
				var fit uuid.UUID
				err := tx.QueryRow(ctx, fitSQL, tyreID, other, pos, days).Scan(&fit)
				return fit, err
			}

			// A's own move. A rotation's casings sit on the other two
			// positions from ten days back, committed before the race starts.
			var aMove func(tx pgx.Tx) error
			switch kind {
			case "fit":
				y := tyre()
				aMove = func(tx pgx.Tx) error {
					_, err := fitFor(tx, y, leftPos, 5)
					return err
				}
			case "rotate":
				x, w := tyre(), tyre()
				require.NoError(t, s.InActorTx(ctx, key, func(tx pgx.Tx, _ auth.Actor) error {
					if _, err := fitFor(tx, x, rightPos, 10); err != nil {
						return err
					}
					_, err := fitFor(tx, w, sparePos, 10)
					return err
				}))
				moves, err := json.Marshal([]map[string]any{
					{"tyre_id": x, "to_position_id": leftPos, "tread_mm": 9.0},
					{"tyre_id": w, "to_position_id": rightPos, "tread_mm": 9.0},
				})
				require.NoError(t, err)
				aMove = func(tx pgx.Tx) error {
					_, err := tx.Exec(ctx,
						`SELECT app.rotate_tyres($1, $2::jsonb, p_backdate_reason => 'job card',
						        p_occurred_on => (SELECT app.tenant_today(t.timezone) FROM app.tenant t) - 5)`,
						other, string(moves))
					return err
				}
			}

			// Registered after the tenant's cleanup, so it runs first: B's
			// open transaction would otherwise hold the tenant's delete.
			release := make(chan struct{})
			released := false
			free := func() {
				if !released {
					released = true
					close(release)
				}
			}
			t.Cleanup(free)

			bReady, bDone := make(chan struct{}), make(chan error, 1)
			z := tyre()
			go func() {
				bDone <- s.InActorTx(ctx, key, func(tx pgx.Tx, _ auth.Actor) error {
					fit, err := fitFor(tx, z, leftPos, 4)
					if err != nil {
						return err
					}
					if _, err := tx.Exec(ctx,
						`SELECT app.remove_tyre($1, 'WORN', 9.0, p_backdate_reason => 'job card',
						        p_occurred_on => (SELECT app.tenant_today(t.timezone) FROM app.tenant t) - 3)`,
						fit); err != nil {
						return err
					}
					close(bReady)
					<-release
					return nil
				})
			}()
			select {
			case <-bReady:
			case err := <-bDone:
				t.Fatalf("session B did not fit and remove: %v", err)
			}

			pid, aDone := make(chan uint32, 1), make(chan error, 1)
			go func() {
				aDone <- s.InActorTx(ctx, key, func(tx pgx.Tx, _ auth.Actor) error {
					var p uint32
					if err := tx.QueryRow(ctx, `SELECT pg_backend_pid()`).Scan(&p); err != nil {
						return err
					}
					pid <- p
					return aMove(tx)
				})
			}()
			select {
			case p := <-pid:
				waitUntilBlocked(t, ctx, admin, p)
			case err := <-aDone:
				t.Fatalf("session A finished before B committed: %v", err)
			}
			free()
			require.NoError(t, <-bDone)
			aErr := <-aDone

			var overlaps int
			require.NoError(t, admin.QueryRow(ctx,
				`SELECT count(*) FROM app.fitment a
				   JOIN app.fitment b ON b.vehicle_id = a.vehicle_id AND b.position_id = a.position_id
				                     AND a.id < b.id
				  WHERE a.vehicle_id = $1
				    AND tstzrange(a.fitted_at, a.removed_at) && tstzrange(b.fitted_at, b.removed_at)`,
				other).Scan(&overlaps))
			require.Zero(t, overlaps, "two fitments of one position overlap; A's %s went in: %v", kind, aErr)
			var pgErr *pgconn.PgError
			require.ErrorAs(t, aErr, &pgErr)
			require.Equal(t, "TY012", pgErr.Code, pgErr.Message)
			require.Contains(t, pgErr.Message, "position 1L on UNIT-OTHER-")
			require.Contains(t, pgErr.Message, "was vacated at")
		})
	}
}
