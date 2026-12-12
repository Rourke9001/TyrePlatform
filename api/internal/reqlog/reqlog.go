// Package reqlog gives every log line a request writes the request's id
// (NFR-OBS-001). It wraps the slog handler in the way the Go team's logging
// guidance describes: the id rides in the context, and the handler reads it,
// so no call site has to pass it.
package reqlog

import (
	"context"
	"io"
	"log/slog"
)

// AlertLevel is the level infra/platform.bicep's apiErrorAlert counts
// (NFR-OBS-003). scripts/check-api-alert-contract.mjs holds the query to this
// value.
const AlertLevel = "ERROR"

type idKey struct{}

// WithID returns ctx carrying the request id.
func WithID(ctx context.Context, id string) context.Context {
	return context.WithValue(ctx, idKey{}, id)
}

// ID returns the request id in ctx, and whether there is one.
func ID(ctx context.Context) (string, bool) {
	id, ok := ctx.Value(idKey{}).(string)
	return id, ok
}

type handler struct{ inner slog.Handler }

// NewHandler wraps inner so a record logged with a context that carries a
// request id gains a request_id attribute. Every other record passes through
// unchanged.
func NewHandler(inner slog.Handler) slog.Handler { return handler{inner: inner} }

// NewJSONLogger is the logger serve() installs: slog's JSON handler on w,
// wrapped by NewHandler.
func NewJSONLogger(w io.Writer) *slog.Logger {
	return slog.New(NewHandler(slog.NewJSONHandler(w, nil)))
}

func (h handler) Enabled(ctx context.Context, l slog.Level) bool {
	return h.inner.Enabled(ctx, l)
}

func (h handler) Handle(ctx context.Context, r slog.Record) error {
	if id, ok := ID(ctx); ok {
		// A record passed on after a change is cloned first (slog.Record docs).
		r = r.Clone()
		r.AddAttrs(slog.String("request_id", id))
	}
	return h.inner.Handle(ctx, r)
}

func (h handler) WithAttrs(attrs []slog.Attr) slog.Handler {
	return NewHandler(h.inner.WithAttrs(attrs))
}

func (h handler) WithGroup(name string) slog.Handler {
	return NewHandler(h.inner.WithGroup(name))
}
