//go:build devheader

package main

import (
	"log/slog"
	"os"
	"path/filepath"

	"tyreplatform/api/internal/httpapi"
	"tyreplatform/api/internal/photostore"
)

// photoStore in a devheader build takes the Azure container when one is
// named, else a directory, so make api-run and the tests need no new
// setting (spec D3).
func photoStore(getenv func(string) string, logger *slog.Logger) (httpapi.PhotoStore, *photostore.Azure, error) {
	containerURL, clientID, set, err := azureStoreConfig(getenv)
	if err != nil {
		return nil, nil, err
	}
	if set {
		az, err := photostore.NewAzure(containerURL, clientID)
		if err != nil {
			return nil, nil, err
		}
		return az, az, nil
	}
	root := getenv("PHOTO_STORE_DIR")
	if root == "" {
		root = filepath.Join(os.TempDir(), "tyre-photos")
	}
	logger.Warn("photographs are written to a local directory", "dir", root)
	d, err := photostore.NewDir(root)
	if err != nil {
		return nil, nil, err
	}
	return d, nil, nil
}
