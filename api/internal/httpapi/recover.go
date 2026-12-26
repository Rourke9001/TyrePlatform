package httpapi

import (
	"fmt"
	"log/slog"
	"net/http"
	"runtime"
	"runtime/debug"

	"github.com/go-chi/chi/v5/middleware"
)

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
			if v == http.ErrAbortHandler {
				panic(v)
			}
			attrs := []any{"panic_type", fmt.Sprintf("%T", v), "stack", string(debug.Stack())}
			if re, isRuntime := v.(runtime.Error); isRuntime {
				attrs = append(attrs, "panic", re.Error())
			}
			slog.ErrorContext(r.Context(), "handler panicked", attrs...)
			if ww.Status() == 0 {
				writeError(r.Context(), ww, http.StatusInternalServerError, codeInternal, msgInternal)
			}
		}()
		next.ServeHTTP(ww, r)
	})
}
