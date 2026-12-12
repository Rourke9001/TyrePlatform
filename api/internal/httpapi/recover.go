package httpapi

import (
	"fmt"
	"log/slog"
	"net/http"
	"runtime"
	"runtime/debug"

	"github.com/go-chi/chi/v5/middleware"
)

// recoverPanics is the net under api/CLAUDE.md's no-panic convention, not a
// licence to panic: a handler's panic is logged with its type and stack and
// answers the envelope's 500 (ADR-0012), so the request line sees a status.
//
// The value's text is logged only when Go's runtime wrote it (a runtime.Error);
// any other value may carry what the request carried, a token, a cookie, a
// query or a body, and is named by its type alone (NFR-PRV-007).
func recoverPanics(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ww, ok := w.(middleware.WrapResponseWriter)
		if !ok {
			ww = middleware.NewWrapResponseWriter(w, r.ProtoMajor)
		}
		defer func() {
			v := recover()
			if v == nil {
				return
			}
			// net/http's deliberate abort, compared with == as net/http and
			// chi's Recoverer do: let it reach the server, which closes the
			// connection without a log line.
			if v == http.ErrAbortHandler {
				panic(v)
			}
			attrs := []any{"panic_type", fmt.Sprintf("%T", v), "stack", string(debug.Stack())}
			if re, isRuntime := v.(runtime.Error); isRuntime {
				attrs = append(attrs, "panic", re.Error())
			}
			slog.ErrorContext(r.Context(), "handler panicked", attrs...)
			// A status already on the wire cannot change.
			if ww.Status() == 0 {
				writeError(r.Context(), ww, http.StatusInternalServerError, codeInternal, msgInternal)
			}
		}()
		next.ServeHTTP(ww, r)
	})
}
