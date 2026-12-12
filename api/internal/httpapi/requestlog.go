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

// requestNote is how the request line learns what only a later layer knows:
// the tenant requireActor accepted, and that no route matched.
type requestNote struct {
	tenant    string
	unmatched bool
}

type requestNoteKey struct{}

// noteTenant and noteUnmatched do nothing when the context holds no note,
// since requireActor is tested alone.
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

// routePattern is the pattern of the route that served the request, or ""
// when the context holds no route context.
func routePattern(ctx context.Context) string {
	if rc := chi.RouteContext(ctx); rc != nil {
		return rc.RoutePattern()
	}
	return ""
}

// requestLevel keeps the alert (NFR-OBS-003) to our own failures: a 500 is
// ours, while a 502, 503 or 504 is a dependency or an upstream and is not
// worth an email.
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

// loggedMethod is the method as sent when net/http names it, and OTHER when
// not: the method is the caller's text, bounded only by the header limit,
// and a caller does not choose what lands in the log (NFR-PRV-007).
func loggedMethod(m string) string {
	switch m {
	case http.MethodGet, http.MethodHead, http.MethodPost, http.MethodPut, http.MethodPatch,
		http.MethodDelete, http.MethodConnect, http.MethodOptions, http.MethodTrace:
		return m
	}
	return "OTHER"
}

// logRequests writes one line per request and gives it the id every other
// line it writes carries (NFR-OBS-001). The id is always generated here: an
// inbound X-Request-Id is never read, so a caller cannot choose what lands
// in the log. The line carries the route pattern, never the path, query or
// body, and no client or user identity (NFR-PRV-007).
func logRequests(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		id := uuid.NewString()
		note := &requestNote{}
		ctx := context.WithValue(reqlog.WithID(r.Context(), id), requestNoteKey{}, note)
		w.Header().Set(headerRequestID, id)

		ww := middleware.NewWrapResponseWriter(w, r.ProtoMajor)
		next.ServeHTTP(ww, r.WithContext(ctx))

		// net/http sends 200 for a handler that writes nothing.
		status := ww.Status()
		if status == 0 {
			status = http.StatusOK
		}
		route := routePattern(ctx)
		// chi has recorded the /api mount's pattern before the subrouter's
		// not-found handler runs, so an unmatched request reads "/api/*".
		if note.unmatched {
			route = ""
		}
		// Probes fire every few seconds on every replica and would be most
		// of the log's volume (NFR-CST-005); a failing one is still written.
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
