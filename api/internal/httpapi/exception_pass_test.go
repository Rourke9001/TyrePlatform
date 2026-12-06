package httpapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/httpapi"
)

// The after-event exception pass (TYRE-243 D3): submit, remove, rotate and
// void each run it once their own transaction commits, and a pass that
// fails or times out leaves the answer the handler owes.

// submitOnUnitA submits one reading of TyreA at VehicleA's position 1, at
// 3.0, 3.5 and 4.0 mm, as the user given.
func submitOnUnitA(t *testing.T, ctx context.Context, admin *pgx.Conn, h http.Handler, f depotFixture, user uuid.UUID, damage bool) *httptest.ResponseRecorder {
	t.Helper()
	var pos uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT p.id FROM app.position p JOIN app.vehicle v ON v.configuration_id = p.configuration_id
		  WHERE v.id = $1 AND p.code = '1'`, f.VehicleA).Scan(&pos))
	now := time.Now().UTC()
	raw, err := json.Marshal(map[string]any{
		"client_uuid":      uuid.NewString(),
		"vehicle_id":       f.VehicleA.String(),
		"started_at":       now.Add(-2 * time.Minute).Format(time.RFC3339),
		"submitted_at":     now.Format(time.RFC3339),
		"odometer_km":      60000,
		"duration_seconds": 120,
		"readings": []map[string]any{{
			"vehicle_id":   f.VehicleA.String(),
			"position_id":  pos.String(),
			"tyre_id":      f.TyreA.String(),
			"pressure_kpa": 800,
			"treads":       []float64{3.0, 3.5, 4.0},
			"damage_flag":  damage,
		}},
	})
	require.NoError(t, err)
	return post(t, h, "/api/inspections", f.Tenant.String(), user.String(), string(raw))
}

// recordOf reads one record of a rule on a tyre as the admin, the newest.
type passRecord struct {
	ID, RaisedInspection, Inspection    uuid.UUID
	State                               string
	ClosedBecause                       *string
	ResolvingEvent, ResolvingInspection *uuid.UUID
	ClosedBy                            *uuid.UUID
}

func recordOf(t *testing.T, ctx context.Context, admin *pgx.Conn, tenant, tyre uuid.UUID, rule string) passRecord {
	t.Helper()
	var r passRecord
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT e.id, e.raised_inspection_id, e.inspection_id, e.state::text, e.closed_because::text,
		        e.resolving_event_id, e.resolving_inspection_id, e.closed_by
		   FROM app.exception e JOIN app.exception_rule er ON er.id = e.rule_id
		  WHERE e.tenant_id = $1 AND e.tyre_id = $2 AND er.code = $3
		  ORDER BY e.raised_at DESC LIMIT 1`, tenant, tyre, rule).
		Scan(&r.ID, &r.RaisedInspection, &r.Inspection, &r.State, &r.ClosedBecause,
			&r.ResolvingEvent, &r.ResolvingInspection, &r.ClosedBy))
	return r
}

// captureLog sends slog's default logger into a JSON buffer for the test.
func captureLog(t *testing.T) *bytes.Buffer {
	t.Helper()
	var buf bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(&buf, nil)))
	t.Cleanup(func() { slog.SetDefault(prev) })
	return &buf
}

func errorLines(t *testing.T, buf *bytes.Buffer) []map[string]any {
	t.Helper()
	var out []map[string]any
	for _, l := range strings.Split(strings.TrimSpace(buf.String()), "\n") {
		if l == "" {
			continue
		}
		var m map[string]any
		require.NoError(t, json.Unmarshal([]byte(l), &m), l)
		if m["level"] == "ERROR" {
			out = append(out, m)
		}
	}
	return out
}

func inspectionExists(t *testing.T, ctx context.Context, admin *pgx.Conn, id string) bool {
	t.Helper()
	var n int
	require.NoError(t, admin.QueryRow(ctx, `SELECT count(*) FROM app.inspection WHERE id = $1::uuid`, id).Scan(&n))
	return n == 1
}

func TestSubmitRaisesItsRecordsInTheSameRequest(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantDepotFixture(t, ctx, admin, "pass-submit")
	_, err := admin.Exec(ctx,
		`INSERT INTO app.exception_rule (tenant_id, code, name, enabled, severity, cleared_by)
		 VALUES ($1, 'FR-EXC-028', 'Damage reported', true, 'WARNING'::app.severity, 'NEVER')`, f.Tenant)
	require.NoError(t, err)
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := submitOnUnitA(t, ctx, admin, h, f, controller, true)
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	var body struct {
		InspectionID uuid.UUID `json:"inspectionId"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))

	damage := recordOf(t, ctx, admin, f.Tenant, f.TyreA, "FR-EXC-028")
	require.Equal(t, body.InspectionID, damage.RaisedInspection)
	require.Equal(t, "RAISED", damage.State)
	require.Equal(t, body.InspectionID, recordOf(t, ctx, admin, f.Tenant, f.TyreA, "FR-EXC-020").Inspection,
		"the persisting record was refreshed from the submit")
}

func TestRemoveRunsThePass(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantDepotFixture(t, ctx, admin, "pass-remove")
	plantRemovalReasons(t, ctx, admin, f.Tenant, "worn")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	var fitment uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT id FROM app.fitment WHERE tyre_id = $1 AND removed_at IS NULL`, f.TyreA).Scan(&fitment))

	rec := post(t, h, "/api/fitments/"+fitment.String()+"/remove", f.Tenant.String(), controller.String(),
		`{"reason": "worn", "treadMm": "3.0", "odometer": 60000}`)
	require.Equal(t, http.StatusNoContent, rec.Code, rec.Body.String())

	var event uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT id FROM app.tyre_event WHERE tyre_id = $1 AND type = 'REMOVED'`, f.TyreA).Scan(&event))
	r := recordOf(t, ctx, admin, f.Tenant, f.TyreA, "FR-EXC-020")
	require.Equal(t, "CLOSED", r.State)
	require.Equal(t, "TYRE_LEFT", *r.ClosedBecause)
	require.Equal(t, &event, r.ResolvingEvent)
	require.Nil(t, r.ClosedBy, "the pass binds no actor, so its close reads as the system's")
}

func TestRotateRunsThePass(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantDepotFixture(t, ctx, admin, "pass-rotate")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	// A rotation is two or more moves (000067, TY014), so a second tyre on a
	// second position swaps with TyreA.
	var p1, p2, tyreC uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT p.id FROM app.position p JOIN app.vehicle v ON v.configuration_id = p.configuration_id
		  WHERE v.id = $1 AND p.code = '1'`, f.VehicleA).Scan(&p1))
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.position (tenant_id, configuration_id, code, sequence, axle_number, axle_class, side, slot, is_spare)
		 SELECT $1, v.configuration_id, '2', 2, 1, 'STEER'::app.axle_class, 'RIGHT'::app.side, 'SINGLE'::app.fitment_slot, false
		   FROM app.vehicle v WHERE v.id = $2 RETURNING id`, f.Tenant, f.VehicleA).Scan(&p2))
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.tyre (tenant_id, display_code, new_tread_mm, state)
		 VALUES ($1, 'PASS-ROTATE-C', 14.0, 'FITTED') RETURNING id`, f.Tenant).Scan(&tyreC))
	_, err := admin.Exec(ctx,
		`INSERT INTO app.fitment (tenant_id, tyre_id, vehicle_id, position_id, fitted_at, fitted_odometer)
		 VALUES ($1, $2, $3, $4, now() - interval '90 days', 0)`, f.Tenant, tyreC, f.VehicleA, p2)
	require.NoError(t, err)

	rec := post(t, h, "/api/vehicles/"+f.VehicleA.String()+"/rotations", f.Tenant.String(), controller.String(),
		fmt.Sprintf(`{"moves": [{"tyreId": %q, "toPositionId": %q, "treadMm": "3.0"},
		                        {"tyreId": %q, "toPositionId": %q, "treadMm": "12.0"}], "odometer": 60000}`,
			f.TyreA, p2, tyreC, p1))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())

	var event uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT id FROM app.tyre_event WHERE tyre_id = $1 AND type = 'ROTATED'`, f.TyreA).Scan(&event))
	r := recordOf(t, ctx, admin, f.Tenant, f.TyreA, "FR-EXC-020")
	require.Equal(t, "CLOSED", r.State)
	require.Equal(t, "TYRE_LEFT", *r.ClosedBecause)
	require.Equal(t, &event, r.ResolvingEvent)
}

func TestVoidRunsThePass(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantDepotFixture(t, ctx, admin, "pass-void")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	var insp uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT id FROM app.inspection WHERE vehicle_id = $1`, f.VehicleA).Scan(&insp))

	rec := post(t, h, "/api/inspections/"+insp.String()+"/void", f.Tenant.String(), controller.String(),
		`{"reason": "the wrong unit"}`)
	require.Equal(t, http.StatusNoContent, rec.Code, rec.Body.String())

	r := recordOf(t, ctx, admin, f.Tenant, f.TyreA, "FR-EXC-020")
	require.Equal(t, "CLOSED", r.State)
	require.Equal(t, "INSPECTION_VOIDED", *r.ClosedBecause)
}

func TestAFailedPassLeavesTheSubmitStored(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantDepotFixture(t, ctx, admin, "pass-fails")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	t.Cleanup(httpapi.SetEvaluateSQL("SELECT 1/0"))
	buf := captureLog(t)

	rec := submitOnUnitA(t, ctx, admin, h, f, controller, false)
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	var body struct {
		InspectionID string `json:"inspectionId"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	require.True(t, inspectionExists(t, ctx, admin, body.InspectionID))

	errs := errorLines(t, buf)
	require.Len(t, errs, 1, buf.String())
	require.Equal(t, f.Tenant.String(), errs[0]["tenant_id"])
	require.Equal(t, "22012", errs[0]["sqlstate"])
	require.NotContains(t, buf.String(), "division", "the log names a failure by its code, never its text")
}

func TestATimedOutPassLeavesTheSubmitStored(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantDepotFixture(t, ctx, admin, "pass-times-out")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	buf := captureLog(t)
	// The pass waits on its own per-tenant lock, held here, past its bound.
	held, err := admin.Begin(ctx)
	require.NoError(t, err)
	defer held.Rollback(ctx) //nolint:errcheck // released below; a failed assertion must not hold it
	_, err = held.Exec(ctx, `SELECT pg_advisory_xact_lock(243, hashtext($1::text))`, f.Tenant.String())
	require.NoError(t, err)

	start := time.Now()
	rec := submitOnUnitA(t, ctx, admin, h, f, controller, false)
	took := time.Since(start)
	require.NoError(t, held.Rollback(ctx))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	require.GreaterOrEqual(t, took, httpapi.EvaluateDeadline)
	require.Less(t, took, httpapi.EvaluateDeadline+3*time.Second)
	var body struct {
		InspectionID string `json:"inspectionId"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	require.True(t, inspectionExists(t, ctx, admin, body.InspectionID))

	errs := errorLines(t, buf)
	require.Len(t, errs, 1, buf.String())
	require.Equal(t, f.Tenant.String(), errs[0]["tenant_id"])
	_, coded := errs[0]["sqlstate"]
	_, typed := errs[0]["error_type"]
	require.True(t, coded || typed, "the timeout is named by its SQLSTATE or its Go type: %v", errs[0])
}

// Review Focus 1: a manager closes the record while a pass waits to close
// it. The pass re-checks the open state after the wait and skips it.
func TestPassSkipsARecordClosedWhileItWaited(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantDepotFixture(t, ctx, admin, "pass-race")
	plantRemovalReasons(t, ctx, admin, f.Tenant, "worn")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	record := recordOf(t, ctx, admin, f.Tenant, f.TyreA, "FR-EXC-020")
	buf := captureLog(t)

	bind := func(tx pgx.Tx) {
		_, err := tx.Exec(ctx, `SELECT set_config('app.tenant_id', $1, true), set_config('app.actor_id', $2, true)`,
			f.Tenant.String(), controller.String())
		require.NoError(t, err)
	}
	removal, err := admin.Begin(ctx)
	require.NoError(t, err)
	bind(removal)
	_, err = removal.Exec(ctx,
		`SELECT app.remove_tyre((SELECT id FROM app.fitment WHERE tyre_id = $1 AND removed_at IS NULL), 'worn', 3.0, 60000)`,
		f.TyreA)
	require.NoError(t, err)
	require.NoError(t, removal.Commit(ctx))

	closing, err := admin.Begin(ctx)
	require.NoError(t, err)
	defer closing.Rollback(ctx) //nolint:errcheck // committed below
	bind(closing)
	_, err = closing.Exec(ctx, `SELECT app.close_exception($1, 'closed by hand first')`, record.ID)
	require.NoError(t, err)

	done := make(chan struct{})
	go func() {
		httpapi.EvaluateAfter(ctx, s, f.Tenant)
		close(done)
	}()
	require.Eventually(t, func() bool {
		var waiting int
		if err := closing.QueryRow(ctx,
			`SELECT count(*) FROM pg_locks WHERE locktype = 'transactionid' AND NOT granted`).Scan(&waiting); err != nil {
			return false
		}
		return waiting > 0
	}, 5*time.Second, 20*time.Millisecond, "the pass never waited on the manager's close")
	require.NoError(t, closing.Commit(ctx))
	<-done

	r := recordOf(t, ctx, admin, f.Tenant, f.TyreA, "FR-EXC-020")
	require.Equal(t, record.ID, r.ID)
	require.Equal(t, "BY_HAND", *r.ClosedBecause)
	require.Empty(t, errorLines(t, buf), buf.String())
}
