package httpapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/httpapi"
	"tyreplatform/api/internal/photostore"
)

// memStore is the photograph store in memory. hold, when set, makes each Put
// wait after signalling entered, so a test can keep uploads inside their
// transactions.
type memStore struct {
	mu      sync.Mutex
	blobs   map[string][]byte
	puts    []string
	failPut bool
	hold    chan struct{}
	entered chan struct{}
}

func newMemStore() *memStore { return &memStore{blobs: map[string][]byte{}} }

func (m *memStore) Put(ctx context.Context, name string, body []byte) (bool, int64, error) {
	if m.entered != nil {
		m.entered <- struct{}{}
	}
	if m.hold != nil {
		select {
		case <-m.hold:
		case <-ctx.Done():
			return false, 0, ctx.Err()
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.puts = append(m.puts, name)
	if m.failPut {
		return false, 0, errors.New("the store is down")
	}
	if b, ok := m.blobs[name]; ok {
		return true, int64(len(b)), nil
	}
	m.blobs[name] = slices.Clone(body)
	return false, int64(len(body)), nil
}

func (m *memStore) Get(_ context.Context, name string) (io.ReadCloser, int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	b, ok := m.blobs[name]
	if !ok {
		return nil, 0, fmt.Errorf("photograph %s: %w", name, photostore.ErrNotFound)
	}
	return io.NopCloser(bytes.NewReader(b)), int64(len(b)), nil
}

func (m *memStore) setFailPut(v bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.failPut = v
}

func (m *memStore) putCount() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return len(m.puts)
}

func (m *memStore) seed(name string, b []byte) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.blobs[name] = b
}

func (m *memStore) drop(name string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.blobs, name)
}

func (m *memStore) blob(name string) []byte {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.blobs[name]
}

// jpeg is a body whose leading bytes are a JPEG's start of image.
func jpeg(n int) []byte {
	b := make([]byte, n)
	copy(b, []byte{0xFF, 0xD8, 0xFF, 0xE0})
	for i := 4; i < n; i++ {
		b[i] = byte(i)
	}
	return b
}

// photoRig is a rig inspection with its client uuid and the three readings
// plantRigInspection plants, each named by its unit and position.
type photoRig struct {
	twoDepotRig
	Inspection, Client uuid.UUID
}

func plantPhotoRig(t *testing.T, ctx context.Context, admin *pgx.Conn, label string) photoRig {
	t.Helper()
	f := plantTwoDepotRig(t, ctx, admin, label)
	insp := plantRigInspection(t, ctx, admin, f, time.Now().Add(-time.Hour), false)
	var cli uuid.UUID
	require.NoError(t, admin.QueryRow(ctx, `SELECT client_uuid FROM app.inspection WHERE id = $1`, insp).Scan(&cli))
	return photoRig{twoDepotRig: f, Inspection: insp, Client: cli}
}

func photoPath(inspCli, photo, vehicle, pos uuid.UUID, captured string) string {
	q := url.Values{}
	if vehicle != uuid.Nil {
		q.Set("vehicleId", vehicle.String())
	}
	if pos != uuid.Nil {
		q.Set("positionId", pos.String())
	}
	if captured != "" {
		q.Set("capturedAt", captured)
	}
	return fmt.Sprintf("/api/inspections/%s/photos/%s?%s", inspCli, photo, q.Encode())
}

func putRaw(t *testing.T, h http.Handler, path string, tenant, user uuid.UUID, body []byte) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodPut, path, bytes.NewReader(body))
	req.Header.Set("X-Tenant-ID", tenant.String())
	req.Header.Set("X-User-ID", user.String())
	req.Header.Set("Content-Type", "image/jpeg")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func putPhoto(t *testing.T, h http.Handler, f photoRig, user, photo, vehicle, pos uuid.UUID, body []byte) *httptest.ResponseRecorder {
	t.Helper()
	return putRaw(t, h, photoPath(f.Client, photo, vehicle, pos, "2026-12-07T08:00:00Z"), f.Tenant, user, body)
}

func photoIDOf(t *testing.T, rec *httptest.ResponseRecorder) uuid.UUID {
	t.Helper()
	var body struct {
		PhotoID uuid.UUID `json:"photoId"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body), rec.Body.String())
	require.NotEqual(t, uuid.Nil, body.PhotoID)
	return body.PhotoID
}

func photoRows(t *testing.T, ctx context.Context, admin *pgx.Conn, tenant, photo uuid.UUID) int {
	t.Helper()
	var n int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.photo WHERE tenant_id = $1 AND client_uuid = $2`, tenant, photo).Scan(&n))
	return n
}

func requireRefusal(t *testing.T, rec *httptest.ResponseRecorder, status int, code string) {
	t.Helper()
	require.Equal(t, status, rec.Code, rec.Body.String())
	var body struct {
		Code string `json:"code"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body), rec.Body.String())
	require.Equal(t, code, body.Code, rec.Body.String())
}

func TestPhotoUploadCreatesThenReplays(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantPhotoRig(t, ctx, admin, "photo-replay")
	ms := newMemStore()
	h := httpapi.New(s, httpapi.HeaderActorResolver{}, httpapi.WithPhotoStore(ms))

	photo := uuid.New()
	first := putPhoto(t, h, f, f.Driver, photo, f.Horse, f.LeftPos, jpeg(64))
	require.Equal(t, http.StatusCreated, first.Code, first.Body.String())
	again := putPhoto(t, h, f, f.Driver, photo, f.Horse, f.LeftPos, jpeg(64))
	require.Equal(t, http.StatusOK, again.Code, again.Body.String())
	require.Equal(t, photoIDOf(t, first), photoIDOf(t, again))
	require.Equal(t, 1, ms.putCount(), "a replay writes nothing")
	require.Equal(t, jpeg(64), ms.blob(fmt.Sprintf("%s/%s/%s.jpg", f.Tenant, f.Inspection, photo)))
}

// Review focus 1: the phone sends the cell's own unit (FR-INS-061).
func TestPhotoUploadFindsATrailerReading(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantPhotoRig(t, ctx, admin, "photo-trailer")
	h := httpapi.New(s, httpapi.HeaderActorResolver{}, httpapi.WithPhotoStore(newMemStore()))

	photo := uuid.New()
	rec := putPhoto(t, h, f, f.Driver, photo, f.Trailer, f.LeftPos, jpeg(32))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	var unit uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT r.vehicle_id FROM app.photo p JOIN app.reading r ON r.tenant_id = p.tenant_id AND r.id = p.reading_id
		  WHERE p.tenant_id = $1 AND p.client_uuid = $2`, f.Tenant, photo).Scan(&unit))
	require.Equal(t, f.Trailer, unit)
}

// D4's rider: three uploads a replica inside the store write at most, a
// fourth answered at once, and a submit not held up by them (FR-OFF-018).
func TestPhotoUploadsDoNotStarveTheSubmit(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantPhotoRig(t, ctx, admin, "photo-starve")
	other := plantDepotFixture(t, ctx, admin, "photo-starve-submit")
	controller := plantUser(t, ctx, admin, other.Tenant, auth.RoleController)
	ms := newMemStore()
	ms.hold = make(chan struct{})
	ms.entered = make(chan struct{}, 3)
	h := httpapi.New(s, httpapi.HeaderActorResolver{}, httpapi.WithPhotoStore(ms))

	cells := [][2]uuid.UUID{{f.Horse, f.LeftPos}, {f.Trailer, f.LeftPos}, {f.Trailer, f.RightPos}}
	results := make(chan int, len(cells))
	for _, c := range cells {
		go func() {
			results <- putPhoto(t, h, f, f.Driver, uuid.New(), c[0], c[1], jpeg(16)).Code
		}()
	}
	for range cells {
		select {
		case <-ms.entered:
		case <-time.After(10 * time.Second):
			t.Fatal("three uploads did not reach the store")
		}
	}

	fourth := uuid.New()
	start := time.Now()
	rec := putPhoto(t, h, f, f.Driver, fourth, f.Horse, f.LeftPos, jpeg(16))
	require.Less(t, time.Since(start), time.Second)
	requireRefusal(t, rec, http.StatusServiceUnavailable, "photo_store_unavailable")
	require.Equal(t, 0, photoRows(t, ctx, admin, f.Tenant, fourth))

	sub := submitOnUnitA(t, ctx, admin, h, other, controller, false)
	require.Equal(t, http.StatusCreated, sub.Code, sub.Body.String())

	close(ms.hold)
	for range cells {
		require.Equal(t, http.StatusCreated, <-results)
	}
}

func TestPhotoUploadRefusals(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantPhotoRig(t, ctx, admin, "photo-refuse")
	g := plantPhotoRig(t, ctx, admin, "photo-refuse-other")
	h := httpapi.New(s, httpapi.HeaderActorResolver{}, httpapi.WithPhotoStore(newMemStore()))
	otherDriver := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	technician := plantUser(t, ctx, admin, f.Tenant, auth.RoleTechnician)

	// The trailer's right reading carries two before the limit case.
	for range 2 {
		rec := putPhoto(t, h, f, f.Driver, uuid.New(), f.Trailer, f.RightPos, jpeg(16))
		require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	}
	// One on the horse's reading, for the moved id.
	taken := uuid.New()
	rec := putPhoto(t, h, f, f.Driver, taken, f.Horse, f.LeftPos, jpeg(16))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())

	at := "2026-12-07T08:00:00Z"
	for _, tc := range []struct {
		name   string
		path   func(photo uuid.UUID) string
		user   uuid.UUID
		body   []byte
		status int
		code   string
	}{
		{"another fleet's inspection", func(p uuid.UUID) string { return photoPath(g.Client, p, f.Horse, f.LeftPos, at) }, f.Driver, jpeg(16), 404, "TY032"},
		{"an unknown inspection", func(p uuid.UUID) string { return photoPath(uuid.New(), p, f.Horse, f.LeftPos, at) }, f.Driver, jpeg(16), 404, "TY032"},
		{"another driver's inspection", func(p uuid.UUID) string { return photoPath(f.Client, p, f.Horse, f.LeftPos, at) }, otherDriver, jpeg(16), 404, "TY032"},
		{"a technician", func(p uuid.UUID) string { return photoPath(f.Client, p, f.Horse, f.LeftPos, at) }, technician, jpeg(16), 403, "forbidden"},
		{"past the limit", func(p uuid.UUID) string { return photoPath(f.Client, p, f.Trailer, f.RightPos, at) }, f.Driver, jpeg(16), 422, "TY034"},
		{"over the cap", func(p uuid.UUID) string { return photoPath(f.Client, p, f.Trailer, f.LeftPos, at) }, f.Driver, jpeg(1<<20 + 1), 413, "photo_too_large"},
		{"an empty body", func(p uuid.UUID) string { return photoPath(f.Client, p, f.Trailer, f.LeftPos, at) }, f.Driver, nil, 415, "photo_not_jpeg"},
		{"a GIF", func(p uuid.UUID) string { return photoPath(f.Client, p, f.Trailer, f.LeftPos, at) }, f.Driver, []byte("GIF89a....."), 415, "photo_not_jpeg"},
		{"no capturedAt", func(p uuid.UUID) string { return photoPath(f.Client, p, f.Trailer, f.LeftPos, "") }, f.Driver, jpeg(16), 422, "invalid_submission"},
		{"a capturedAt not RFC 3339", func(p uuid.UUID) string { return photoPath(f.Client, p, f.Trailer, f.LeftPos, "7 Dec 2026") }, f.Driver, jpeg(16), 422, "invalid_submission"},
		{"no vehicleId", func(p uuid.UUID) string { return photoPath(f.Client, p, uuid.Nil, f.LeftPos, at) }, f.Driver, jpeg(16), 422, "invalid_submission"},
		{"a malformed vehicleId", func(p uuid.UUID) string {
			return strings.Replace(photoPath(f.Client, p, f.Trailer, f.LeftPos, at), f.Trailer.String(), "not-a-uuid", 1)
		}, f.Driver, jpeg(16), 422, "invalid_submission"},
		{"a malformed path id", func(p uuid.UUID) string {
			return "/api/inspections/not-a-uuid/photos/" + p.String() + "?vehicleId=" + f.Trailer.String()
		}, f.Driver, jpeg(16), 400, "bad_request"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			photo := uuid.New()
			rec := putRaw(t, h, tc.path(photo), f.Tenant, tc.user, tc.body)
			requireRefusal(t, rec, tc.status, tc.code)
			require.Equal(t, 0, photoRows(t, ctx, admin, f.Tenant, photo))
		})
	}

	t.Run("a field's refusal names it", func(t *testing.T) {
		rec := putRaw(t, h, photoPath(f.Client, uuid.New(), uuid.Nil, f.LeftPos, at), f.Tenant, f.Driver, jpeg(16))
		require.Contains(t, rec.Body.String(), "vehicleId")
	})
	t.Run("the same id on another reading", func(t *testing.T) {
		rec := putPhoto(t, h, f, f.Driver, taken, f.Trailer, f.LeftPos, jpeg(16))
		requireRefusal(t, rec, http.StatusConflict, "TY033")
		require.Equal(t, 1, photoRows(t, ctx, admin, f.Tenant, taken))
	})
	t.Run("exactly the cap", func(t *testing.T) {
		rec := putPhoto(t, h, f, f.Driver, uuid.New(), f.Trailer, f.LeftPos, jpeg(1<<20))
		require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	})
}

func TestPhotoUploadStoreFailureLeavesNoRow(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantPhotoRig(t, ctx, admin, "photo-storefail")
	ms := newMemStore()
	ms.setFailPut(true)
	h := httpapi.New(s, httpapi.HeaderActorResolver{}, httpapi.WithPhotoStore(ms))

	photo := uuid.New()
	requireRefusal(t, putPhoto(t, h, f, f.Driver, photo, f.Horse, f.LeftPos, jpeg(16)),
		http.StatusServiceUnavailable, "photo_store_unavailable")
	require.Equal(t, 0, photoRows(t, ctx, admin, f.Tenant, photo))

	ms.setFailPut(false)
	rec := putPhoto(t, h, f, f.Driver, photo, f.Horse, f.LeftPos, jpeg(16))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
}

// A commit that failed after its blob was written leaves the blob; the
// phone's retry lands on the same name and completes the row (spec,
// Approaches A).
func TestPhotoUploadCompletesABlobLeftByAFailedCommit(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantPhotoRig(t, ctx, admin, "photo-leftblob")
	ms := newMemStore()
	h := httpapi.New(s, httpapi.HeaderActorResolver{}, httpapi.WithPhotoStore(ms))

	photo := uuid.New()
	name := fmt.Sprintf("%s/%s/%s.jpg", f.Tenant, f.Inspection, photo)
	ms.seed(name, jpeg(48))
	rec := putPhoto(t, h, f, f.Driver, photo, f.Horse, f.LeftPos, jpeg(48))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	require.Equal(t, 1, photoRows(t, ctx, admin, f.Tenant, photo))
	require.Equal(t, jpeg(48), ms.blob(name))
}

func TestPhotoUploadRefusesABlobOfAnotherLength(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantPhotoRig(t, ctx, admin, "photo-otherlen")
	ms := newMemStore()
	h := httpapi.New(s, httpapi.HeaderActorResolver{}, httpapi.WithPhotoStore(ms))

	photo := uuid.New()
	ms.seed(fmt.Sprintf("%s/%s/%s.jpg", f.Tenant, f.Inspection, photo), jpeg(10))
	requireRefusal(t, putPhoto(t, h, f, f.Driver, photo, f.Horse, f.LeftPos, jpeg(48)), http.StatusConflict, "TY033")
	require.Equal(t, 0, photoRows(t, ctx, admin, f.Tenant, photo))
}

func TestPhotoRoutesWithNoStoreAnswer503(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantPhotoRig(t, ctx, admin, "photo-nostore")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	requireRefusal(t, putPhoto(t, h, f, f.Driver, uuid.New(), f.Horse, f.LeftPos, jpeg(16)),
		http.StatusServiceUnavailable, "photo_store_unavailable")
	requireRefusal(t, get(t, h, "/api/photos/"+uuid.NewString(), f.Tenant.String(), f.Controller.String()),
		http.StatusServiceUnavailable, "photo_store_unavailable")
}

func TestPhotoRateLimitIsItsOwn(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantPhotoRig(t, ctx, admin, "photo-rate")
	h := httpapi.New(s, httpapi.HeaderActorResolver{}, httpapi.WithPhotoStore(newMemStore()))

	path := photoPath(f.Client, uuid.New(), f.Horse, f.LeftPos, "2026-12-07T08:00:00Z")
	for i := range 120 {
		rec := putRaw(t, h, path, f.Tenant, f.Controller, nil)
		require.Equal(t, http.StatusUnsupportedMediaType, rec.Code, "request %d: %s", i+1, rec.Body.String())
	}
	requireRefusal(t, putRaw(t, h, path, f.Tenant, f.Controller, nil), http.StatusTooManyRequests, "rate_limited")
	sub := post(t, h, "/api/inspections", f.Tenant.String(), f.Controller.String(), "{")
	require.NotEqual(t, http.StatusTooManyRequests, sub.Code, sub.Body.String())
}

func uploadedPhoto(t *testing.T, h http.Handler, f photoRig, vehicle, pos uuid.UUID, body []byte) uuid.UUID {
	t.Helper()
	rec := putPhoto(t, h, f, f.Driver, uuid.New(), vehicle, pos, body)
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	return photoIDOf(t, rec)
}

func TestPhotoReadStreamsTheBytes(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantPhotoRig(t, ctx, admin, "photo-read")
	h := httpapi.New(s, httpapi.HeaderActorResolver{}, httpapi.WithPhotoStore(newMemStore()))
	id := uploadedPhoto(t, h, f, f.Horse, f.LeftPos, jpeg(80))

	rec := get(t, h, "/api/photos/"+id.String(), f.Tenant.String(), f.Controller.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Equal(t, jpeg(80), rec.Body.Bytes())
	require.Equal(t, "image/jpeg", rec.Header().Get("Content-Type"))
	require.Equal(t, "80", rec.Header().Get("Content-Length"))
	require.Equal(t, "nosniff", rec.Header().Get("X-Content-Type-Options"))
	require.Equal(t, "private, no-store", rec.Header().Get("Cache-Control"))
}

func TestPhotoReadCrossTenantIsInvisible(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantPhotoRig(t, ctx, admin, "photo-xt")
	g := plantPhotoRig(t, ctx, admin, "photo-xt-other")
	h := httpapi.New(s, httpapi.HeaderActorResolver{}, httpapi.WithPhotoStore(newMemStore()))
	mine := uploadedPhoto(t, h, f, f.Horse, f.LeftPos, jpeg(16))
	theirs := uploadedPhoto(t, h, g, g.Horse, g.LeftPos, jpeg(16))

	unknown := get(t, h, "/api/photos/"+uuid.NewString(), f.Tenant.String(), f.Controller.String())
	require.Equal(t, http.StatusNotFound, unknown.Code, unknown.Body.String())
	for name, rec := range map[string]*httptest.ResponseRecorder{
		"another fleet's":    get(t, h, "/api/photos/"+theirs.String(), f.Tenant.String(), f.Controller.String()),
		"outside the depots": get(t, h, "/api/photos/"+mine.String(), f.Tenant.String(), f.OutsiderManager.String()),
	} {
		require.Equal(t, http.StatusNotFound, rec.Code, name)
		require.Equal(t, unknown.Body.String(), rec.Body.String(), name)
	}
}

func TestPhotoReadRefusesADriver(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantPhotoRig(t, ctx, admin, "photo-driver")
	h := httpapi.New(s, httpapi.HeaderActorResolver{}, httpapi.WithPhotoStore(newMemStore()))
	id := uploadedPhoto(t, h, f, f.Horse, f.LeftPos, jpeg(16))
	requireRefusal(t, get(t, h, "/api/photos/"+id.String(), f.Tenant.String(), f.Driver.String()),
		http.StatusForbidden, "forbidden")
}

// A row whose blob is gone is missing evidence, never "no such photograph"
// (spec D5).
func TestPhotoReadOfAMissingBlobIsALogged500(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantPhotoRig(t, ctx, admin, "photo-missing")
	ms := newMemStore()
	h := httpapi.New(s, httpapi.HeaderActorResolver{}, httpapi.WithPhotoStore(ms))
	photo := uuid.New()
	rec := putPhoto(t, h, f, f.Driver, photo, f.Horse, f.LeftPos, jpeg(16))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	id := photoIDOf(t, rec)
	ms.drop(fmt.Sprintf("%s/%s/%s.jpg", f.Tenant, f.Inspection, photo))

	buf := captureLog(t)
	requireRefusal(t, get(t, h, "/api/photos/"+id.String(), f.Tenant.String(), f.Controller.String()),
		http.StatusInternalServerError, "internal")
	lines := errorLines(t, buf)
	require.Len(t, lines, 1, buf.String())
	require.Equal(t, id.String(), lines[0]["photo"])
}
