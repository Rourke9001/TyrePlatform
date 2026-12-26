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

const evaluateSQL = `SELECT app.evaluate_exceptions()`

type exceptionPass struct {
	store *store.Store
	sql   string
}

func (p exceptionPass) runLoggingFailure(ctx context.Context, tenant uuid.UUID) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), evaluateDeadline)
	defer cancel()
	err := p.store.InTenantTx(ctx, tenant, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, p.sql)
		return err
	})
	if err != nil {
		slog.ErrorContext(ctx, "exception pass failed",
			append([]any{"tenant_id", tenant.String()}, store.FailureAttrs(err)...)...)
	}
}
