//go:build devheader

package photostore

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

// Dir keeps photographs as files under one root. It is compiled only into
// devheader builds, so a production binary cannot be pointed at a disk
// (TYRE-152, Lead's call 16).
type Dir struct {
	root string
}

// NewDir makes root if it is missing.
func NewDir(root string) (*Dir, error) {
	if err := os.MkdirAll(root, 0o700); err != nil {
		return nil, fmt.Errorf("photo directory %s: %w", root, err)
	}
	return &Dir{root: root}, nil
}

func (d *Dir) path(name string) (string, error) {
	clean := filepath.Clean(filepath.FromSlash(name))
	if filepath.IsAbs(clean) || strings.HasPrefix(name, "/") || clean == ".." ||
		strings.HasPrefix(clean, ".."+string(filepath.Separator)) {
		return "", fmt.Errorf("photograph name %q leaves the store's root", name)
	}
	return filepath.Join(d.root, clean), nil
}

// Put creates the file only if it is not there, as the Azure store's
// If-None-Match: * does.
func (d *Dir) Put(_ context.Context, name string, body []byte) (bool, int64, error) {
	p, err := d.path(name)
	if err != nil {
		return false, 0, err
	}
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		return false, 0, err
	}
	f, err := os.OpenFile(p, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if errors.Is(err, fs.ErrExist) {
		st, err := os.Stat(p)
		if err != nil {
			return false, 0, err
		}
		return true, st.Size(), nil
	}
	if err != nil {
		return false, 0, err
	}
	if _, err := f.Write(body); err != nil {
		_ = f.Close()
		return false, 0, err
	}
	return false, int64(len(body)), f.Close()
}

// Get opens the file under name.
func (d *Dir) Get(_ context.Context, name string) (io.ReadCloser, int64, error) {
	p, err := d.path(name)
	if err != nil {
		return nil, 0, err
	}
	f, err := os.Open(p)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, 0, fmt.Errorf("photograph %s: %w", name, ErrNotFound)
	}
	if err != nil {
		return nil, 0, err
	}
	st, err := f.Stat()
	if err != nil {
		_ = f.Close()
		return nil, 0, err
	}
	return f, st.Size(), nil
}
