//go:build !devheader

package main

import (
	"errors"
	"log/slog"

	"tyreplatform/api/internal/httpapi"
	"tyreplatform/api/internal/photostore"
)

// photoStore in a release build is the Azure container or nothing: a
// production binary cannot be pointed at a disk (Lead's call 16).
func photoStore(getenv func(string) string, _ *slog.Logger) (httpapi.PhotoStore, *photostore.Azure, error) {
	containerURL, clientID, set, err := azureStoreConfig(getenv)
	if err != nil {
		return nil, nil, err
	}
	if !set {
		return nil, nil, errors.New("PHOTO_STORE_URL is not set")
	}
	az, err := photostore.NewAzure(containerURL, clientID)
	if err != nil {
		return nil, nil, err
	}
	return az, az, nil
}
