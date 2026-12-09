package job

import (
	"context"
	"fmt"
	"log/slog"
	"slices"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"tyreplatform/api/internal/store"
)

// Step is one statement run inside a tenant's transaction, in a savepoint of
// its own, returning one row of one int: the rows it created.
type Step struct {
	Name string // logged as `step`
	SQL  string
}

// DailySteps is what the daily run does for each tenant. The tenant's day
// comes from SQL in the tenant's own zone, never from Go (rule 6). The
// exception pass is the net for an after-event pass that failed, timed out
// or was never called (TYRE-243 D3, FR-EXC-002).
var DailySteps = []Step{{
	Name: "generate_inspection_tasks",
	SQL:  `SELECT app.generate_inspection_tasks(app.tenant_today((SELECT timezone FROM app.tenant)))`,
}, {
	Name: "evaluate_exceptions",
	SQL:  `SELECT app.evaluate_exceptions()`,
}}

// Daily is one run over the tenants Tenants lists. Tenants is a function so
// a test can narrow the run to the tenants it planted (daily_test.go).
type Daily struct {
	Store   *store.Store
	Tenants func(context.Context) ([]uuid.UUID, error)
	Steps   []Step
	Log     *slog.Logger // Run adds the job field
}

// lockClass keys the per-tenant lock. Azure has no setting that stops two
// executions of a job overlapping, so two runs take turns per tenant
// (ADR-0025).
const lockClass int32 = 371

func lockTenant(ctx context.Context, tx pgx.Tx, tenant uuid.UUID) error {
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1::int4, hashtext($2::text))`,
		lockClass, tenant.String()); err != nil {
		return fmt.Errorf("taking tenant lock: %w", err)
	}
	return nil
}

// Run visits every tenant even after one fails, and fails the run if any did.
// Zero tenants is a success: production starts with none.
func (d Daily) Run(ctx context.Context) error {
	log := d.Log.With("job", Name)
	log.Info(EventStarted, "event", EventStarted)
	ids, err := d.Tenants(ctx)
	if err != nil {
		log.Error(EventFailed, append([]any{"event", EventFailed, "stage", "list"}, store.FailureAttrs(err)...)...)
		return fmt.Errorf("listing tenants: %w", err)
	}
	ids = slices.Clone(ids)
	slices.SortFunc(ids, func(a, b uuid.UUID) int { return strings.Compare(a.String(), b.String()) })

	failed, created := 0, 0
	for _, id := range ids {
		v, step, err := d.visit(ctx, id)
		if err != nil {
			failed++
			log.Error(EventTenantFailed, append([]any{"event", EventTenantFailed, "tenant_id", id.String(), "step", step},
				store.FailureAttrs(err)...)...)
			continue
		}
		if !v.active {
			log.Info(EventTenantSkipped, "event", EventTenantSkipped, "tenant_id", id.String())
			continue
		}
		stepFailed := false
		for i, s := range d.Steps {
			if v.errs[i] != nil {
				stepFailed = true
				log.Error(EventTenantFailed, append([]any{"event", EventTenantFailed, "tenant_id", id.String(), "step", s.Name},
					store.FailureAttrs(v.errs[i])...)...)
				continue
			}
			log.Info(EventTenantDone, "event", EventTenantDone, "tenant_id", id.String(), "step", s.Name, "created", v.counts[i])
			created += v.counts[i]
		}
		if stepFailed {
			failed++
		}
	}
	if failed > 0 {
		log.Error(EventFailed, "event", EventFailed, "failed_tenants", failed)
		return fmt.Errorf("%d of %d tenants failed", failed, len(ids))
	}
	log.Info(EventSucceeded, "event", EventSucceeded, "tenants", len(ids), "created", created)
	return nil
}

// stillActive asks the listing again under the tenant's lock, so a tenant
// suspended, closed or deleted after Tenants listed it, and before this
// re-check, gets no task. A change to the tenant's state committed after the
// re-check counts as after the run, but a step that reads the tenant's
// timezone reads it in its own statement, so a timezone change committed
// before that statement takes effect inside the run (spec section 4,
// FR-TEN-009, ADR-0025).
const stillActive = `SELECT EXISTS (SELECT 1 FROM app.active_tenant_ids() AS id WHERE id = app.current_tenant_id())`

// visited is one tenant's visit: whether it was still ACTIVE, and what each
// step created or the error that stopped it.
type visited struct {
	active bool
	counts []int
	errs   []error
}

// visit runs every step for one tenant in one transaction, each in its own
// savepoint, so a failed step rolls back only itself and the later steps
// still run (TYRE-243 D3). pgx's Begin on a Tx is a savepoint. It returns
// the tenant's visit, or the stage whose failure took the whole transaction:
// a step's name when its savepoint could not be rolled back or released,
// `lock`, `state`, or `transaction` for the begin, the tenant binding or the
// commit.
func (d Daily) visit(ctx context.Context, tenant uuid.UUID) (visited, string, error) {
	stage := "transaction"
	v := visited{counts: make([]int, len(d.Steps)), errs: make([]error, len(d.Steps))}
	err := d.Store.InTenantTx(ctx, tenant, func(tx pgx.Tx) error {
		stage = "lock"
		if err := lockTenant(ctx, tx, tenant); err != nil {
			return err
		}
		stage = "state"
		if err := tx.QueryRow(ctx, stillActive).Scan(&v.active); err != nil {
			return fmt.Errorf("re-reading tenant state: %w", err)
		}
		if !v.active {
			stage = "transaction"
			return nil
		}
		for i, s := range d.Steps {
			stage = s.Name
			if err := runStep(ctx, tx, s, &v.counts[i], &v.errs[i]); err != nil {
				return err
			}
		}
		stage = "transaction"
		return nil
	})
	return v, stage, err
}

// runStep runs one step in a savepoint. The step's own failure lands in
// stepErr and rolls back only the savepoint; a savepoint that cannot be
// opened, rolled back or released is the transaction's failure, returned.
func runStep(ctx context.Context, tx pgx.Tx, s Step, count *int, stepErr *error) error {
	sp, err := tx.Begin(ctx)
	if err != nil {
		return fmt.Errorf("step %s: opening savepoint: %w", s.Name, err)
	}
	if err := sp.QueryRow(ctx, s.SQL).Scan(count); err != nil {
		*count = 0
		*stepErr = fmt.Errorf("step %s: %w", s.Name, err)
		if rbErr := sp.Rollback(ctx); rbErr != nil {
			return fmt.Errorf("step %s: rolling back savepoint: %w", s.Name, rbErr)
		}
		return nil
	}
	if err := sp.Commit(ctx); err != nil {
		return fmt.Errorf("step %s: releasing savepoint: %w", s.Name, err)
	}
	return nil
}

// ListActiveTenants is the one statement the job runs with no tenant bound
// (spec, Anti-goals). Only app_job may call the function (ADR-0025).
func ListActiveTenants(s *store.Store) func(context.Context) ([]uuid.UUID, error) {
	return func(ctx context.Context) ([]uuid.UUID, error) {
		rows, err := s.Pool().Query(ctx, `SELECT id FROM app.active_tenant_ids() AS id`)
		if err != nil {
			return nil, fmt.Errorf("listing active tenants: %w", err)
		}
		ids, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
		if err != nil {
			return nil, fmt.Errorf("listing active tenants: %w", err)
		}
		return ids, nil
	}
}
