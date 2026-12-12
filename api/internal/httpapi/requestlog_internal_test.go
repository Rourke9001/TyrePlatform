package httpapi

import (
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	req "github.com/stretchr/testify/require"
)

func decodeLines(t *testing.T, s string) []map[string]any {
	t.Helper()
	var out []map[string]any
	dec := json.NewDecoder(strings.NewReader(s))
	for dec.More() {
		var m map[string]any
		req.NoError(t, dec.Decode(&m))
		out = append(out, m)
	}
	return out
}

func TestRequestLevelSplitsTheFiveHundreds(t *testing.T) {
	for _, status := range []int{200, 404, 499} {
		req.Equal(t, slog.LevelInfo, requestLevel(status), status)
	}
	req.Equal(t, slog.LevelError, requestLevel(500))
	for _, status := range []int{502, 503, 504} {
		req.Equal(t, slog.LevelWarn, requestLevel(status), status)
	}
}

// net/http sends 200 when a handler writes nothing.
func TestAHandlerThatWritesNothingIsLoggedAs200(t *testing.T) {
	buf := captureLog(t)
	h := logRequests(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/anything", nil))
	req.Equal(t, http.StatusOK, rec.Code)
	lines := decodeLines(t, buf.String())
	req.Len(t, lines, 1)
	req.Equal(t, float64(200), lines[0]["status"])
}

// The method is the caller's text, bounded only by the header limit, so one
// net/http does not name is logged as OTHER: a caller does not choose what
// lands in the log, or how long its line is (NFR-PRV-007).
func TestAMethodNetHTTPDoesNotNameIsLoggedAsOther(t *testing.T) {
	h := logRequests(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	for _, tc := range []struct{ sent, logged string }{
		{http.MethodGet, "GET"},
		{http.MethodPatch, "PATCH"},
		{http.MethodOptions, "OPTIONS"},
		{"get", "OTHER"},
		{"PROPFIND", "OTHER"},
		{strings.Repeat("M", 64<<10), "OTHER"},
		{"", "OTHER"},
	} {
		buf := captureLog(t)
		r := httptest.NewRequest(http.MethodGet, "/anything", nil)
		r.Method = tc.sent
		h.ServeHTTP(httptest.NewRecorder(), r)
		lines := decodeLines(t, buf.String())
		req.Len(t, lines, 1)
		req.Equal(t, tc.logged, lines[0]["method"], len(tc.sent))
		req.Less(t, buf.Len(), 1024)
	}
}

// uploadPhoto ignores http.ErrNotSupported by design (photos.go), so a wrapper
// that hid the real writer would drop its read deadline in silence.
func TestTheWrappedWriterKeepsTheResponseController(t *testing.T) {
	h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rc := http.NewResponseController(w)
		errDeadline := rc.SetReadDeadline(time.Now().Add(time.Minute))
		errFlush := rc.Flush()
		_, _ = fmt.Fprint(w, errDeadline, " ", errFlush)
	})
	srv := httptest.NewServer(logRequests(recoverPanics(h)))
	t.Cleanup(srv.Close)

	resp, err := http.Get(srv.URL)
	req.NoError(t, err)
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	req.NoError(t, err)
	req.Equal(t, "<nil> <nil>", string(body))
}

// Check 4: a panic after the handler committed its status cannot change it.
func TestAPanicAfterTheStatusIsWrittenWritesNothingMore(t *testing.T) {
	buf := captureLog(t)
	h := logRequests(recoverPanics(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusAccepted)
		_, _ = w.Write([]byte("partial"))
		panic("late")
	})))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/anything", nil))
	req.Equal(t, http.StatusAccepted, rec.Code)
	req.Equal(t, "partial", rec.Body.String())

	lines := decodeLines(t, buf.String())
	var panics, requests []map[string]any
	for _, l := range lines {
		switch l["msg"] {
		case "handler panicked":
			panics = append(panics, l)
		case "request":
			requests = append(requests, l)
		}
	}
	req.Len(t, panics, 1, buf.String())
	req.Equal(t, "ERROR", panics[0]["level"])
	req.Len(t, requests, 1, buf.String())
	req.Equal(t, float64(http.StatusAccepted), requests[0]["status"])
}

// With no wrapped writer ahead of it, recoverPanics wraps the writer itself.
func TestRecoverPanicsAloneAnswersTheEnvelope(t *testing.T) {
	captureLog(t)
	h := recoverPanics(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { panic("alone") }))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/anything", nil))
	req.Equal(t, http.StatusInternalServerError, rec.Code)
	req.JSONEq(t, `{"code":"internal","message":"internal error"}`, rec.Body.String())
}
