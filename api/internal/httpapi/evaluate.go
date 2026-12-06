package httpapi

import (
	"context"
	"log/slog"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"tyreplatform/api/internal/store"
)

// evaluateDeadline bounds the after-event exception pass. The phone gives up
// at ten seconds (web/src/api/deadline.ts), and the pass runs on the same
// request after the event is durable (TYRE-243, spec Lead's call 2).
const evaluateDeadline = 3 * time.Second

// evaluateSQL is a variable so a test can make the pass fail
// (export_test.go).
var evaluateSQL = `SELECT app.evaluate_exceptions()`

// evaluateAfter runs the exception pass for the tenant once a handler's own
// transaction has committed: after a submit that created an inspection, a
// void, a removal and a rotation (TYRE-243 D3, ADR-0027). It never changes
// the answer the handler owes, since a fault in it must not cost an
// inspection (Appendix H.3 criterion 3); a failure or a timeout is logged
// and the daily job's step repairs it. It binds no actor, so its closes read
// as the system's, not as whoever's request triggered it (spec, Lead's call
// 9).
func evaluateAfter(ctx context.Context, s *store.Store, tenant uuid.UUID) {
	// WithoutCancel: a phone that gave up does not cancel the pass.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), evaluateDeadline)
	defer cancel()
	err := s.InTenantTx(ctx, tenant, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, evaluateSQL)
		return err
	})
	if err != nil {
		slog.ErrorContext(ctx, "exception pass failed",
			append([]any{"tenant_id", tenant.String()}, store.FailureAttrs(err)...)...)
	}
}
