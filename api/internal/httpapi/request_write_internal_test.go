package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/require"
)

type brokenWriter struct{ *httptest.ResponseRecorder }

func (brokenWriter) Write([]byte) (int, error) { return 0, errors.New("write: broken pipe") }

func TestWriteJSONWarnsWhenTheClientHasGone(t *testing.T) {
	buf := captureLog(t)
	writeJSON(context.Background(), brokenWriter{httptest.NewRecorder()}, map[string]string{"a": "b"})
	lines := decodeLines(t, buf.String())
	require.Len(t, lines, 1, buf.String())
	require.Equal(t, "WARN", lines[0]["level"])
	require.Equal(t, "writing response", lines[0]["msg"])
}

func TestAValueThatCannotBeEncodedAnswersInternal(t *testing.T) {
	for name, write := range map[string]func(http.ResponseWriter){
		"writeJSON":   func(w http.ResponseWriter) { writeJSON(context.Background(), w, math.Inf(1)) },
		"writeStatus": func(w http.ResponseWriter) { writeStatus(context.Background(), w, http.StatusCreated, math.Inf(1)) },
	} {
		t.Run(name, func(t *testing.T) {
			buf := captureLog(t)
			rec := httptest.NewRecorder()
			write(rec)
			lines := decodeLines(t, buf.String())
			require.Len(t, lines, 1, buf.String())
			require.Equal(t, "ERROR", lines[0]["level"])
			require.Equal(t, "encoding response", lines[0]["msg"])
			require.Equal(t, http.StatusInternalServerError, rec.Code)
			require.Equal(t, "application/json", rec.Header().Get("Content-Type"))
			require.JSONEq(t, `{"code":"internal","message":"internal error"}`, rec.Body.String())
		})
	}
}

func TestWriteJSONWritesWhatTheEncoderWrote(t *testing.T) {
	captureLog(t)
	body := map[string]any{"html": "<a&b>", "text": "naïve", "n": 1}
	var want bytes.Buffer
	require.NoError(t, json.NewEncoder(&want).Encode(body))

	rec := httptest.NewRecorder()
	writeJSON(context.Background(), rec, body)
	require.Equal(t, want.Bytes(), rec.Body.Bytes())
}
