package job

import (
	"context"
	"io"
	"log/slog"
	"time"

	"tyreplatform/api/internal/store"
)

const poolSize int32 = 2

const runDeadline = 9 * time.Minute

func openStore(ctx context.Context, dsn string) (*store.Store, error) {
	return store.New(ctx, dsn, store.WithMaxConns(poolSize))
}

func RunDaily(ctx context.Context, getenv func(string) string, out io.Writer) int {
	logger := slog.New(slog.NewJSONHandler(out, nil))
	log := logger.With("job", Name)
	ctx, cancel := context.WithTimeout(ctx, runDeadline)
	defer cancel()

	dsn := getenv("DATABASE_URL")
	if dsn == "" {
		log.Error(EventFailed, "event", EventFailed, "stage", "config")
		return 1
	}
	s, err := openStore(ctx, dsn)
	if err != nil {
		log.Error(EventFailed, append([]any{"event", EventFailed, "stage", "connect"}, store.FailureAttrs(err)...)...)
		return 1
	}
	defer s.Close()
	if err := (Daily{Store: s, Tenants: ListActiveTenants(s), Steps: DailySteps, Log: logger}).Run(ctx); err != nil {
		return 1
	}
	return 0
}
