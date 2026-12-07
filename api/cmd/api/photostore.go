package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/google/uuid"

	"tyreplatform/api/internal/photostore"
)

// azureStoreConfig reads the photos container and the API identity's client
// id (spec D3). A malformed value stops startup, as a missing DATABASE_URL
// does, rather than failing every upload later.
func azureStoreConfig(getenv func(string) string) (containerURL, clientID string, set bool, err error) {
	raw := strings.TrimSpace(getenv("PHOTO_STORE_URL"))
	if raw == "" {
		return "", "", false, nil
	}
	u, err := url.Parse(raw)
	if err != nil {
		return "", "", false, fmt.Errorf("PHOTO_STORE_URL is not a URL: %w", err)
	}
	segments := strings.Split(strings.TrimPrefix(u.Path, "/"), "/")
	switch {
	case u.Scheme != "https":
		return "", "", false, errors.New("PHOTO_STORE_URL must be https")
	case u.Host == "":
		return "", "", false, errors.New("PHOTO_STORE_URL has no host")
	case u.User != nil, u.RawQuery != "", u.Fragment != "", u.ForceQuery:
		return "", "", false, errors.New("PHOTO_STORE_URL must carry no credentials, query or fragment")
	case len(segments) != 1 || segments[0] == "":
		return "", "", false, errors.New("PHOTO_STORE_URL must name one container, as https://<account>.blob.core.windows.net/photos")
	}
	clientID = strings.TrimSpace(getenv("AZURE_CLIENT_ID"))
	if _, err := uuid.Parse(clientID); err != nil {
		return "", "", false, errors.New("AZURE_CLIENT_ID must be the API identity's client id, a uuid")
	}
	return raw, clientID, true, nil
}

// probePhotoStore logs one line saying whether the store answered with the
// role in place, for the release step to read (spec D9). It never stops the
// server: until the role holds, uploads answer 503 and phones keep their
// photographs.
func probePhotoStore(ctx context.Context, az *photostore.Azure, logger *slog.Logger) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	status, code, err := az.Probe(ctx)
	switch {
	case err != nil:
		logger.Warn("photo store probe", "result", "unreachable", "err", err)
	case status == http.StatusNotFound:
		logger.Info("photo store probe", "result", "answered", "status", status)
	default:
		logger.Warn("photo store probe", "result", "refused", "status", status, "code", code)
	}
}
