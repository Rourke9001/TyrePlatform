package httpapi

import (
	"context"
	"log/slog"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/google/uuid"

	"tyreplatform/api/internal/reqlog"
)

const headerRequestID = "X-Request-Id"

type requestNote struct {
	tenant    string
	unmatched bool
}

type requestNoteKey struct{}

func noteTenant(ctx context.Context, tenant uuid.UUID) {
	if n, ok := ctx.Value(requestNoteKey{}).(*requestNote); ok {
		n.tenant = tenant.String()
	}
}

func noteUnmatched(ctx context.Context) {
	if n, ok := ctx.Value(requestNoteKey{}).(*requestNote); ok {
		n.unmatched = true
	}
}

func routePattern(ctx context.Context) string {
	if rc := chi.RouteContext(ctx); rc != nil {
		return rc.RoutePattern()
	}
	return ""
}

func requestLevel(status int) slog.Level {
	switch {
	case status == http.StatusInternalServerError:
		return slog.LevelError
	case status > http.StatusInternalServerError:
		return slog.LevelWarn
	default:
		return slog.LevelInfo
	}
}

func loggedMethod(m string) string {
	switch m {
	case http.MethodGet, http.MethodHead, http.MethodPost, http.MethodPut, http.MethodPatch,
		http.MethodDelete, http.MethodConnect, http.MethodOptions, http.MethodTrace:
		return m
	}
	return "OTHER"
}

func logRequests(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		id := uuid.NewString()
		note := &requestNote{}
		ctx := context.WithValue(reqlog.WithID(r.Context(), id), requestNoteKey{}, note)
		w.Header().Set(headerRequestID, id)

		ww := middleware.NewWrapResponseWriter(w, r.ProtoMajor)
		next.ServeHTTP(ww, r.WithContext(ctx))

		status := ww.Status()
		if status == 0 {
			status = http.StatusOK
		}
		route := routePattern(ctx)
		if note.unmatched {
			route = ""
		}
		if (route == "/healthz" || route == "/readyz") && status < http.StatusInternalServerError {
			return
		}
		attrs := []slog.Attr{
			slog.String("method", loggedMethod(r.Method)),
			slog.String("route", route),
			slog.Int("status", status),
			slog.Int64("duration_ms", time.Since(start).Milliseconds()),
		}
		if note.tenant != "" {
			attrs = append(attrs, slog.String("tenant", note.tenant))
		}
		slog.LogAttrs(ctx, requestLevel(status), "request", attrs...)
	})
}
