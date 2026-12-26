package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"math"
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

func TestWriteJSONErrsWhenTheValueCannotBeEncoded(t *testing.T) {
	buf := captureLog(t)
	rec := httptest.NewRecorder()
	writeJSON(context.Background(), rec, math.Inf(1))
	lines := decodeLines(t, buf.String())
	require.Len(t, lines, 1, buf.String())
	require.Equal(t, "ERROR", lines[0]["level"])
	require.Equal(t, "encoding response", lines[0]["msg"])
	require.Empty(t, rec.Body.String())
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
