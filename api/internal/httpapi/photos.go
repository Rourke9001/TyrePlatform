package httpapi

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/photostore"
	"tyreplatform/api/internal/store"
)

type PhotoStore interface {
	Put(ctx context.Context, name string, body []byte) (alreadyThere bool, size int64, err error)
	Get(ctx context.Context, name string) (io.ReadCloser, int64, error)
}

const (
	maxPhotoBytes     = 1 << 20
	photoReadDeadline = 150 * time.Second
	photoPutTimeout   = 10 * time.Second
	photoUploadSlots  = 3
)

var photoTxBound = 20 * time.Second

var jpegStart = []byte{0xFF, 0xD8, 0xFF}

type photoRefJSON struct {
	ID         uuid.UUID `json:"id"`
	CapturedAt string    `json:"capturedAt"`
	SizeBytes  int       `json:"sizeBytes"`
}

func requiredUUID(q url.Values, name string) (uuid.UUID, error) {
	id, err := uuidParam(q, name)
	if err != nil {
		return uuid.Nil, err
	}
	if id == nil {
		return uuid.Nil, invalid(name, "is required")
	}
	return *id, nil
}

func requiredInstant(q url.Values, name string) (time.Time, error) {
	raw := strings.TrimSpace(q.Get(name))
	if raw == "" {
		return time.Time{}, invalid(name, "is required")
	}
	at, err := time.Parse(time.RFC3339, raw)
	if err != nil {
		return time.Time{}, invalid(name, "must be an RFC 3339 instant")
	}
	return at, nil
}

func uploadPhoto(s *store.Store, ps PhotoStore, slots chan struct{}) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		if ps == nil {
			writeError(ctx, w, http.StatusServiceUnavailable, codePhotoStoreUnavailable, msgPhotoStoreUnavailable)
			return
		}
		inspection, ok := pathID(w, r, "clientUUID")
		if !ok {
			return
		}
		photo, ok := pathID(w, r, "photoUUID")
		if !ok {
			return
		}
		q := r.URL.Query()
		vehicle, err := requiredUUID(q, "vehicleId")
		if refuseInvalid(w, r, err) {
			return
		}
		position, err := requiredUUID(q, "positionId")
		if refuseInvalid(w, r, err) {
			return
		}
		capturedAt, err := requiredInstant(q, "capturedAt")
		if refuseInvalid(w, r, err) {
			return
		}

		if err := http.NewResponseController(w).SetReadDeadline(time.Now().Add(photoReadDeadline)); err != nil &&
			!errors.Is(err, http.ErrNotSupported) {
			slog.WarnContext(ctx, "setting the photograph's read deadline", "err", err)
		}
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxPhotoBytes))
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			writeError(ctx, w, http.StatusRequestEntityTooLarge, codePhotoTooLarge, msgPhotoTooLarge)
			return
		}
		if err != nil {
			writeError(ctx, w, http.StatusBadRequest, codeBadRequest, "body unreadable")
			return
		}
		if !bytes.HasPrefix(body, jpegStart) {
			writeError(ctx, w, http.StatusUnsupportedMediaType, codePhotoNotJPEG, msgPhotoNotJPEG)
			return
		}

		select {
		case slots <- struct{}{}:
		default:
			writeError(ctx, w, http.StatusServiceUnavailable, codePhotoStoreUnavailable, msgPhotoStoreUnavailable)
			return
		}
		defer func() { <-slots }()
		unbounded := ctx
		ctx, cancel := context.WithTimeout(ctx, photoTxBound)
		defer cancel()
		r = r.WithContext(ctx)
		var id uuid.UUID
		var created bool
		ok = withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.CaptureInspection); err != nil {
				return err
			}
			var name string
			if err := tx.QueryRow(ctx,
				`SELECT photo_id, storage_key, created FROM app.record_photo($1, $2, $3, $4, $5, $6)`,
				inspection, vehicle, position, photo, capturedAt, len(body)).Scan(&id, &name, &created); err != nil {
				return fmt.Errorf("recording photograph %s: %w", photo, err)
			}
			if !created {
				return nil
			}
			putCtx, cancel := context.WithTimeout(unbounded, photoPutTimeout)
			defer cancel()
			already, size, err := ps.Put(putCtx, name, body)
			if err != nil {
				slog.WarnContext(ctx, "writing a photograph to the store", "photo", id, "err", err)
				return refusalError{refusal{status: http.StatusServiceUnavailable, code: codePhotoStoreUnavailable, message: msgPhotoStoreUnavailable}}
			}
			if already && size != int64(len(body)) {
				return refusalError{refusal{status: http.StatusConflict, code: codePhotoTaken, message: msgPhotoTaken}}
			}
			return nil
		})
		if !ok {
			return
		}
		status := http.StatusOK
		if created {
			status = http.StatusCreated
		}
		writeStatus(ctx, w, status, struct {
			PhotoID uuid.UUID `json:"photoId"`
		}{id})
	}
}

func readPhoto(s *store.Store, ps PhotoStore) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		if ps == nil {
			writeError(ctx, w, http.StatusServiceUnavailable, codePhotoStoreUnavailable, msgPhotoStoreUnavailable)
			return
		}
		id, ok := pathID(w, r, "photoID")
		if !ok {
			return
		}
		txCtx, cancel := context.WithTimeout(ctx, requestBound)
		defer cancel()
		var name string
		ok = withActor(w, r.WithContext(txCtx), s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.ViewFleet); err != nil {
				return err
			}
			err := tx.QueryRow(txCtx, `
				SELECT p.storage_key
				  FROM app.photo p
				  JOIN app.reading r ON r.tenant_id = p.tenant_id AND r.id = p.reading_id
				 WHERE p.id = $2`+unitScope(a, "r.vehicle_id"), nil, id).Scan(&name)
			if errors.Is(err, pgx.ErrNoRows) {
				return refusalError{refusal{status: http.StatusNotFound, code: codeNotFound, message: "no such photograph in this fleet"}}
			}
			if err != nil {
				return fmt.Errorf("loading photograph %s: %w", id, err)
			}
			return nil
		})
		if !ok {
			return
		}

		rc, size, err := ps.Get(ctx, name)
		if errors.Is(err, photostore.ErrNotFound) {
			slog.ErrorContext(ctx, "photograph's blob is missing", "photo", id)
			writeError(ctx, w, http.StatusInternalServerError, codeInternal, msgInternal)
			return
		}
		if err != nil {
			slog.WarnContext(ctx, "reading a photograph from the store", "photo", id, "err", err)
			writeError(ctx, w, http.StatusServiceUnavailable, codePhotoStoreUnavailable, msgPhotoStoreUnavailable)
			return
		}
		defer func() { _ = rc.Close() }()
		h := w.Header()
		h.Set("Content-Type", "image/jpeg")
		if size >= 0 {
			h.Set("Content-Length", strconv.FormatInt(size, 10))
		}
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Cache-Control", "private, no-store")
		w.WriteHeader(http.StatusOK)
		if _, err := io.Copy(w, rc); err != nil {
			slog.WarnContext(ctx, "streaming a photograph", "photo", id, "err", err)
		}
	}
}

func photoAskedSQL(inspectionCol, readingCol string) string {
	return `EXISTS (SELECT 1 FROM app.inspection_warning pw WHERE pw.inspection_id = ` + inspectionCol +
		` AND pw.reading_id = ` + readingCol + ` AND pw.warning_code = 'FR-INS-039')`
}
