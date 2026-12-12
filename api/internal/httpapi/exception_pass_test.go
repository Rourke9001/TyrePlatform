package httpapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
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

// The after-event exception pass (TYRE-243 D3): submit, remove, rotate and
// void each run it once their own transaction commits, and a pass that
// fails or times out leaves the answer the handler owes.

// submitOnUnitA submits one reading of TyreA at VehicleA's position 1, at
// 3.0, 3.5 and 4.0 mm, as the user given.
func submitOnUnitA(t *testing.T, ctx context.Context, admin *pgx.Conn, h http.Handler, f depotFixture, user uuid.UUID, damage bool) *httptest.ResponseRecorder {
	t.Helper()
	return post(t, h, "/api/inspections", f.Tenant.String(), user.String(), submitBodyOnUnitA(t, ctx, admin, f, damage))
}

// submitBodyOnUnitA is submitOnUnitA's body, for a test that sends it another
// way.
func submitBodyOnUnitA(t *testing.T, ctx context.Context, admin *pgx.Conn, f depotFixture, damage bool) string {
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
	return string(raw)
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

	wait := goJoined(t, func() { httpapi.EvaluateAfter(ctx, s, f.Tenant) })
	require.Eventually(t, func() bool { return blocksAnother(ctx, closing) }, 5*time.Second, 20*time.Millisecond, "the pass never waited on the manager's close")
	require.NoError(t, closing.Commit(ctx))
	wait()

	r := recordOf(t, ctx, admin, f.Tenant, f.TyreA, "FR-EXC-020")
	require.Equal(t, record.ID, r.ID)
	require.Equal(t, "BY_HAND", *r.ClosedBecause)
	require.Empty(t, errorLines(t, buf), buf.String())
}

// sheetWriter is a connection or a transaction.
type sheetWriter interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// blocksAnother reports whether another session waits on the session q runs
// in, so a wait on any other transaction in the cluster does not count.
// pg_blocking_pids is PostgreSQL's own way to name the sessions blocking one
// (https://www.postgresql.org/docs/16/functions-info.html). It reads
// pg_locks, which is live: pg_stat_activity is one snapshot per transaction,
// so a poll in the holding transaction would never see a later waiter.
func blocksAnother(ctx context.Context, q sheetWriter) bool {
	var blocks bool
	if err := q.QueryRow(ctx,
		`SELECT EXISTS (SELECT 1 FROM pg_locks l WHERE NOT l.granted AND pg_backend_pid() = ANY (pg_blocking_pids(l.pid)))`).Scan(&blocks); err != nil {
		return false
	}
	return blocks
}

// goJoined starts run on a goroutine the test joins: the returned wait is
// where the test reads its result, and a cleanup waits too, so a test that
// stops early (FailNow runs its deferred calls first) does not leave run
// going past the store's cleanups.
func goJoined(t testing.TB, run func()) (wait func()) {
	t.Helper()
	var wg sync.WaitGroup
	wg.Go(run)
	t.Cleanup(wg.Wait)
	return wg.Wait
}

// plantSheet writes one inspection of VehicleA submitted ago before now,
// reading TyreA at position 1 at mm, on w. The readings go in w's
// transaction, since reading_sealed (TY020) refuses them after its commit.
func plantSheet(t *testing.T, ctx context.Context, w sheetWriter, f depotFixture, driver uuid.UUID, ago time.Duration, mm float64) uuid.UUID {
	t.Helper()
	var insp, reading uuid.UUID
	require.NoError(t, w.QueryRow(ctx,
		`INSERT INTO app.inspection (tenant_id, vehicle_id, user_id, client_uuid, started_at, submitted_at, odometer)
		 VALUES ($1, $2, $3, $4, now() - $5::interval, now() - $5::interval, 60000) RETURNING id`,
		f.Tenant, f.VehicleA, driver, uuid.New(), fmt.Sprintf("%d seconds", int(ago.Seconds()))).Scan(&insp))
	require.NoError(t, w.QueryRow(ctx,
		`INSERT INTO app.reading (tenant_id, inspection_id, vehicle_id, position_id, tyre_id, pressure_kpa)
		 SELECT $1, $2, $3, p.id, $4, 800 FROM app.position p JOIN app.vehicle v ON v.configuration_id = p.configuration_id
		  WHERE v.id = $3 AND p.code = '1' RETURNING id`,
		f.Tenant, insp, f.VehicleA, f.TyreA).Scan(&reading))
	_, err := w.Exec(ctx,
		`INSERT INTO app.reading_measurement (tenant_id, reading_id, ordinal, position, tread_mm, orientation_known)
		 VALUES ($1, $2, 1, 'OUTER'::app.tread_position, $3, true),
		        ($1, $2, 2, 'CENTRE'::app.tread_position, $3, true),
		        ($1, $2, 3, 'INNER'::app.tread_position, $3, true)`,
		f.Tenant, reading, mm)
	require.NoError(t, err)
	return insp
}

// passBesideARacingWrite runs the after-event pass while a second
// transaction holds the record's row and does race, and commits that
// transaction only once the pass waits on it. So race's writes commit after
// the pass's statement took its snapshot and before the guard judges the
// pass's write to the record (review 2 CR2-1).
func passBesideARacingWrite(t *testing.T, ctx context.Context, s *store.Store, admin *pgx.Conn, f depotFixture, record uuid.UUID, race func(tx pgx.Tx)) {
	t.Helper()
	tx, err := admin.Begin(ctx)
	require.NoError(t, err)
	defer tx.Rollback(ctx) //nolint:errcheck // committed below
	_, err = tx.Exec(ctx, `SELECT 1 FROM app.exception WHERE id = $1 FOR UPDATE`, record)
	require.NoError(t, err)
	race(tx)

	wait := goJoined(t, func() { httpapi.EvaluateAfter(ctx, s, f.Tenant) })
	require.Eventually(t, func() bool { return blocksAnother(ctx, tx) }, 5*time.Second, 20*time.Millisecond, "the pass never waited on the racing transaction")
	require.NoError(t, tx.Commit(ctx))
	wait()
}

// CR2-1: a clean sheet committed while the pass runs does not make the
// guard refuse the pass's close, which cites the latest sheet its own
// statement saw.
func TestPassClosesBesideASheetCommittedWhileItRan(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantDepotFixture(t, ctx, admin, "pass-close-race")
	driver := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	record := recordOf(t, ctx, admin, f.Tenant, f.TyreA, "FR-EXC-020")
	setup, err := admin.Begin(ctx)
	require.NoError(t, err)
	clean := plantSheet(t, ctx, setup, f, driver, 2*time.Hour, 9.0)
	require.NoError(t, setup.Commit(ctx))
	buf := captureLog(t)

	var racing uuid.UUID
	passBesideARacingWrite(t, ctx, s, admin, f, record.ID, func(tx pgx.Tx) {
		racing = plantSheet(t, ctx, tx, f, driver, time.Hour, 9.0)
	})

	require.Empty(t, errorLines(t, buf), buf.String())
	r := recordOf(t, ctx, admin, f.Tenant, f.TyreA, "FR-EXC-020")
	require.Equal(t, record.ID, r.ID)
	require.Equal(t, "CLOSED", r.State)
	require.Equal(t, "CLEARED", *r.ClosedBecause)
	require.Equal(t, &clean, r.ResolvingInspection, "the close cites the latest sheet the pass's statement saw")

	// The racing submit's own pass then finds nothing to do on a clean sheet.
	evaluateFor(t, ctx, admin, f.Tenant)
	r = recordOf(t, ctx, admin, f.Tenant, f.TyreA, "FR-EXC-020")
	require.Equal(t, record.ID, r.ID)
	require.NotEqual(t, racing, r.Inspection)
}

// CR2-1: a breaching sheet committed while the pass runs does not make the
// guard refuse the pass's repoint to the latest sheet its statement saw;
// the racing submit's own pass then moves the record on.
func TestPassRefreshesBesideASheetCommittedWhileItRan(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantDepotFixture(t, ctx, admin, "pass-refresh-race")
	driver := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	record := recordOf(t, ctx, admin, f.Tenant, f.TyreA, "FR-EXC-020")
	setup, err := admin.Begin(ctx)
	require.NoError(t, err)
	worse := plantSheet(t, ctx, setup, f, driver, 2*time.Hour, 1.0)
	require.NoError(t, setup.Commit(ctx))
	buf := captureLog(t)

	var racing uuid.UUID
	passBesideARacingWrite(t, ctx, s, admin, f, record.ID, func(tx pgx.Tx) {
		racing = plantSheet(t, ctx, tx, f, driver, time.Hour, 2.0)
	})

	require.Empty(t, errorLines(t, buf), buf.String())
	r := recordOf(t, ctx, admin, f.Tenant, f.TyreA, "FR-EXC-020")
	require.Equal(t, record.ID, r.ID)
	require.Equal(t, "RAISED", r.State)
	require.Equal(t, worse, r.Inspection, "the repoint goes to the latest sheet the pass's statement saw")

	evaluateFor(t, ctx, admin, f.Tenant)
	r = recordOf(t, ctx, admin, f.Tenant, f.TyreA, "FR-EXC-020")
	require.Equal(t, record.ID, r.ID)
	require.Equal(t, racing, r.Inspection, "the next pass moves the record to the racing sheet")
}

// CR2-1: a void of the sheet the pass's close cites, committed while the
// pass runs, ends as if the void came after the pass: the close stands,
// and the void's own pass raises the condition again from the sheet that
// is now the latest standing one.
func TestPassClosesBesideAVoidCommittedWhileItRan(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantDepotFixture(t, ctx, admin, "pass-void-race")
	driver := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	record := recordOf(t, ctx, admin, f.Tenant, f.TyreA, "FR-EXC-020")
	setup, err := admin.Begin(ctx)
	require.NoError(t, err)
	clean := plantSheet(t, ctx, setup, f, driver, time.Hour, 9.0)
	require.NoError(t, setup.Commit(ctx))
	buf := captureLog(t)

	passBesideARacingWrite(t, ctx, s, admin, f, record.ID, func(tx pgx.Tx) {
		_, err := tx.Exec(ctx,
			`UPDATE app.inspection SET state = 'VOIDED', void_reason = 'the wrong unit' WHERE id = $1`, clean)
		require.NoError(t, err)
	})

	require.Empty(t, errorLines(t, buf), buf.String())
	var because string
	var resolving uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT closed_because::text, resolving_inspection_id FROM app.exception WHERE id = $1`, record.ID).
		Scan(&because, &resolving))
	require.Equal(t, "CLEARED", because)
	require.Equal(t, clean, resolving)

	// The pass's own Raise, a later statement, may already see the void.
	evaluateFor(t, ctx, admin, f.Tenant)
	again := recordOf(t, ctx, admin, f.Tenant, f.TyreA, "FR-EXC-020")
	require.NotEqual(t, record.ID, again.ID)
	require.Equal(t, "RAISED", again.State)
	require.Equal(t, record.RaisedInspection, again.Inspection)
}

// TYRE-487 CR-1: the race helpers' wait probe counts a session that waits on the
// holding transaction, not any ungranted lock in the cluster.
func TestBlocksAnotherCountsOnlyWaitsOnThisTransaction(t *testing.T) {
	ctx := context.Background()
	_, admin := testStore(t, ctx)
	tenant, _ := plantTenant(t, ctx, admin, "blocks-another")
	connect := func() *pgx.Conn {
		t.Helper()
		conn, err := pgx.Connect(ctx, os.Getenv("TEST_ADMIN_DATABASE_URL"))
		require.NoError(t, err)
		t.Cleanup(func() { _ = conn.Close(context.Background()) })
		return conn
	}
	lockRow := `SELECT 1 FROM app.tenant WHERE id = $1 FOR UPDATE`

	a, err := admin.Begin(ctx)
	require.NoError(t, err)
	defer a.Rollback(ctx) //nolint:errcheck // rolled back to release B
	_, err = a.Exec(ctx, lockRow, tenant)
	require.NoError(t, err)
	c, err := connect().Begin(ctx)
	require.NoError(t, err)
	defer c.Rollback(ctx) //nolint:errcheck // holds nothing
	require.False(t, blocksAnother(ctx, a), "nothing waits yet")

	bConn := connect()
	// Joined after bConn's close is registered, so B ends before it closes
	// on a run that stops early (TYRE-487 R4).
	released := goJoined(t, func() {
		b, err := bConn.Begin(ctx)
		if err != nil {
			return
		}
		defer b.Rollback(ctx) //nolint:errcheck // read only
		_, _ = b.Exec(ctx, lockRow, tenant)
	})
	require.Eventually(t, func() bool { return blocksAnother(ctx, a) }, 5*time.Second, 20*time.Millisecond,
		"B never waited on A")

	require.False(t, blocksAnother(ctx, c), "C holds nothing, so no session waits on it")
	require.NoError(t, a.Rollback(ctx))
	released()
}

// cleanupRecorder records the cleanups goJoined registers, so a test can
// run them itself.
type cleanupRecorder struct {
	testing.TB
	cleanups []func()
}

func (c *cleanupRecorder) Cleanup(f func()) { c.cleanups = append(c.cleanups, f) }

// TYRE-487 CR-2: the pass's goroutine is joined before the test's cleanups finish.
func TestGoJoinedWaitsBeforeCleanups(t *testing.T) {
	rec := &cleanupRecorder{TB: t}
	release := make(chan struct{})
	finished := make(chan struct{})
	wait := goJoined(rec, func() {
		<-release
		close(finished)
	})
	require.Len(t, rec.cleanups, 1, "goJoined registers one cleanup")

	returned := make(chan struct{})
	go func() {
		rec.cleanups[0]()
		close(returned)
	}()
	select {
	case <-returned:
		t.Fatal("the cleanup returned while the run was still going")
	case <-time.After(100 * time.Millisecond):
	}
	close(release)
	select {
	case <-returned:
	case <-time.After(5 * time.Second):
		t.Fatal("the cleanup never returned once the run finished")
	}
	<-finished
	wait() // a wait after the join returns at once
}
