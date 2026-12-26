package reqlog

import (
	"context"
	"io"
	"log/slog"
)

const AlertLevel = "ERROR"

type idKey struct{}

func WithID(ctx context.Context, id string) context.Context {
	return context.WithValue(ctx, idKey{}, id)
}

func ID(ctx context.Context) (string, bool) {
	id, ok := ctx.Value(idKey{}).(string)
	return id, ok
}

type handler struct{ inner slog.Handler }

func NewHandler(inner slog.Handler) slog.Handler { return handler{inner: inner} }

func NewJSONLogger(w io.Writer) *slog.Logger {
	return slog.New(NewHandler(slog.NewJSONHandler(w, nil)))
}

func (h handler) Enabled(ctx context.Context, l slog.Level) bool {
	return h.inner.Enabled(ctx, l)
}

func (h handler) Handle(ctx context.Context, r slog.Record) error {
	if id, ok := ID(ctx); ok {
		// Copies of a slog.Record share state, so clone before adding
		// attributes.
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
