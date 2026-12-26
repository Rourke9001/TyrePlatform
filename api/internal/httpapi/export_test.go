package httpapi

import (
	"context"
	"time"

	"github.com/google/uuid"

	"tyreplatform/api/internal/store"
)

func WithEvaluateSQL(sql string) Option {
	return func(o *options) { o.evaluateSQL = sql }
}

func WithRequestBound(d time.Duration) Option {
	return func(o *options) { o.requestBound = d }
}

func WithPhotoTxBound(d time.Duration) Option {
	return func(o *options) { o.photoTxBound = d }
}

func RunExceptionPassLoggingFailure(ctx context.Context, s *store.Store, tenant uuid.UUID) {
	exceptionPass{store: s, sql: evaluateSQL}.runLoggingFailure(ctx, tenant)
}

const (
	EvaluateDeadline = evaluateDeadline

	MaxWriteBytes  = maxWriteBytes
	MaxSubmitBytes = maxSubmitBytes

	AddressSubmitsPerMinute = addressSubmitsPerMinute
)
