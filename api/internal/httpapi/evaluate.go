package httpapi

import (
	"context"
	"log/slog"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"tyreplatform/api/internal/store"
)

const evaluateDeadline = 3 * time.Second

var evaluateSQL = `SELECT app.evaluate_exceptions()`

func runExceptionPassLoggingFailure(ctx context.Context, s *store.Store, tenant uuid.UUID) {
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
