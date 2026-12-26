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

	"github.com/stretchr/testify/require"
)

func decodeLines(t *testing.T, s string) []map[string]any {
	t.Helper()
	var out []map[string]any
	dec := json.NewDecoder(strings.NewReader(s))
	for dec.More() {
		var m map[string]any
		require.NoError(t, dec.Decode(&m))
		out = append(out, m)
	}
	return out
}

func TestRequestLevelSplitsTheFiveHundreds(t *testing.T) {
	for _, status := range []int{200, 404, 499} {
		require.Equal(t, slog.LevelInfo, requestLevel(status), status)
	}
	require.Equal(t, slog.LevelError, requestLevel(500))
	for _, status := range []int{502, 503, 504} {
		require.Equal(t, slog.LevelWarn, requestLevel(status), status)
	}
}

func TestAHandlerThatWritesNothingIsLoggedAs200(t *testing.T) {
	buf := captureLog(t)
	h := logRequests(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/anything", nil))
	require.Equal(t, http.StatusOK, rec.Code)
	lines := decodeLines(t, buf.String())
	require.Len(t, lines, 1)
	require.Equal(t, float64(200), lines[0]["status"])
}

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
		require.Len(t, lines, 1)
		require.Equal(t, tc.logged, lines[0]["method"], len(tc.sent))
		require.Less(t, buf.Len(), 1024)
	}
}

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
	require.NoError(t, err)
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	require.NoError(t, err)
	require.Equal(t, "<nil> <nil>", string(body))
}

func TestAPanicAfterTheStatusIsWrittenWritesNothingMore(t *testing.T) {
	buf := captureLog(t)
	h := logRequests(recoverPanics(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusAccepted)
		_, _ = w.Write([]byte("partial"))
		panic("late")
	})))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/anything", nil))
	require.Equal(t, http.StatusAccepted, rec.Code)
	require.Equal(t, "partial", rec.Body.String())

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
	require.Len(t, panics, 1, buf.String())
	require.Equal(t, "ERROR", panics[0]["level"])
	require.Len(t, requests, 1, buf.String())
	require.Equal(t, float64(http.StatusAccepted), requests[0]["status"])
}

func TestRecoverPanicsAloneAnswersTheEnvelope(t *testing.T) {
	captureLog(t)
	h := recoverPanics(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { panic("alone") }))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/anything", nil))
	require.Equal(t, http.StatusInternalServerError, rec.Code)
	require.JSONEq(t, `{"code":"internal","message":"internal error"}`, rec.Body.String())
}
