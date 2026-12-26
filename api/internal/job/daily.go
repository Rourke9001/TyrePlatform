package job

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"tyreplatform/api/internal/store"
)

type Step struct {
	Name string
	SQL  string
}

var DailySteps = []Step{{
	Name: "generate_inspection_tasks",
	SQL: `SELECT app.generate_inspection_tasks(app.tenant_today(
		(SELECT timezone FROM app.tenant WHERE id = app.current_tenant_id())))`,
}, {
	Name: "evaluate_exceptions",
	SQL:  `SELECT app.evaluate_exceptions()`,
}}

type Daily struct {
	Store   *store.Store
	Tenants func(context.Context) ([]uuid.UUID, error)
	Steps   []Step
	Log     *slog.Logger
}

const lockClass int32 = 371

func lockTenant(ctx context.Context, tx pgx.Tx, tenant uuid.UUID) error {
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1::int4, hashtext($2::text))`,
		lockClass, tenant.String()); err != nil {
		return fmt.Errorf("taking tenant lock: %w", err)
	}
	return nil
}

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
		results, active, fault := d.visit(ctx, id)
		if fault != nil {
			failed++
			log.Error(EventTenantFailed, append([]any{"event", EventTenantFailed, "tenant_id", id.String(), "step", fault.stage},
				store.FailureAttrs(fault.err)...)...)
			continue
		}
		if !active {
			log.Info(EventTenantSkipped, "event", EventTenantSkipped, "tenant_id", id.String())
			continue
		}
		stepFailed := false
		for i, s := range d.Steps {
			if results[i].err != nil {
				stepFailed = true
				log.Error(EventTenantFailed, append([]any{"event", EventTenantFailed, "tenant_id", id.String(), "step", s.Name},
					store.FailureAttrs(results[i].err)...)...)
				continue
			}
			log.Info(EventTenantDone, "event", EventTenantDone, "tenant_id", id.String(), "step", s.Name, "created", results[i].created)
			created += results[i].created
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

const stillActive = `SELECT EXISTS (SELECT 1 FROM app.active_tenant_ids() AS id WHERE id = app.current_tenant_id())`

type stepResult struct {
	created int
	err     error
}

type stageError struct {
	stage string
	err   error
}

func (e *stageError) Error() string { return e.stage + ": " + e.err.Error() }
func (e *stageError) Unwrap() error { return e.err }

func (d Daily) visit(ctx context.Context, tenant uuid.UUID) (results []stepResult, active bool, fault *stageError) {
	err := d.Store.InTenantTx(ctx, tenant, func(tx pgx.Tx) error {
		if err := lockTenant(ctx, tx, tenant); err != nil {
			return &stageError{"lock", err}
		}
		if err := tx.QueryRow(ctx, stillActive).Scan(&active); err != nil {
			return &stageError{"state", err}
		}
		if !active {
			return nil
		}
		for _, s := range d.Steps {
			created, stepErr, txErr := runStep(ctx, tx, s)
			if txErr != nil {
				return &stageError{s.Name, txErr}
			}
			results = append(results, stepResult{created, stepErr})
		}
		return nil
	})
	if err != nil && !errors.As(err, &fault) {
		fault = &stageError{"transaction", err}
	}
	return results, active, fault
}

// A stepErr leaves the tenant's transaction usable. A txErr does not.
func runStep(ctx context.Context, tx pgx.Tx, s Step) (created int, stepErr, txErr error) {
	sp, err := tx.Begin(ctx)
	if err != nil {
		return 0, nil, fmt.Errorf("opening savepoint: %w", err)
	}
	if err := sp.QueryRow(ctx, s.SQL).Scan(&created); err != nil {
		if rbErr := sp.Rollback(ctx); rbErr != nil {
			return 0, err, fmt.Errorf("rolling back savepoint: %w", rbErr)
		}
		return 0, err, nil
	}
	if err := sp.Commit(ctx); err != nil {
		return 0, nil, fmt.Errorf("releasing savepoint: %w", err)
	}
	return created, nil, nil
}
