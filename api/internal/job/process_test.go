package job

import (
	"bytes"
	"context"
	"testing"

	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/testdb"
)

func TestRunDailyWithoutDatabaseURLExitsOne(t *testing.T) {
	var out bytes.Buffer
	require.Equal(t, 1, RunDaily(context.Background(), func(string) string { return "" }, &out))
	got := lines(t, &out)
	f := withEvent(got, EventFailed)
	require.Len(t, f, 1)
	require.Equal(t, "config", f[0]["stage"])
	require.Equal(t, "daily", f[0]["job"])
	require.Empty(t, withEvent(got, EventSucceeded))
}

func TestOpenStoreCapsThePoolAtTwo(t *testing.T) {
	s, err := openStore(context.Background(), testdb.Job(t))
	require.NoError(t, err)
	t.Cleanup(s.Close)
	require.EqualValues(t, 2, s.MaxConns())
}
