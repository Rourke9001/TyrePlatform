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

// PhotoStore keeps photographs' bytes under names the database builds
// (ADR-0026). Put writes only where nothing is, and reports the stored length
// when something already is; Get streams, with a length of -1 when unknown.
type PhotoStore interface {
	Put(ctx context.Context, name string, body []byte) (alreadyThere bool, size int64, err error)
	Get(ctx context.Context, name string) (io.ReadCloser, int64, error)
}

// Transport limits, not tenant policy, as the submit's cap is (rule 5 does
// not reach them; Lead's call 11).
const (
	// Twice the photograph §5.4 sizes at about 400 KB, and the submit's cap.
	maxPhotoBytes = 1 << 20
	// 400 KB on a weak 3G uplink is a little over a minute; the phone gives
	// up at 120 seconds, so the server waits longer than it does.
	photoReadDeadline = 150 * time.Second
	// The store write holds a database connection, so it is bounded (D4's
	// rider).
	photoPutTimeout = 10 * time.Second
	// At most three uploads a replica hold a connection while the store is
	// written; the pool is seven (store.go), and the submit must keep the
	// rest (D4's rider, FR-OFF-018).
	photoUploadSlots = 3
)

// photoTxBound is the upload's requestBound, counted as that is from the
// body's arrival, which for a photograph may take a minute (NFR-OBS-003).
// Like requestBound it does not promise an answer inside the phone's 120
// seconds, and the phone holds the photograph until one comes (ADR-0026);
// a variable only so a test can shorten it.
var photoTxBound = 20 * time.Second

var jpegStart = []byte{0xFF, 0xD8, 0xFF}

// photoRefJSON names a photograph for a list; the bytes are fetched one at a
// time through readPhoto (spec D5).
type photoRefJSON struct {
	ID         uuid.UUID `json:"id"`
	CapturedAt string    `json:"capturedAt"`
	SizeBytes  int       `json:"sizeBytes"`
}

// requiredUUID and requiredInstant are uuidParam for a field the route
// cannot do without.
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

// uploadPhoto takes one photograph apart from its inspection (spec D4). The
// whole body is read before any transaction opens, so a slow upload never
// holds a connection while its bytes arrive.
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

		// The server sets only ReadHeaderTimeout, so the body gets a deadline
		// of its own; a recorder in tests does not support one.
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
		// By the bytes, never the Content-Type the client sent (spec D4).
		if !bytes.HasPrefix(body, jpegStart) {
			writeError(ctx, w, http.StatusUnsupportedMediaType, codePhotoNotJPEG, msgPhotoNotJPEG)
			return
		}

		// Taken without waiting, before withActor, so a waiting upload holds
		// no connection (D4's rider). Released in a defer, since
		// recoverPanics answers a panic and the server serves on, and a slot
		// it skipped would be gone for good.
		select {
		case slots <- struct{}{}:
		default:
			writeError(ctx, w, http.StatusServiceUnavailable, codePhotoStoreUnavailable, msgPhotoStoreUnavailable)
			return
		}
		defer func() { <-slots }()
		// Counted from here, not from the request's start (photoTxBound).
		unbounded := ctx
		ctx, cancel := context.WithTimeout(ctx, photoTxBound)
		defer cancel()
		r = r.WithContext(ctx)
		var id uuid.UUID
		var created bool
		ok = withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := require(a, auth.CaptureInspection); err != nil {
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
			// A store failure rolls the row back, so a row exists only once
			// its blob does (ADR-0026). Its budget is taken from outside
			// photoTxBound, so a slow database cannot spend it and be filed
			// as the store's failure, a 503 no alert counts (NFR-OBS-003).
			putCtx, cancel := context.WithTimeout(unbounded, photoPutTimeout)
			defer cancel()
			already, size, err := ps.Put(putCtx, name, body)
			if err != nil {
				// A dependency's failure, or a phone that gave up mid-upload,
				// answered 503 as the read path's is: not ours to alert on
				// (NFR-OBS-003).
				slog.WarnContext(ctx, "writing a photograph to the store", "photo", id, "err", err)
				return refusalError{refusal{status: http.StatusServiceUnavailable, code: codePhotoStoreUnavailable, message: msgPhotoStoreUnavailable}}
			}
			// The same length is a blob a failed commit left; another length
			// is another photograph under this id.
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

// readPhoto streams one photograph to the office (spec D5). The row is
// resolved under RLS and the actor's units, and the transaction closes
// before the bytes move.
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
		// requestBound covers the lookup alone; the bytes then move at the
		// client's pace, which is the client's to give up on (NFR-OBS-003).
		txCtx, cancel := context.WithTimeout(ctx, requestBound)
		defer cancel()
		var name string
		ok = withActor(w, r.WithContext(txCtx), s, func(tx pgx.Tx, a auth.Actor) error {
			if err := require(a, auth.ViewFleet); err != nil {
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
			// A row with no blob is missing evidence, never "no such
			// photograph" (spec D5).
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
		// Evidence behind a bearer token, perhaps on a shared office
		// computer (Lead's call 15).
		h.Set("Cache-Control", "private, no-store")
		w.WriteHeader(http.StatusOK)
		if _, err := io.Copy(w, rc); err != nil {
			slog.WarnContext(ctx, "streaming a photograph", "photo", id, "err", err)
		}
	}
}

// photoAskedSQL is "the phone asked for a photograph of this reading": an
// FR-INS-039 warning on it, recorded by the submit (spec D2, FR-INS-039).
// app.photo records the arrival. Both arguments must be qualified column
// references: a bare reading_id binds to pw's own column, and the test is
// then true of every reading the inspection asked for.
func photoAskedSQL(inspectionCol, readingCol string) string {
	return `EXISTS (SELECT 1 FROM app.inspection_warning pw WHERE pw.inspection_id = ` + inspectionCol +
		` AND pw.reading_id = ` + readingCol + ` AND pw.warning_code = 'FR-INS-039')`
}
