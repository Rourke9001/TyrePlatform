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

type memStore struct {
	mu            sync.Mutex
	blobs         map[string][]byte
	puts          []string
	failPut       bool
	panics        bool
	lengthUnknown bool
	releasePut    chan struct{}
	entered       chan struct{}
}

func newMemStore() *memStore { return &memStore{blobs: map[string][]byte{}} }

func (m *memStore) PutIfAbsent(ctx context.Context, name string, body []byte) (alreadyThere bool, size int64, err error) {
	if m.entered != nil {
		m.entered <- struct{}{}
	}
	if m.releasePut != nil {
		select {
		case <-m.releasePut:
		case <-ctx.Done():
			return false, 0, ctx.Err()
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.puts = append(m.puts, name)
	if m.panics {
		panic("the store panicked")
	}
	if m.failPut {
		return false, 0, errors.New("the store is down")
	}
	if b, ok := m.blobs[name]; ok {
		return true, int64(len(b)), nil
	}
	m.blobs[name] = slices.Clone(body)
	return false, int64(len(body)), nil
}

func (m *memStore) Get(_ context.Context, name string) (body io.ReadCloser, size int64, err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	b, ok := m.blobs[name]
	if !ok {
		return nil, 0, fmt.Errorf("photograph %s: %w", name, photostore.ErrBytesMissing)
	}
	if m.lengthUnknown {
		return io.NopCloser(bytes.NewReader(b)), photostore.UnknownLength, nil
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

func jpeg(n int) []byte {
	b := make([]byte, n)
	copy(b, []byte{0xFF, 0xD8, 0xFF, 0xE0})
	for i := 4; i < n; i++ {
		b[i] = byte(i)
	}
	return b
}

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

func TestPhotoUploadsDoNotStarveTheSubmit(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantPhotoRig(t, ctx, admin, "photo-starve")
	other := plantDepotFixture(t, ctx, admin, "photo-starve-submit")
	controller := plantUser(t, ctx, admin, other.Tenant, auth.RoleController)
	ms := newMemStore()
	ms.releasePut = make(chan struct{})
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

	close(ms.releasePut)
	for range cells {
		require.Equal(t, http.StatusCreated, <-results)
	}
}

func TestPhotoUploadPanicReleasesItsSlot(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantPhotoRig(t, ctx, admin, "photo-panic")
	ms := newMemStore()
	h := httpapi.New(s, httpapi.HeaderActorResolver{}, httpapi.WithPhotoStore(ms))

	captureLog(t)
	ms.mu.Lock()
	ms.panics = true
	ms.mu.Unlock()
	for range 3 {
		requireRefusal(t, putPhoto(t, h, f, f.Driver, uuid.New(), f.Horse, f.LeftPos, jpeg(16)),
			http.StatusInternalServerError, "internal")
	}
	ms.mu.Lock()
	ms.panics = false
	ms.mu.Unlock()

	photo := uuid.New()
	rec := putPhoto(t, h, f, f.Driver, photo, f.Horse, f.LeftPos, jpeg(16))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	require.Equal(t, 1, photoRows(t, ctx, admin, f.Tenant, photo))
}

func TestPhotoUploadRefusals(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantPhotoRig(t, ctx, admin, "photo-refuse")
	g := plantPhotoRig(t, ctx, admin, "photo-refuse-other")
	h := httpapi.New(s, httpapi.HeaderActorResolver{}, httpapi.WithPhotoStore(newMemStore()))
	otherDriver := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	technician := plantUser(t, ctx, admin, f.Tenant, auth.RoleTechnician)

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
	t.Run("a third photograph of a reading that may have two", func(t *testing.T) {
		for range 2 {
			rec := putPhoto(t, h, f, f.Driver, uuid.New(), f.Trailer, f.RightPos, jpeg(16))
			require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
		}
		third := uuid.New()
		requireRefusal(t, putPhoto(t, h, f, f.Driver, third, f.Trailer, f.RightPos, jpeg(16)),
			http.StatusUnprocessableEntity, "TY034")
		require.Equal(t, 0, photoRows(t, ctx, admin, f.Tenant, third))
	})
	t.Run("the same id on another reading", func(t *testing.T) {
		taken := uuid.New()
		require.Equal(t, http.StatusCreated, putPhoto(t, h, f, f.Driver, taken, f.Horse, f.LeftPos, jpeg(16)).Code)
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

	c := captureRequestLog(t)
	photo := uuid.New()
	requireRefusal(t, putPhoto(t, h, f, f.Driver, photo, f.Horse, f.LeftPos, jpeg(16)),
		http.StatusServiceUnavailable, "photo_store_unavailable")
	require.Equal(t, 0, photoRows(t, ctx, admin, f.Tenant, photo))
	stored := linesNamed(logLines(t, c), "writing a photograph to the store")
	require.Len(t, stored, 1, c.String())
	require.Equal(t, "WARN", stored[0]["level"])
	for _, l := range logLines(t, c) {
		require.NotEqual(t, "ERROR", l["level"], c.String())
	}

	ms.setFailPut(false)
	rec := putPhoto(t, h, f, f.Driver, photo, f.Horse, f.LeftPos, jpeg(16))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
}

func TestPhotoUploadWhoseClientLeftLogsNoError(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantPhotoRig(t, ctx, admin, "photo-left")
	ms := newMemStore()
	ms.releasePut = make(chan struct{})
	ms.entered = make(chan struct{}, 1)
	h := httpapi.New(s, httpapi.HeaderActorResolver{}, httpapi.WithPhotoStore(ms))

	c := captureRequestLog(t)
	gone, cancel := context.WithCancel(ctx)
	defer cancel()
	go func() {
		<-ms.entered
		cancel()
	}()
	photo := uuid.New()
	r := httptest.NewRequest(http.MethodPut,
		photoPath(f.Client, photo, f.Horse, f.LeftPos, "2026-12-07T08:00:00Z"),
		bytes.NewReader(jpeg(16))).WithContext(gone)
	r.Header.Set("X-Tenant-ID", f.Tenant.String())
	r.Header.Set("X-User-ID", f.Driver.String())
	h.ServeHTTP(httptest.NewRecorder(), r)

	for _, l := range logLines(t, c) {
		require.NotEqual(t, "ERROR", l["level"], c.String())
	}
	require.Len(t, linesNamed(logLines(t, c), "writing a photograph to the store"), 1, c.String())
	require.Equal(t, 0, photoRows(t, ctx, admin, f.Tenant, photo))
}

func TestPhotoUploadTheDatabaseStallsOnIsAnAlertingFailure(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantPhotoRig(t, ctx, admin, "photo-stall")
	h := httpapi.New(s, httpapi.HeaderActorResolver{}, httpapi.WithPhotoStore(newMemStore()),
		httpapi.WithPhotoTxBound(300*time.Millisecond))

	hold, err := admin.Begin(ctx)
	require.NoError(t, err)
	defer hold.Rollback(ctx)
	tag, err := hold.Exec(ctx, `SELECT 1 FROM app.reading
		 WHERE inspection_id = $1 AND vehicle_id = $2 AND position_id = $3 FOR UPDATE`,
		f.Inspection, f.Horse, f.LeftPos)
	require.NoError(t, err)
	require.Equal(t, int64(1), tag.RowsAffected())

	c := captureRequestLog(t)
	phone, cancel := context.WithCancel(ctx)
	defer time.AfterFunc(5*time.Second, cancel).Stop()
	photo := uuid.New()
	r := httptest.NewRequest(http.MethodPut,
		photoPath(f.Client, photo, f.Horse, f.LeftPos, "2026-12-07T08:00:00Z"),
		bytes.NewReader(jpeg(16))).WithContext(phone)
	r.Header.Set("X-Tenant-ID", f.Tenant.String())
	r.Header.Set("X-User-ID", f.Driver.String())
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, r)
	require.NoError(t, hold.Rollback(ctx))

	require.Equal(t, http.StatusInternalServerError, rec.Code, rec.Body.String())
	require.NoError(t, phone.Err(), "the server answered before the phone gave up")
	failed := linesNamed(logLines(t, c), "actor transaction failed")
	require.Len(t, failed, 1, c.String())
	require.Equal(t, "ERROR", failed[0]["level"])
	require.Equal(t, 0, photoRows(t, ctx, admin, f.Tenant, photo))
}

func TestPhotoUploadADatabaseSlowOnIsNotFiledAsAStoreFailure(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantPhotoRig(t, ctx, admin, "photo-slowdb")
	ms := newMemStore()
	ms.entered = make(chan struct{}, 1)
	ms.releasePut = make(chan struct{})
	go func() {
		<-ms.entered
		time.Sleep(400 * time.Millisecond)
		close(ms.releasePut)
	}()
	h := httpapi.New(s, httpapi.HeaderActorResolver{}, httpapi.WithPhotoStore(ms), httpapi.WithPhotoTxBound(600*time.Millisecond))

	hold, err := admin.Begin(ctx)
	require.NoError(t, err)
	_, err = hold.Exec(ctx, `SELECT 1 FROM app.reading
		 WHERE inspection_id = $1 AND vehicle_id = $2 AND position_id = $3 FOR UPDATE`,
		f.Inspection, f.Horse, f.LeftPos)
	require.NoError(t, err)
	released := make(chan error, 1)
	time.AfterFunc(400*time.Millisecond, func() { released <- hold.Rollback(ctx) })

	c := captureRequestLog(t)
	photo := uuid.New()
	rec := putPhoto(t, h, f, f.Driver, photo, f.Horse, f.LeftPos, jpeg(16))
	require.NoError(t, <-released)

	require.Empty(t, linesNamed(logLines(t, c), "writing a photograph to the store"), c.String())
	require.Equal(t, 1, ms.putCount())
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	require.Equal(t, 1, photoRows(t, ctx, admin, f.Tenant, photo))
}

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

type slowGetStore struct {
	*memStore
	pause time.Duration
}

func (s slowGetStore) Get(ctx context.Context, name string) (io.ReadCloser, int64, error) {
	rc, size, err := s.memStore.Get(ctx, name)
	if err != nil {
		return nil, 0, err
	}
	return &waitingReader{ctx: ctx, rc: rc, pause: s.pause}, size, nil
}

type waitingReader struct {
	ctx    context.Context
	rc     io.ReadCloser
	pause  time.Duration
	waited bool
}

func (w *waitingReader) Read(p []byte) (int, error) {
	if !w.waited {
		w.waited = true
		select {
		case <-time.After(w.pause):
		case <-w.ctx.Done():
			return 0, w.ctx.Err()
		}
	}
	if err := w.ctx.Err(); err != nil {
		return 0, err
	}
	return w.rc.Read(p)
}

func (w *waitingReader) Close() error { return w.rc.Close() }

func TestPhotoReadOutlastingTheBoundIsStreamedWhole(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantPhotoRig(t, ctx, admin, "photo-slowread")
	ms := slowGetStore{memStore: newMemStore(), pause: 600 * time.Millisecond}
	h := httpapi.New(s, httpapi.HeaderActorResolver{}, httpapi.WithPhotoStore(ms), httpapi.WithRequestBound(300*time.Millisecond))
	id := uploadedPhoto(t, h, f, f.Horse, f.LeftPos, jpeg(80))

	c := captureRequestLog(t)
	rec := get(t, h, "/api/photos/"+id.String(), f.Tenant.String(), f.Controller.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Empty(t, linesNamed(logLines(t, c), "streaming a photograph"), c.String())
	require.Equal(t, jpeg(80), rec.Body.Bytes())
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

func TestPhotoReadOfAnUnknownLengthSendsNoLength(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantPhotoRig(t, ctx, admin, "photo-read-nolen")
	ms := newMemStore()
	h := httpapi.New(s, httpapi.HeaderActorResolver{}, httpapi.WithPhotoStore(ms))
	id := uploadedPhoto(t, h, f, f.Horse, f.LeftPos, jpeg(80))
	ms.mu.Lock()
	ms.lengthUnknown = true
	ms.mu.Unlock()

	rec := get(t, h, "/api/photos/"+id.String(), f.Tenant.String(), f.Controller.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Equal(t, jpeg(80), rec.Body.Bytes())
	require.Empty(t, rec.Header().Values("Content-Length"))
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
	require.Len(t, lines, 2, buf.String())
	var blob, request []map[string]any
	for _, l := range lines {
		switch l["msg"] {
		case "photograph's blob is missing":
			blob = append(blob, l)
		case "request":
			request = append(request, l)
		}
	}
	require.Len(t, blob, 1, buf.String())
	require.Equal(t, id.String(), blob[0]["photo"])
	require.Len(t, request, 1, buf.String())
	require.Equal(t, float64(http.StatusInternalServerError), request[0]["status"])
}

type photoRefBody struct {
	ID         uuid.UUID `json:"id"`
	CapturedAt string    `json:"capturedAt"`
	SizeBytes  int       `json:"sizeBytes"`
}

func readingPhotos(t *testing.T, h http.Handler, unit, insp, tenant, user uuid.UUID) map[uuid.UUID]json.RawMessage {
	t.Helper()
	rec := get(t, h, fmt.Sprintf("/api/vehicles/%s/inspections/%s", unit, insp), tenant.String(), user.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var body struct {
		Readings []struct {
			ReadingID uuid.UUID       `json:"readingId"`
			Photos    json.RawMessage `json:"photos"`
		} `json:"readings"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
	out := map[uuid.UUID]json.RawMessage{}
	for _, r := range body.Readings {
		out[r.ReadingID] = r.Photos
	}
	return out
}

func readingOf(t *testing.T, ctx context.Context, admin *pgx.Conn, insp, vehicle, pos uuid.UUID) uuid.UUID {
	t.Helper()
	var id uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT id FROM app.reading WHERE inspection_id = $1 AND vehicle_id = $2 AND position_id = $3`,
		insp, vehicle, pos).Scan(&id))
	return id
}

func TestInspectionReadCarriesPhotos(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantPhotoRig(t, ctx, admin, "photo-insp-read")
	h := httpapi.New(s, httpapi.HeaderActorResolver{}, httpapi.WithPhotoStore(newMemStore()))
	h1 := uploadedPhoto(t, h, f, f.Horse, f.LeftPos, jpeg(16))
	h2 := uploadedPhoto(t, h, f, f.Horse, f.LeftPos, jpeg(24))
	t1 := uploadedPhoto(t, h, f, f.Trailer, f.LeftPos, jpeg(32))

	photosOf := func(t *testing.T, unit, pos uuid.UUID) []photoRefBody {
		t.Helper()
		raw := readingPhotos(t, h, unit, f.Inspection, f.Tenant, f.Controller)[readingOf(t, ctx, admin, f.Inspection, unit, pos)]
		var got []photoRefBody
		require.NoError(t, json.Unmarshal(raw, &got))
		require.NotNil(t, got, "a reading with no photograph sends [], not null")
		return got
	}

	t.Run("a reading with two carries both", func(t *testing.T) {
		ids := []uuid.UUID{}
		for _, p := range photosOf(t, f.Horse, f.LeftPos) {
			ids = append(ids, p.ID)
			require.NotEmpty(t, p.CapturedAt)
		}
		require.ElementsMatch(t, []uuid.UUID{h1, h2}, ids)
	})
	t.Run("the trailer's page carries the trailer's own", func(t *testing.T) {
		got := photosOf(t, f.Trailer, f.LeftPos)
		require.Len(t, got, 1)
		require.Equal(t, t1, got[0].ID)
		require.Equal(t, 32, got[0].SizeBytes)
	})
	t.Run("a reading with none carries an empty list", func(t *testing.T) {
		require.Empty(t, photosOf(t, f.Trailer, f.RightPos))
	})
}

func TestExceptionReadCarriesPhotosFromBothInspections(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantDepotFixture(t, ctx, admin, "photo-exc-read")
	ms := newMemStore()
	h := httpapi.New(s, httpapi.HeaderActorResolver{}, httpapi.WithPhotoStore(ms))
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	driver := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)

	var config, pos1, pos2 uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT v.configuration_id, p.id FROM app.vehicle v JOIN app.position p ON p.configuration_id = v.configuration_id
		  WHERE v.id = $1 AND p.code = '1'`, f.VehicleA).Scan(&config, &pos1))
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.position (tenant_id, configuration_id, code, sequence, axle_number, axle_class, side, slot, is_spare)
		 VALUES ($1, $2, '2', 2, 1, 'STEER'::app.axle_class, 'RIGHT'::app.side, 'SINGLE'::app.fitment_slot, false)
		 RETURNING id`, f.Tenant, config).Scan(&pos2))

	sheet := func(ago time.Duration, extra bool) uuid.UUID {
		tx, err := admin.Begin(ctx)
		require.NoError(t, err)
		defer tx.Rollback(ctx)
		insp := plantSheet(t, ctx, tx, f, driver, ago, 3.0)
		if extra {
			for _, c := range [][2]uuid.UUID{{f.VehicleA, pos2}, {f.VehicleB, pos1}} {
				_, err := tx.Exec(ctx,
					`INSERT INTO app.reading (tenant_id, inspection_id, vehicle_id, position_id, pressure_kpa)
					 VALUES ($1, $2, $3, $4, 800)`, f.Tenant, insp, c[0], c[1])
				require.NoError(t, err)
			}
		}
		require.NoError(t, tx.Commit(ctx))
		httpapi.RunExceptionPassLoggingFailure(ctx, s, f.Tenant)
		return insp
	}
	between := sheet(2*time.Hour, false)
	latest := sheet(time.Hour, true)

	rec := latestRecordOf(t, ctx, admin, f.Tenant, f.TyreA, "FR-EXC-020")
	require.Equal(t, latest, rec.Inspection)
	require.NotEqual(t, latest, rec.RaisedInspection)
	require.NotEqual(t, between, rec.RaisedInspection)

	upload := func(insp, vehicle, pos uuid.UUID) uuid.UUID {
		var cli, user uuid.UUID
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT client_uuid, user_id FROM app.inspection WHERE id = $1`, insp).Scan(&cli, &user))
		r := putRaw(t, h, photoPath(cli, uuid.New(), vehicle, pos, "2026-12-07T08:00:00Z"), f.Tenant, user, jpeg(16))
		require.Equal(t, http.StatusCreated, r.Code, r.Body.String())
		return photoIDOf(t, r)
	}
	raised := upload(rec.RaisedInspection, f.VehicleA, pos1)
	last := upload(latest, f.VehicleA, pos1)
	leftOut := map[string]uuid.UUID{
		"an inspection between the two":     upload(between, f.VehicleA, pos1),
		"another position of the unit":      upload(latest, f.VehicleA, pos2),
		"the same position of another unit": upload(latest, f.VehicleB, pos1),
	}

	got := get(t, h, "/api/exceptions/"+rec.ID.String(), f.Tenant.String(), controller.String())
	require.Equal(t, http.StatusOK, got.Code, got.Body.String())
	var body struct {
		Photos []struct {
			ID           uuid.UUID `json:"id"`
			CapturedAt   string    `json:"capturedAt"`
			SizeBytes    int       `json:"sizeBytes"`
			InspectionID uuid.UUID `json:"inspectionId"`
			InspectionAt string    `json:"inspectionAt"`
			PositionCode string    `json:"positionCode"`
		} `json:"photos"`
	}
	require.NoError(t, json.Unmarshal(got.Body.Bytes(), &body))
	t.Run("the raising inspection's photograph comes first, then the latest's", func(t *testing.T) {
		require.Len(t, body.Photos, 2, got.Body.String())
		require.Equal(t, raised, body.Photos[0].ID)
		require.Equal(t, rec.RaisedInspection, body.Photos[0].InspectionID)
		require.Equal(t, last, body.Photos[1].ID)
		require.Equal(t, latest, body.Photos[1].InspectionID)
		for _, p := range body.Photos {
			require.Equal(t, "1", p.PositionCode)
			require.NotEmpty(t, p.InspectionAt)
			require.Equal(t, 16, p.SizeBytes)
		}
	})
	for of, photo := range leftOut {
		t.Run("a photograph of "+of+" is left out", func(t *testing.T) {
			for _, p := range body.Photos {
				require.NotEqual(t, photo, p.ID)
			}
		})
	}
}

func TestCaptureContextCarriesThePhotoSettings(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	for _, tc := range []struct {
		name  string
		plant map[string]string
		want  map[string]any
	}{
		{"not set", map[string]string{
			"photo_requirement": "null", "photo_max_per_position": "null",
			"photo_max_dimension_px": "null", "photo_jpeg_quality_pct": "null",
		}, map[string]any{"photoRequirement": nil, "photoMaxPerPosition": nil, "photoMaxDimensionPx": nil, "photoJpegQualityPct": nil}},
		{"planted", map[string]string{
			"photo_requirement": `"mandatory"`, "photo_max_per_position": "3",
			"photo_max_dimension_px": "1200", "photo_jpeg_quality_pct": "60",
		}, map[string]any{"photoRequirement": "mandatory", "photoMaxPerPosition": 3.0, "photoMaxDimensionPx": 1200.0, "photoJpegQualityPct": 60.0}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := plantCaptureFixture(t, ctx, admin, "photo-capture-"+strings.ReplaceAll(tc.name, " ", "-"))
			plantSettings(t, ctx, admin, f.Tenant, tc.plant)
			user := plantUser(t, ctx, admin, f.Tenant, auth.RoleOrgAdmin)
			rec := get(t, h, "/api/capture/vehicles/"+f.Horse.String(), f.Tenant.String(), user.String())
			require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
			var body struct {
				Config map[string]any `json:"config"`
			}
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
			for k, v := range tc.want {
				require.Contains(t, body.Config, k)
				require.Equal(t, v, body.Config[k], k)
			}
		})
	}
}

func TestFleetSettingsCarriesThePhotoSettings(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	for _, tc := range []struct {
		name  string
		plant map[string]string
		want  string
	}{
		{"not set", map[string]string{"photo_requirement": "null", "photo_max_per_position": "null"},
			`{"requirement":null,"maxPerPosition":null}`},
		{"planted", map[string]string{"photo_requirement": `"on_exception"`, "photo_max_per_position": "1"},
			`{"requirement":"on_exception","maxPerPosition":1}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			tenantID, _ := plantTenant(t, ctx, admin, "photo-settings-"+strings.ReplaceAll(tc.name, " ", "-"))
			plantSettings(t, ctx, admin, tenantID, tc.plant)
			controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
			rec := get(t, h, "/api/fleet-settings", tenantID.String(), controller.String())
			require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
			var body struct {
				Photos json.RawMessage `json:"photos"`
			}
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body))
			require.JSONEq(t, tc.want, string(body.Photos))
		})
	}
}
