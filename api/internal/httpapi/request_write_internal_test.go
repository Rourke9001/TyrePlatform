package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"math"
	"net/http/httptest"
	"testing"

	req "github.com/stretchr/testify/require"
)

// brokenWriter fails every body write, as a connection the client closed does.
type brokenWriter struct{ *httptest.ResponseRecorder }

func (brokenWriter) Write([]byte) (int, error) { return 0, errors.New("write: broken pipe") }

func TestWriteJSONWarnsWhenTheClientHasGone(t *testing.T) {
	buf := captureLog(t)
	writeJSON(context.Background(), brokenWriter{httptest.NewRecorder()}, map[string]string{"a": "b"})
	lines := decodeLines(t, buf.String())
	req.Len(t, lines, 1, buf.String())
	req.Equal(t, "WARN", lines[0]["level"])
	req.Equal(t, "writing response", lines[0]["msg"])
}

func TestWriteJSONErrsWhenTheValueCannotBeEncoded(t *testing.T) {
	buf := captureLog(t)
	rec := httptest.NewRecorder()
	writeJSON(context.Background(), rec, math.Inf(1))
	lines := decodeLines(t, buf.String())
	req.Len(t, lines, 1, buf.String())
	req.Equal(t, "ERROR", lines[0]["level"])
	req.Equal(t, "encoding response", lines[0]["msg"])
	req.Empty(t, rec.Body.String())
}

// Holds the change to the wire as it is. Go 1.27 builds encoding/json from
// its v2_*.go files, so decode.go and encode.go are not what runs.
func TestWriteJSONWritesWhatTheEncoderWrote(t *testing.T) {
	captureLog(t)
	body := map[string]any{"html": "<a&b>", "text": "naïve", "n": 1}
	var want bytes.Buffer
	req.NoError(t, json.NewEncoder(&want).Encode(body))

	rec := httptest.NewRecorder()
	writeJSON(context.Background(), rec, body)
	req.Equal(t, want.Bytes(), rec.Body.Bytes())
}
