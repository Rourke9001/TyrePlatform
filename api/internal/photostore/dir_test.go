//go:build devheader

package photostore

import (
	"context"
	"errors"
	"io"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestDirPutIfAbsentKeepsTheFirstBytes(t *testing.T) {
	d, err := NewDir(t.TempDir())
	require.NoError(t, err)
	already, size, err := d.PutIfAbsent(context.Background(), "t/i/p.jpg", []byte{1, 2, 3})
	require.NoError(t, err)
	require.False(t, already)
	require.Equal(t, int64(3), size)

	already, size, err = d.PutIfAbsent(context.Background(), "t/i/p.jpg", []byte{4, 5})
	require.NoError(t, err)
	require.True(t, already)
	require.Equal(t, int64(3), size)

	rc, n, err := d.Get(context.Background(), "t/i/p.jpg")
	require.NoError(t, err)
	defer rc.Close()
	b, err := io.ReadAll(rc)
	require.NoError(t, err)
	require.Equal(t, []byte{1, 2, 3}, b)
	require.Equal(t, int64(3), n)
}

func TestDirGetOfAnUnknownName(t *testing.T) {
	d, err := NewDir(t.TempDir())
	require.NoError(t, err)
	_, _, err = d.Get(context.Background(), "t/i/none.jpg")
	require.True(t, errors.Is(err, ErrBytesMissing), "got %v", err)
}

func TestDirRefusesANameOutsideItsRoot(t *testing.T) {
	d, err := NewDir(t.TempDir())
	require.NoError(t, err)
	for _, name := range []string{"../x.jpg", "t/../../x.jpg", "/etc/x.jpg"} {
		_, _, err := d.PutIfAbsent(context.Background(), name, []byte{1})
		require.Error(t, err, name)
		_, _, err = d.Get(context.Background(), name)
		require.Error(t, err, name)
	}
}
