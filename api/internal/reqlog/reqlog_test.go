package reqlog_test

import (
	"bytes"
	"context"
	"encoding/json"
	"testing"

	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/reqlog"
)

// lines decodes one JSON object per line the logger wrote.
func lines(t *testing.T, buf *bytes.Buffer) []map[string]any {
	t.Helper()
	var out []map[string]any
	dec := json.NewDecoder(buf)
	for dec.More() {
		var m map[string]any
		require.NoError(t, dec.Decode(&m))
		out = append(out, m)
	}
	return out
}

func TestALineWrittenInARequestCarriesItsID(t *testing.T) {
	var buf bytes.Buffer
	logger := reqlog.NewJSONLogger(&buf)
	ctx := reqlog.WithID(context.Background(), "rid-507")
	logger.InfoContext(ctx, "in a request", "k", "v")
	logger.With("component", "c").WarnContext(ctx, "through With")
	got := lines(t, &buf)
	require.Len(t, got, 2)
	require.Equal(t, "rid-507", got[0]["request_id"])
	require.Equal(t, "v", got[0]["k"])
	require.Equal(t, "rid-507", got[1]["request_id"])
	require.Equal(t, "c", got[1]["component"])
}

// Check 7: startup and the daily job have no request.
func TestALineWithNoRequestCarriesNoID(t *testing.T) {
	var buf bytes.Buffer
	logger := reqlog.NewJSONLogger(&buf)
	logger.Info("startup")
	logger.ErrorContext(context.Background(), "a failure outside a request")
	got := lines(t, &buf)
	require.Len(t, got, 2)
	for _, l := range got {
		require.NotContains(t, l, "request_id")
	}
}

func TestIDReadsBackWhatWithIDSet(t *testing.T) {
	id, ok := reqlog.ID(reqlog.WithID(context.Background(), "rid-1"))
	require.True(t, ok)
	require.Equal(t, "rid-1", id)
	_, ok = reqlog.ID(context.Background())
	require.False(t, ok)
}

// The alert counts this value (infra/platform.bicep); the lint holds the
// query to the constant and this holds the constant to slog.
func TestAnErrorLineCarriesTheLevelTheAlertCounts(t *testing.T) {
	var buf bytes.Buffer
	logger := reqlog.NewJSONLogger(&buf)
	logger.Error("e")
	logger.Warn("w")
	got := lines(t, &buf)
	require.Equal(t, reqlog.AlertLevel, got[0]["level"])
	require.NotEqual(t, reqlog.AlertLevel, got[1]["level"])
}
