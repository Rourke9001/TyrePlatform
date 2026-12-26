package job

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/store"
	"tyreplatform/api/internal/testdb"
)

func jobFixtures(t *testing.T, ctx context.Context) (*store.Store, *pgx.Conn) {
	t.Helper()
	jobURL := testdb.Job(t)
	adminURL := testdb.Admin(t)
	admin, err := pgx.Connect(ctx, adminURL)
	require.NoError(t, err)
	t.Cleanup(func() { _ = admin.Close(context.Background()) })
	s, err := openStore(ctx, jobURL)
	require.NoError(t, err)
	t.Cleanup(s.Close)
	return s, admin
}

func plantTenant(t *testing.T, ctx context.Context, admin *pgx.Conn, tz string) uuid.UUID {
	t.Helper()
	suffix := uuid.NewString()[:8]
	var id uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.tenant (name, subdomain, state, timezone) VALUES ($1, $2, 'ACTIVE', $3) RETURNING id`,
		"job-test-"+suffix, "job-test-"+suffix, tz).Scan(&id))
	t.Cleanup(func() {
		_, err := admin.Exec(context.Background(), `DELETE FROM app.tenant WHERE id = $1`, id)
		require.NoError(t, err)
	})
	return id
}

func plantTenantOwedOneTask(t *testing.T, ctx context.Context, admin *pgx.Conn, tz string) uuid.UUID {
	t.Helper()
	tenant := plantTenant(t, ctx, admin, tz)
	var configID, vehicleID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.axle_configuration (tenant_id, code, name, axle_count)
		 VALUES ($1, 'JOBTEST', 'job test rig', 2) RETURNING id`, tenant).Scan(&configID))
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.vehicle (tenant_id, fleet_number, configuration_id, unit_kind)
		 VALUES ($1, 'JOB-1', $2, 'HORSE'::app.unit_kind) RETURNING id`, tenant, configID).Scan(&vehicleID))
	_, err := admin.Exec(ctx,
		`INSERT INTO app.inspection_schedule (tenant_id, vehicle_id, interval_days, active) VALUES ($1, $2, 7, true)`,
		tenant, vehicleID)
	require.NoError(t, err)
	return tenant
}

func logInto(buf *bytes.Buffer) *slog.Logger { return slog.New(slog.NewJSONHandler(buf, nil)) }

func runDaily(t *testing.T, ctx context.Context, s *store.Store, steps []Step, tenants ...uuid.UUID) ([]map[string]any, error) {
	t.Helper()
	var buf bytes.Buffer
	listed := func(context.Context) ([]uuid.UUID, error) { return tenants, nil }
	err := Daily{Store: s, Tenants: listed, Steps: steps, Log: logInto(&buf)}.Run(ctx)
	return lines(t, &buf), err
}

func lines(t *testing.T, buf *bytes.Buffer) []map[string]any {
	t.Helper()
	var out []map[string]any
	for _, l := range strings.Split(strings.TrimSpace(buf.String()), "\n") {
		if l == "" {
			continue
		}
		var m map[string]any
		require.NoError(t, json.Unmarshal([]byte(l), &m), "not a JSON line: %s", l)
		out = append(out, m)
	}
	return out
}

func withEvent(ls []map[string]any, event string) []map[string]any {
	var out []map[string]any
	for _, l := range ls {
		if l["event"] == event {
			out = append(out, l)
		}
	}
	return out
}

func taskCount(t *testing.T, ctx context.Context, admin *pgx.Conn, tenant uuid.UUID) int {
	t.Helper()
	var n int
	require.NoError(t, admin.QueryRow(ctx, `SELECT count(*) FROM app.inspection_task WHERE tenant_id = $1`, tenant).Scan(&n))
	return n
}

func TestTheJobsTenantsAreTheActiveOnes(t *testing.T) {
	ctx := context.Background()
	s, admin := jobFixtures(t, ctx)
	active := plantTenant(t, ctx, admin, "Africa/Johannesburg")
	suspended := plantTenant(t, ctx, admin, "Africa/Johannesburg")
	_, err := admin.Exec(ctx, `UPDATE app.tenant SET state = 'SUSPENDED' WHERE id = $1`, suspended)
	require.NoError(t, err)

	ids, err := s.ActiveTenantIDs(ctx)
	require.NoError(t, err)
	require.Contains(t, ids, active)
	require.NotContains(t, ids, suspended)
}

func TestTheAPIRoleMayNotListTheActiveTenants(t *testing.T) {
	ctx := context.Background()
	api, err := store.New(ctx, testdb.App(t))
	require.NoError(t, err)
	t.Cleanup(api.Close)
	_, err = api.ActiveTenantIDs(ctx)
	var pgErr *pgconn.PgError
	require.ErrorAs(t, err, &pgErr)
	require.Equal(t, "42501", pgErr.Code)
}

// At any hour one of these zones is on a different date from UTC, so a test of
// the tenant's day needs both.
const (
	zoneUTCPlus14  = "Pacific/Kiritimati"
	zoneUTCMinus11 = "Pacific/Pago_Pago"
)

func TestDailyIssuesEachTenantsTaskFromItsOwnDay(t *testing.T) {
	ctx := context.Background()
	s, admin := jobFixtures(t, ctx)
	west := plantTenantOwedOneTask(t, ctx, admin, zoneUTCMinus11)
	east := plantTenantOwedOneTask(t, ctx, admin, zoneUTCPlus14)
	got, err := runDaily(t, ctx, s, DailySteps, west, east)
	require.NoError(t, err)

	for _, id := range []uuid.UUID{west, east} {
		require.Equal(t, 1, taskCount(t, ctx, admin, id))
		var fromTenantDay bool
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT (k.due_at AT TIME ZONE 'UTC')::date - 7 = app.tenant_today(t.timezone, k.created_at)
			   FROM app.inspection_task k JOIN app.tenant t ON t.id = k.tenant_id
			  WHERE k.tenant_id = $1`, id).Scan(&fromTenantDay))
		require.True(t, fromTenantDay, "tenant %s's task is not due seven days from its own today (rule 6)", id)
	}
	for _, l := range got {
		require.Equal(t, "daily", l["job"])
	}
	require.Len(t, withEvent(got, EventStarted), 1)
	done := withEvent(got, EventTenantDone)
	require.Len(t, done, 4)
	var steps []any
	for _, l := range done {
		steps = append(steps, fmt.Sprint(l["tenant_id"], " ", l["step"], " ", l["created"]))
	}
	require.ElementsMatch(t, []any{
		west.String() + " generate_inspection_tasks 1", west.String() + " evaluate_exceptions 0",
		east.String() + " generate_inspection_tasks 1", east.String() + " evaluate_exceptions 0",
	}, steps)
	ok := withEvent(got, EventSucceeded)
	require.Len(t, ok, 1)
	require.EqualValues(t, 2, ok[0]["tenants"])
	require.EqualValues(t, 2, ok[0]["created"])

	t.Run("a second run on the same day issues nothing", func(t *testing.T) {
		got, err := runDaily(t, ctx, s, DailySteps, west, east)
		require.NoError(t, err)
		require.Equal(t, 1, taskCount(t, ctx, admin, west))
		require.Equal(t, 1, taskCount(t, ctx, admin, east))
		require.EqualValues(t, 0, withEvent(got, EventSucceeded)[0]["created"])
	})
}

func TestDailyCarriesOnPastAFailingTenant(t *testing.T) {
	ctx := context.Background()
	s, admin := jobFixtures(t, ctx)
	a := plantTenantOwedOneTask(t, ctx, admin, "Africa/Johannesburg")
	b := plantTenantOwedOneTask(t, ctx, admin, "Africa/Johannesburg")
	first, second := a, b
	if b.String() < a.String() {
		first, second = b, a
	}
	name := "Nomvula Failstep " + uuid.NewString()[:8]
	_, err := admin.Exec(ctx,
		`INSERT INTO app.app_user (tenant_id, email, display_name, role) VALUES ($1, $2, $3, 'DRIVER')`,
		first, "failstep-"+uuid.NewString()[:8]+"@example.invalid", name)
	require.NoError(t, err)
	probe := Step{Name: "probe", SQL: `SELECT count(*)::int FROM app.app_user WHERE display_name::int > 0`}
	premise := s.InTenantTx(ctx, first, func(tx pgx.Tx) error {
		var n int
		return tx.QueryRow(ctx, probe.SQL).Scan(&n)
	})
	var pgErr *pgconn.PgError
	require.ErrorAs(t, premise, &pgErr)
	require.Contains(t, pgErr.Message, name)

	got, err := runDaily(t, ctx, s, append(slices.Clone(DailySteps), probe), first, second)
	require.Error(t, err)

	require.Equal(t, 1, taskCount(t, ctx, admin, first), "the failing tenant's earlier step kept its task")
	require.Equal(t, 1, taskCount(t, ctx, admin, second))
	require.NotContains(t, fmt.Sprint(got), name)
	failed := withEvent(got, EventTenantFailed)
	require.Len(t, failed, 1)
	require.Equal(t, first.String(), failed[0]["tenant_id"])
	require.Equal(t, "probe", failed[0]["step"])
	require.Equal(t, "22P02", failed[0]["sqlstate"])
	require.NotContains(t, failed[0], "constraint")
	var firstDone []any
	for _, l := range withEvent(got, EventTenantDone) {
		if l["tenant_id"] == first.String() {
			firstDone = append(firstDone, l["step"])
		}
	}
	require.ElementsMatch(t, []any{"generate_inspection_tasks", "evaluate_exceptions"}, firstDone,
		"the failing tenant's done lines name the steps that held, and never the probe")
	require.Empty(t, withEvent(got, EventSucceeded))
	f := withEvent(got, EventFailed)
	require.Len(t, f, 1)
	require.EqualValues(t, 1, f[0]["failed_tenants"])
}

func TestTwoRunsAtOnceIssueOneTaskPerUnit(t *testing.T) {
	ctx := context.Background()
	s, admin := jobFixtures(t, ctx)
	tenant := plantTenantOwedOneTask(t, ctx, admin, "Africa/Johannesburg")

	locked, release := make(chan struct{}), make(chan struct{})
	var once sync.Once
	releaseA := func() { once.Do(func() { close(release) }) }
	t.Cleanup(releaseA)
	aErr := make(chan error, 1)
	go func() {
		aErr <- s.InTenantTx(ctx, tenant, func(tx pgx.Tx) error {
			if err := lockTenant(ctx, tx, tenant); err != nil {
				return err
			}
			var n int
			if err := tx.QueryRow(ctx, DailySteps[0].SQL).Scan(&n); err != nil {
				return err
			}
			if n != 1 {
				return fmt.Errorf("run A issued %d tasks", n)
			}
			close(locked)
			<-release
			return nil
		})
	}()
	select {
	case <-locked:
	case err := <-aErr:
		t.Fatalf("run A ended before taking the lock: %v", err)
	}

	var got []map[string]any
	var bErr error
	bDone := make(chan struct{})
	go func() {
		defer close(bDone)
		got, bErr = runDaily(t, ctx, s, DailySteps, tenant)
	}()
	require.Eventually(t, func() bool {
		select {
		case <-bDone:
			return true
		default:
		}
		var waiting int
		if err := admin.QueryRow(ctx,
			`SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND classid = $1::int8::oid AND NOT granted
			    AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
			int64(lockClass)).Scan(&waiting); err != nil {
			return false
		}
		return waiting > 0
	}, 10*time.Second, 50*time.Millisecond)
	releaseA()
	require.NoError(t, <-aErr)
	<-bDone
	require.NoError(t, bErr)

	require.Equal(t, 1, taskCount(t, ctx, admin, tenant))
	done := withEvent(got, EventTenantDone)
	require.Len(t, done, 2)
	for i, step := range []string{"generate_inspection_tasks", "evaluate_exceptions"} {
		require.Equal(t, step, done[i]["step"])
		require.EqualValues(t, 0, done[i]["created"])
	}
}

func TestDailyWithNoTenantsSucceeds(t *testing.T) {
	ctx := context.Background()
	s, _ := jobFixtures(t, ctx)
	got, err := runDaily(t, ctx, s, DailySteps)
	require.NoError(t, err)
	ok := withEvent(got, EventSucceeded)
	require.Len(t, ok, 1)
	require.EqualValues(t, 0, ok[0]["tenants"])
	require.EqualValues(t, 0, ok[0]["created"])
}

func TestDailySkipsATenantThatLeftActiveBeforeItsTurn(t *testing.T) {
	ctx := context.Background()
	s, admin := jobFixtures(t, ctx)
	active := plantTenantOwedOneTask(t, ctx, admin, "Africa/Johannesburg")
	var left []uuid.UUID
	for _, state := range []string{"SUSPENDED", "CLOSED", "PROVISIONING"} {
		id := plantTenantOwedOneTask(t, ctx, admin, "Africa/Johannesburg")
		_, err := admin.Exec(ctx, `UPDATE app.tenant SET state = $2::text::app.tenant_state WHERE id = $1`, id, state)
		require.NoError(t, err)
		left = append(left, id)
	}

	listed := append([]uuid.UUID{active}, left...)
	got, err := runDaily(t, ctx, s, DailySteps, listed...)
	require.NoError(t, err)

	require.Equal(t, 1, taskCount(t, ctx, admin, active))
	for _, id := range left {
		require.Zero(t, taskCount(t, ctx, admin, id), "tenant %s left ACTIVE before its turn and still got a task", id)
	}
	done := withEvent(got, EventTenantDone)
	require.Len(t, done, 2)
	for i, step := range []string{"generate_inspection_tasks", "evaluate_exceptions"} {
		require.Equal(t, active.String(), done[i]["tenant_id"])
		require.Equal(t, step, done[i]["step"])
	}
	skipped := withEvent(got, EventTenantSkipped)
	require.Len(t, skipped, len(left))
	var skippedIDs []any
	for _, l := range skipped {
		skippedIDs = append(skippedIDs, l["tenant_id"])
	}
	require.ElementsMatch(t, []any{left[0].String(), left[1].String(), left[2].String()}, skippedIDs)
	ok := withEvent(got, EventSucceeded)
	require.Len(t, ok, 1)
	require.EqualValues(t, len(listed), ok[0]["tenants"])
	require.EqualValues(t, 1, ok[0]["created"])
}

func TestDailySkipsATenantDeletedAfterListing(t *testing.T) {
	ctx := context.Background()
	s, _ := jobFixtures(t, ctx)
	gone := uuid.New()
	got, err := runDaily(t, ctx, s, DailySteps, gone)
	require.NoError(t, err)
	require.Empty(t, withEvent(got, EventTenantDone))
	require.Empty(t, withEvent(got, EventTenantFailed))
	skipped := withEvent(got, EventTenantSkipped)
	require.Len(t, skipped, 1)
	require.Equal(t, gone.String(), skipped[0]["tenant_id"])
	ok := withEvent(got, EventSucceeded)
	require.Len(t, ok, 1)
	require.EqualValues(t, 1, ok[0]["tenants"])
	require.EqualValues(t, 0, ok[0]["created"])
}

func TestDailyPastItsDeadlineFailsEveryTenantAndLogsNoSuccess(t *testing.T) {
	ctx := context.Background()
	s, admin := jobFixtures(t, ctx)
	a := plantTenantOwedOneTask(t, ctx, admin, "Africa/Johannesburg")
	b := plantTenantOwedOneTask(t, ctx, admin, "Africa/Johannesburg")
	past, cancel := context.WithDeadline(ctx, time.Now().Add(-time.Second))
	defer cancel()
	got, err := runDaily(t, past, s, DailySteps, a, b)
	require.Error(t, err)
	failed := withEvent(got, EventTenantFailed)
	require.Len(t, failed, 2)
	for _, l := range failed {
		require.NotEmpty(t, l["error_type"])
		require.NotContains(t, l, "sqlstate")
	}
	require.Empty(t, withEvent(got, EventSucceeded))
	f := withEvent(got, EventFailed)
	require.Len(t, f, 1)
	require.EqualValues(t, 2, f[0]["failed_tenants"])
	require.Zero(t, taskCount(t, ctx, admin, a))
	require.Zero(t, taskCount(t, ctx, admin, b))
}

func TestDailyNamesTheStageThatLostATenantsTransaction(t *testing.T) {
	ctx := context.Background()
	s, admin := jobFixtures(t, ctx)
	tenant := plantTenantOwedOneTask(t, ctx, admin, "Africa/Johannesburg")
	requireFailedAt := func(t *testing.T, ctx context.Context, steps []Step, stage string) {
		t.Helper()
		got, err := runDaily(t, ctx, s, steps, tenant)
		require.Error(t, err)
		failed := withEvent(got, EventTenantFailed)
		require.Len(t, failed, 1)
		require.Equal(t, stage, failed[0]["step"])
		require.Empty(t, withEvent(got, EventTenantDone))
	}

	t.Run("before the transaction opens", func(t *testing.T) {
		past, cancel := context.WithDeadline(ctx, time.Now().Add(-time.Second))
		defer cancel()
		requireFailedAt(t, past, DailySteps, "transaction")
	})
	t.Run("while it waits for the tenant's lock", func(t *testing.T) {
		require.NoError(t, s.InTenantTx(ctx, tenant, func(tx pgx.Tx) error {
			require.NoError(t, lockTenant(ctx, tx, tenant))
			short, cancel := context.WithTimeout(ctx, 500*time.Millisecond)
			defer cancel()
			requireFailedAt(t, short, DailySteps, "lock")
			return nil
		}))
	})
	t.Run("in a step that ends the connection", func(t *testing.T) {
		hangUp := Step{Name: "hang_up", SQL: `SELECT pg_terminate_backend(pg_backend_pid())::int`}
		requireFailedAt(t, ctx, append(slices.Clone(DailySteps), hangUp), "hang_up")
		require.Zero(t, taskCount(t, ctx, admin, tenant), "the earlier steps went with the transaction")
	})
}

func TestDailyLogsNoSuccessWhenListingFails(t *testing.T) {
	ctx := context.Background()
	s, _ := jobFixtures(t, ctx)
	refuse := func(context.Context) ([]uuid.UUID, error) { return nil, errors.New("listing refused") }
	var buf bytes.Buffer
	require.Error(t, Daily{Store: s, Tenants: refuse, Steps: DailySteps, Log: logInto(&buf)}.Run(ctx))
	require.NotContains(t, buf.String(), "listing refused")
	got := lines(t, &buf)
	f := withEvent(got, EventFailed)
	require.Len(t, f, 1)
	require.Equal(t, "list", f[0]["stage"])
	require.Equal(t, "*errors.errorString", f[0]["error_type"])
	require.Empty(t, withEvent(got, EventSucceeded))
}

func TestDailyKeepsAnEarlierStepWhenALaterOneFails(t *testing.T) {
	ctx := context.Background()
	s, admin := jobFixtures(t, ctx)
	tenant := plantTenantOwedOneTask(t, ctx, admin, "Africa/Johannesburg")
	got, err := runDaily(t, ctx, s,
		[]Step{DailySteps[0], {Name: "evaluate_exceptions", SQL: "SELECT 1/0"}}, tenant)
	require.Error(t, err)
	require.Equal(t, 1, taskCount(t, ctx, admin, tenant))
	failed := withEvent(got, EventTenantFailed)
	require.Len(t, failed, 1)
	require.Equal(t, "evaluate_exceptions", failed[0]["step"])
	require.Equal(t, "22012", failed[0]["sqlstate"])
	done := withEvent(got, EventTenantDone)
	require.Len(t, done, 1)
	require.Equal(t, "generate_inspection_tasks", done[0]["step"])
	require.Empty(t, withEvent(got, EventSucceeded))
}

func TestDailyRaisesAnExceptionOnceAcrossRuns(t *testing.T) {
	ctx := context.Background()
	s, admin := jobFixtures(t, ctx)
	tenant := plantTenant(t, ctx, admin, "Africa/Johannesburg")
	var configID, vehicleID, positionID, tyreID, userID, inspID, readingID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.axle_configuration (tenant_id, code, name, axle_count)
		 VALUES ($1, 'JOBEXC', 'job exception rig', 1) RETURNING id`, tenant).Scan(&configID))
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.position (tenant_id, configuration_id, code, sequence, axle_number, axle_class, side, slot, is_spare)
		 VALUES ($1, $2, '1', 1, 1, 'STEER'::app.axle_class, 'LEFT'::app.side, 'SINGLE'::app.fitment_slot, false)
		 RETURNING id`, tenant, configID).Scan(&positionID))
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.vehicle (tenant_id, fleet_number, configuration_id, unit_kind)
		 VALUES ($1, 'JOB-EXC', $2, 'HORSE'::app.unit_kind) RETURNING id`, tenant, configID).Scan(&vehicleID))
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.tyre (tenant_id, display_code, new_tread_mm, state)
		 VALUES ($1, 'JOB-EXC-TYRE', 14.0, 'FITTED') RETURNING id`, tenant).Scan(&tyreID))
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.app_user (tenant_id, email, display_name, role)
		 VALUES ($1, $2, 'Job Driver', 'DRIVER') RETURNING id`,
		tenant, "job-exc-"+uuid.NewString()[:8]+"@example.invalid").Scan(&userID))
	for _, sql := range []string{
		`INSERT INTO app.threshold_policy (tenant_id, retread_threshold_mm, warning_threshold_mm, max_retreads, effective_from)
		 VALUES ($1, 4.0, 6.0, 2, '-infinity')`,
		`INSERT INTO app.exception_rule (tenant_id, code, name, enabled, severity, cleared_by)
		 VALUES ($1, 'FR-EXC-020', 'Tread below removal threshold', true, 'CRITICAL'::app.severity, 'TREAD_READING')`,
	} {
		_, err := admin.Exec(ctx, sql, tenant)
		require.NoError(t, err)
	}
	_, err := admin.Exec(ctx,
		`INSERT INTO app.fitment (tenant_id, tyre_id, vehicle_id, position_id, fitted_at, fitted_odometer)
		 VALUES ($1, $2, $3, $4, now() - interval '90 days', 0)`, tenant, tyreID, vehicleID, positionID)
	require.NoError(t, err)
	tx, err := admin.Begin(ctx)
	require.NoError(t, err)
	require.NoError(t, tx.QueryRow(ctx,
		`INSERT INTO app.inspection (tenant_id, vehicle_id, user_id, client_uuid, started_at, submitted_at, odometer)
		 VALUES ($1, $2, $3, $4, now() - interval '30 days', now() - interval '30 days', 50000) RETURNING id`,
		tenant, vehicleID, userID, uuid.New()).Scan(&inspID))
	require.NoError(t, tx.QueryRow(ctx,
		`INSERT INTO app.reading (tenant_id, inspection_id, vehicle_id, position_id, tyre_id)
		 VALUES ($1, $2, $3, $4, $5) RETURNING id`, tenant, inspID, vehicleID, positionID, tyreID).Scan(&readingID))
	_, err = tx.Exec(ctx,
		`INSERT INTO app.reading_measurement (tenant_id, reading_id, ordinal, position, tread_mm, orientation_known)
		 VALUES ($1, $2, 1, 'OUTER'::app.tread_position, 3.0, true),
		        ($1, $2, 2, 'CENTRE'::app.tread_position, 3.5, true),
		        ($1, $2, 3, 'INNER'::app.tread_position, 4.0, true)`, tenant, readingID)
	require.NoError(t, err)
	require.NoError(t, tx.Commit(ctx))

	for _, run := range []struct {
		name        string
		wantCreated int
	}{{"the first run raises it", 1}, {"the second run raises nothing", 0}} {
		t.Run(run.name, func(t *testing.T) {
			got, err := runDaily(t, ctx, s, DailySteps, tenant)
			require.NoError(t, err)
			var created any = "absent"
			for _, l := range withEvent(got, EventTenantDone) {
				if l["step"] == "evaluate_exceptions" {
					created = l["created"]
				}
			}
			require.EqualValues(t, run.wantCreated, created)
			var n int
			require.NoError(t, admin.QueryRow(ctx,
				`SELECT count(*) FROM app.exception WHERE tenant_id = $1 AND tyre_id = $2 AND state = 'RAISED'`,
				tenant, tyreID).Scan(&n))
			require.Equal(t, 1, n)
		})
	}
}
