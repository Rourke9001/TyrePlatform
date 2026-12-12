package httpapi_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/bearer"
	"tyreplatform/api/internal/bearer/bearertest"
	"tyreplatform/api/internal/httpapi"
	"tyreplatform/api/internal/reqlog"
)

// logCapture is a log sink a handler's other goroutines may write to.
type logCapture struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (c *logCapture) Write(p []byte) (int, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.buf.Write(p)
}

func (c *logCapture) String() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.buf.String()
}

// captureRequestLog installs the production handler (reqlog.NewJSONLogger,
// as serve() does) as slog's default, so a test sees the request_id the
// deployed handler adds. Not parallel: the default is process-wide.
func captureRequestLog(t *testing.T) *logCapture {
	t.Helper()
	c := &logCapture{}
	prev := slog.Default()
	slog.SetDefault(reqlog.NewJSONLogger(c))
	t.Cleanup(func() { slog.SetDefault(prev) })
	return c
}

func logLines(t *testing.T, c *logCapture) []map[string]any {
	t.Helper()
	var out []map[string]any
	dec := json.NewDecoder(bytes.NewReader([]byte(c.String())))
	for dec.More() {
		var m map[string]any
		require.NoError(t, dec.Decode(&m))
		out = append(out, m)
	}
	return out
}

func linesNamed(lines []map[string]any, msg string) []map[string]any {
	var out []map[string]any
	for _, l := range lines {
		if l["msg"] == msg {
			out = append(out, l)
		}
	}
	return out
}

func theRequestLine(t *testing.T, c *logCapture) map[string]any {
	t.Helper()
	got := linesNamed(logLines(t, c), "request")
	require.Len(t, got, 1, c.String())
	return got[0]
}

func serve(h http.Handler, method, path string, headers map[string]string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, nil)
	for k, v := range headers {
		r.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, r)
	return rec
}

func identity(tenant, user uuid.UUID) map[string]string {
	return map[string]string{"X-Tenant-ID": tenant.String(), "X-User-ID": user.String()}
}

// Check 1.
func TestEachRequestLeavesOneLineWithItsRoutePattern(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenantWithVehicle(t, ctx, admin, "reqlog-line")
	var vehicleID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx, `SELECT id FROM app.vehicle WHERE tenant_id = $1`, tenantID).Scan(&vehicleID))
	userID := plantUser(t, ctx, admin, tenantID, auth.RoleOrgAdmin)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	send := func() (*httptest.ResponseRecorder, *logCapture) {
		c := captureRequestLog(t)
		hdr := identity(tenantID, userID)
		hdr["X-Request-Id"] = "caller-chosen-507"
		return serve(h, http.MethodGet, "/api/vehicles/"+vehicleID.String()+"?q=raw-query-507", hdr), c
	}

	rec, c := send()
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	line := theRequestLine(t, c)
	require.Equal(t, "INFO", line["level"])
	require.Equal(t, "GET", line["method"])
	require.Equal(t, "/api/vehicles/{vehicleID}", line["route"])
	require.Equal(t, float64(http.StatusOK), line["status"])
	ms, isNumber := line["duration_ms"].(float64)
	require.True(t, isNumber)
	require.GreaterOrEqual(t, ms, float64(0))
	require.Equal(t, math.Trunc(ms), ms)
	require.Equal(t, rec.Header().Get("X-Request-Id"), line["request_id"])
	_, err := uuid.Parse(rec.Header().Get("X-Request-Id"))
	require.NoError(t, err)
	require.Equal(t, tenantID.String(), line["tenant"])
	require.NotContains(t, c.String(), vehicleID.String())
	require.NotContains(t, c.String(), "raw-query-507")
	require.NotContains(t, c.String(), "caller-chosen-507")

	rec2, c2 := send()
	require.Equal(t, http.StatusOK, rec2.Code, rec2.Body.String())
	require.NotEqual(t, rec.Header().Get("X-Request-Id"), rec2.Header().Get("X-Request-Id"))
	require.Equal(t, rec2.Header().Get("X-Request-Id"), theRequestLine(t, c2)["request_id"])
}

// Check 2.
func TestAnUnmatchedRequestIsLoggedWithNoRoute(t *testing.T) {
	h := httpapi.New(nil, httpapi.HeaderActorResolver{})
	ids := identity(uuid.New(), uuid.New())
	cases := []struct {
		name       string
		method     string
		path       string
		headers    map[string]string
		status     int
		route      string
		wantTenant bool
	}{
		{"no route", "GET", "/nothing-here", nil, 404, "", false},
		{"a wrong method", "DELETE", "/healthz", nil, 405, "", false},
		{"a method chi does not know", "PROPFIND", "/api/me", nil, 405, "", false},
		{"no route under /api", "GET", "/api/nothing-here", ids, 404, "", true},
		{"a wrong method under /api", "DELETE", "/api/me", ids, 405, "", true},
		// The control: a matched route's own refusal keeps its pattern, so
		// the empty route above is the not-found path's doing and not a
		// blanket rule. pathID answers it before withActor reaches the store.
		{"control: a matched route's own refusal", "GET", "/api/vehicles/not-a-uuid", ids, 400, "/api/vehicles/{vehicleID}", true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			c := captureRequestLog(t)
			rec := serve(h, tc.method, tc.path, tc.headers)
			require.Equal(t, tc.status, rec.Code, rec.Body.String())
			line := theRequestLine(t, c)
			require.Equal(t, tc.route, line["route"])
			require.Equal(t, float64(tc.status), line["status"])
			rid := rec.Header().Get("X-Request-Id")
			require.NotEmpty(t, rid)
			require.Equal(t, rid, line["request_id"])
			require.Equal(t, tc.wantTenant, line["tenant"] != nil, "tenant on the line")
			require.NotContains(t, c.String(), tc.path)
		})
	}
}

// Check 3.
func TestTheRequestLineNamesTheTenantRequireActorAccepted(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "reqlog-tenant")
	userID := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	c := captureRequestLog(t)
	rec := serve(h, http.MethodGet, "/api/me", identity(tenantID, userID))
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Equal(t, tenantID.String(), theRequestLine(t, c)["tenant"])

	// withActor refuses an identity requireActor accepted: the line still
	// names the tenant the request claimed.
	c = captureRequestLog(t)
	rec = serve(h, http.MethodGet, "/api/me", identity(tenantID, uuid.New()))
	require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
	require.Equal(t, tenantID.String(), theRequestLine(t, c)["tenant"])
}

// A phone that gave up before the answer cancels the request's context, and
// the actor transaction then fails on it. That is not a fault of this
// service, so no line it leaves may reach the alert (NFR-OBS-003).
func TestAClientThatLeftLeavesNoErrorLine(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "reqlog-left")
	userID := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	c := captureRequestLog(t)
	gone, cancel := context.WithCancel(ctx)
	cancel()
	r := httptest.NewRequest(http.MethodGet, "/api/me", nil).WithContext(gone)
	for k, v := range identity(tenantID, userID) {
		r.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, r)

	require.Equal(t, 499, rec.Code, rec.Body.String())
	for _, l := range logLines(t, c) {
		require.NotEqual(t, "ERROR", l["level"], c.String())
	}
	line := theRequestLine(t, c)
	require.Equal(t, float64(499), line["status"])
	require.Equal(t, "/api/me", line["route"])
}

// A database that stalls is ended by the server's own bound, before the
// phone gives up, so it is a 500 the alert counts and not a client that left
// (TYRE-507 review 1 CR-1). The stall is a row lock another transaction holds.
func TestARequestTheDatabaseStallsOnIsAnAlertingFailure(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "reqlog-stall")
	userID := plantUser(t, ctx, admin, tenantID, auth.RoleOrgAdmin)
	unit := plantRigUnit(t, ctx, admin, tenantID, "HORSE")
	defer httpapi.SetRequestBound(300 * time.Millisecond)()
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	hold, err := admin.Begin(ctx)
	require.NoError(t, err)
	defer hold.Rollback(ctx) //nolint:errcheck // released below; a no-op then
	_, err = hold.Exec(ctx, `SELECT 1 FROM app.vehicle WHERE id = $1 FOR UPDATE`, unit)
	require.NoError(t, err)

	c := captureRequestLog(t)
	// The phone gives up well past the server's bound, and net/http tells
	// the handler by a cancel, not a deadline.
	phone, cancel := context.WithCancel(ctx)
	defer time.AfterFunc(5*time.Second, cancel).Stop()
	r := httptest.NewRequest(http.MethodPatch, "/api/vehicles/"+unit.String(),
		strings.NewReader(`{"description":"stalled"}`)).WithContext(phone)
	r.Header.Set("Content-Type", "application/json")
	for k, v := range identity(tenantID, userID) {
		r.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, r)
	require.NoError(t, hold.Rollback(ctx))

	require.Equal(t, http.StatusInternalServerError, rec.Code, rec.Body.String())
	require.NoError(t, phone.Err(), "the server answered before the phone gave up")
	failed := linesNamed(logLines(t, c), "actor transaction failed")
	require.Len(t, failed, 1, c.String())
	require.Equal(t, "ERROR", failed[0]["level"])
	require.NotContains(t, failed[0], "client_left")
	line := theRequestLine(t, c)
	require.Equal(t, float64(http.StatusInternalServerError), line["status"])
	require.Equal(t, "ERROR", line["level"])
}

// The other side of the stall: a phone that gives up while the database
// waits is still a client that left, by the error pgx returns on a cancel
// mid-query (TYRE-507 review 1 CR-3).
func TestAClientThatLeavesDuringAStallIsStillAClientThatLeft(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "reqlog-stall-left")
	userID := plantUser(t, ctx, admin, tenantID, auth.RoleOrgAdmin)
	unit := plantRigUnit(t, ctx, admin, tenantID, "HORSE")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	hold, err := admin.Begin(ctx)
	require.NoError(t, err)
	defer hold.Rollback(ctx) //nolint:errcheck // released below; a no-op then
	_, err = hold.Exec(ctx, `SELECT 1 FROM app.vehicle WHERE id = $1 FOR UPDATE`, unit)
	require.NoError(t, err)

	c := captureRequestLog(t)
	phone, cancel := context.WithCancel(ctx)
	defer time.AfterFunc(300*time.Millisecond, cancel).Stop()
	r := httptest.NewRequest(http.MethodPatch, "/api/vehicles/"+unit.String(),
		strings.NewReader(`{"description":"abandoned"}`)).WithContext(phone)
	r.Header.Set("Content-Type", "application/json")
	for k, v := range identity(tenantID, userID) {
		r.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, r)
	require.NoError(t, hold.Rollback(ctx))

	require.Equal(t, 499, rec.Code, rec.Body.String())
	for _, l := range logLines(t, c) {
		require.NotEqual(t, "ERROR", l["level"], c.String())
	}
	failed := linesNamed(logLines(t, c), "actor transaction failed")
	require.Len(t, failed, 1, c.String())
	require.Equal(t, true, failed[0]["client_left"])
}

// A COMMIT in flight as the bound fires runs to its end, within its own
// commitBound, so the answer says what the database did: a write that
// committed is not answered 500 for an office user to repeat (TYRE-507
// review 2 CR-3). A deferred trigger makes this vehicle's COMMIT outlast
// the bound.
func TestAWriteCommittedAsTheBoundFiresIsAnsweredAsCommitted(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "reqlog-slow-commit")
	userID := plantUser(t, ctx, admin, tenantID, auth.RoleOrgAdmin)
	unit := plantRigUnit(t, ctx, admin, tenantID, "HORSE")
	defer httpapi.SetRequestBound(300 * time.Millisecond)()
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	fn := "public.slow_commit_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	_, err := admin.Exec(ctx, `CREATE FUNCTION `+fn+`() RETURNS trigger LANGUAGE plpgsql
		AS $$BEGIN PERFORM pg_sleep(0.6); RETURN NULL; END$$`)
	require.NoError(t, err)
	t.Cleanup(func() { _, _ = admin.Exec(ctx, `DROP FUNCTION `+fn+`() CASCADE`) })
	_, err = admin.Exec(ctx, fmt.Sprintf(`CREATE CONSTRAINT TRIGGER slow_commit AFTER UPDATE ON app.vehicle
		DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.id = '%s') EXECUTE FUNCTION %s()`, unit, fn))
	require.NoError(t, err)

	c := captureRequestLog(t)
	phone, cancel := context.WithCancel(ctx)
	defer time.AfterFunc(5*time.Second, cancel).Stop()
	r := httptest.NewRequest(http.MethodPatch, "/api/vehicles/"+unit.String(),
		strings.NewReader(`{"description":"committed late"}`)).WithContext(phone)
	r.Header.Set("Content-Type", "application/json")
	for k, v := range identity(tenantID, userID) {
		r.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, r)

	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var description *string
	require.NoError(t, admin.QueryRow(ctx, `SELECT description FROM app.vehicle WHERE id = $1`, unit).Scan(&description))
	require.NotNil(t, description)
	require.Equal(t, "committed late", *description)
	for _, l := range logLines(t, c) {
		require.NotEqual(t, "ERROR", l["level"], c.String())
	}
}

// slowBody hands over its parts one Read at a time and waits before each
// after the first, as a weak uplink delivers a body.
type slowBody struct {
	parts [][]byte
	pause time.Duration
	begun bool
}

func (b *slowBody) Read(p []byte) (int, error) {
	if len(b.parts) == 0 {
		return 0, io.EOF
	}
	if b.begun {
		time.Sleep(b.pause)
	}
	b.begun = true
	n := copy(p, b.parts[0])
	b.parts[0] = b.parts[0][n:]
	if len(b.parts[0]) == 0 {
		b.parts = b.parts[1:]
	}
	return n, nil
}

// The server's bound measures its own work, so a body that takes longer
// than the bound to arrive, on a database that answers at once, is not a
// failure of ours (TYRE-507 review 2 CR-1). Over a real connection, since a
// recorder hands the handler its body at once.
func TestABodyThatArrivesSlowlyIsNotAServerFailure(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantDepotFixture(t, ctx, admin, "reqlog-slow-body")
	admin1 := plantUser(t, ctx, admin, f.Tenant, auth.RoleOrgAdmin)
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	defer httpapi.SetRequestBound(300 * time.Millisecond)()
	srv := httptest.NewServer(httpapi.New(s, httpapi.HeaderActorResolver{}))
	defer srv.Close()

	for _, tc := range []struct {
		name, method, path, body string
		user                     uuid.UUID
		want                     int
	}{
		{"a vehicle edit", http.MethodPatch, "/api/vehicles/" + f.VehicleA.String(),
			`{"description":"sent slowly"}`, admin1, http.StatusOK},
		{"a submit", http.MethodPost, "/api/inspections",
			submitBodyOnUnitA(t, ctx, admin, f, false), controller, http.StatusCreated},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := captureRequestLog(t)
			half := len(tc.body) / 2
			body := &slowBody{parts: [][]byte{[]byte(tc.body[:half]), []byte(tc.body[half:])}, pause: 700 * time.Millisecond}
			r, err := http.NewRequestWithContext(ctx, tc.method, srv.URL+tc.path, body)
			require.NoError(t, err)
			r.ContentLength = int64(len(tc.body))
			r.Header.Set("Content-Type", "application/json")
			for k, v := range identity(f.Tenant, tc.user) {
				r.Header.Set(k, v)
			}
			res, err := srv.Client().Do(r)
			require.NoError(t, err)
			answer, err := io.ReadAll(res.Body)
			require.NoError(t, err)
			require.NoError(t, res.Body.Close())

			require.Equal(t, tc.want, res.StatusCode, string(answer))
			for _, l := range logLines(t, c) {
				require.NotEqual(t, "ERROR", l["level"], c.String())
			}
		})
	}
}

// countingBody counts the bytes the server draws from a body.
type countingBody struct {
	r    io.Reader
	read int
}

func (b *countingBody) Read(p []byte) (int, error) {
	n, err := b.r.Read(p)
	b.read += n
	return n, err
}

func sendCounted(h http.Handler, path string, headers map[string]string, body []byte) (*httptest.ResponseRecorder, *countingBody) {
	counted := &countingBody{r: bytes.NewReader(body)}
	r := httptest.NewRequest(http.MethodPost, path, counted)
	r.ContentLength = int64(len(body))
	r.Header.Set("Content-Type", "application/json")
	for k, v := range headers {
		r.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, r)
	return rec, counted
}

// The bound reads a body under the route's own cap, so a write route holds
// no more of one than its handler would (TYRE-507 review 3 CR3-2).
func TestABodyIsReadUnderItsRoutesOwnCap(t *testing.T) {
	captureRequestLog(t)
	h := httpapi.New(nil, httpapi.HeaderActorResolver{})
	headers := identity(uuid.New(), uuid.New())

	rec, counted := sendCounted(h, "/api/vehicles", headers, bytes.Repeat([]byte("a"), 1<<20))
	requireRefusal(t, rec, http.StatusBadRequest, "bad_request")
	require.LessOrEqual(t, counted.read, httpapi.MaxWriteBytes+1)

	// The submit keeps its own, larger cap: a body past a write route's is
	// read whole and refused by what it says, not by its size.
	rec, counted = sendCounted(h, "/api/inspections", headers, bytes.Repeat([]byte("a"), 2*httpapi.MaxWriteBytes))
	requireRefusal(t, rec, http.StatusBadRequest, "malformed_json")
	require.Equal(t, 2*httpapi.MaxWriteBytes, counted.read)

	rec, _ = sendCounted(h, "/api/inspections", headers, bytes.Repeat([]byte("a"), httpapi.MaxSubmitBytes+1))
	requireRefusal(t, rec, http.StatusBadRequest, "bad_request")
}

// A submit the limiter refuses costs no body read (NFR-SEC-007, TYRE-507
// review 3 CR3-2).
func TestASubmitOverItsLimitIsRefusedBeforeItsBodyIsRead(t *testing.T) {
	captureRequestLog(t)
	h := httpapi.New(nil, httpapi.HeaderActorResolver{})
	headers := identity(uuid.New(), uuid.New())
	for i := range 60 {
		rec, _ := sendCounted(h, "/api/inspections", headers, []byte("{not json"))
		require.Equal(t, http.StatusBadRequest, rec.Code, "request %d: %s", i, rec.Body.String())
	}

	rec, counted := sendCounted(h, "/api/inspections", headers, bytes.Repeat([]byte("a"), 1<<20))
	requireRefusal(t, rec, http.StatusTooManyRequests, "rate_limited")
	require.Zero(t, counted.read)
}

func TestARefusedIdentityIsLoggedWithoutATenant(t *testing.T) {
	h := httpapi.New(nil, httpapi.HeaderActorResolver{})
	c := captureRequestLog(t)
	rec := serve(h, http.MethodGet, "/api/me", nil)
	require.Equal(t, http.StatusUnauthorized, rec.Code, rec.Body.String())
	line := theRequestLine(t, c)
	require.NotContains(t, line, "tenant")
	// requireActor answers inside the /api mount, before that subrouter
	// routes, so only the mount's pattern exists yet.
	require.Equal(t, "/api/*", line["route"])
}

// Check 8.
func TestProbesAreLoggedOnlyWhenTheyFail(t *testing.T) {
	ctx := context.Background()

	c := captureRequestLog(t)
	rec := serve(httpapi.New(nil, nil), http.MethodGet, "/healthz", nil)
	require.Equal(t, http.StatusOK, rec.Code)
	require.Empty(t, linesNamed(logLines(t, c), "request"))

	s, _ := testStore(t, ctx)
	c = captureRequestLog(t)
	rec = serve(httpapi.New(s, httpapi.HeaderActorResolver{}), http.MethodGet, "/readyz", nil)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Empty(t, linesNamed(logLines(t, c), "request"))

	gone := httpapi.New(s, httpapi.HeaderActorResolver{})
	s.Close()
	c = captureRequestLog(t)
	rec = serve(gone, http.MethodGet, "/readyz", nil)
	require.Equal(t, http.StatusServiceUnavailable, rec.Code, rec.Body.String())
	line := theRequestLine(t, c)
	require.Equal(t, "WARN", line["level"])
	require.Equal(t, "/readyz", line["route"])
	require.Equal(t, float64(http.StatusServiceUnavailable), line["status"])
}

// panicResolver panics from Identify, the first thing requireActor calls, so
// a test can put any value in front of the recovery.
type panicResolver struct{ value func(*http.Request) any }

func (p panicResolver) Identify(_ context.Context, r *http.Request) (httpapi.Identity, error) {
	panic(p.value(r))
}

// Check 4.
func TestAPanicAnswersTheEnvelopesInternalError(t *testing.T) {
	t.Run("a string value", func(t *testing.T) {
		h := httpapi.New(nil, panicResolver{value: func(*http.Request) any { return "boom-507" }})
		c := captureRequestLog(t)
		rec := serve(h, http.MethodGet, "/api/me", nil)
		require.Equal(t, http.StatusInternalServerError, rec.Code)
		require.Equal(t, "application/json", rec.Header().Get("Content-Type"))
		require.JSONEq(t, `{"code":"internal","message":"internal error"}`, rec.Body.String())
		// securityHeaders sits inside the recovery.
		require.Equal(t, "nosniff", rec.Header().Get("X-Content-Type-Options"))
		rid := rec.Header().Get("X-Request-Id")
		require.NotEmpty(t, rid)

		lines := logLines(t, c)
		panics := linesNamed(lines, "handler panicked")
		require.Len(t, panics, 1, c.String())
		require.Equal(t, "ERROR", panics[0]["level"])
		require.Equal(t, rid, panics[0]["request_id"])
		require.Equal(t, "string", panics[0]["panic_type"])
		require.NotContains(t, panics[0], "panic")
		require.Contains(t, panics[0]["stack"], "panicResolver.Identify")
		reqLine := linesNamed(lines, "request")
		require.Len(t, reqLine, 1)
		require.Equal(t, "ERROR", reqLine[0]["level"])
		require.Equal(t, float64(500), reqLine[0]["status"])
		require.NotContains(t, c.String(), "boom-507")
	})

	t.Run("a runtime error", func(t *testing.T) {
		h := httpapi.New(nil, panicResolver{value: func(r *http.Request) any {
			var none []int
			return none[len(r.URL.Path)]
		}})
		c := captureRequestLog(t)
		rec := serve(h, http.MethodGet, "/api/me", nil)
		require.Equal(t, http.StatusInternalServerError, rec.Code)
		panics := linesNamed(logLines(t, c), "handler panicked")
		require.Len(t, panics, 1, c.String())
		require.Equal(t, "runtime.boundsError", panics[0]["panic_type"])
		require.Contains(t, panics[0]["panic"], "index out of range")
	})

	// net/http's own abort is not a fault and writes nothing.
	t.Run("http.ErrAbortHandler", func(t *testing.T) {
		h := httpapi.New(nil, panicResolver{value: func(*http.Request) any { return http.ErrAbortHandler }})
		c := captureRequestLog(t)
		rec := httptest.NewRecorder()
		r := httptest.NewRequest(http.MethodGet, "/api/me", nil)
		require.PanicsWithValue(t, http.ErrAbortHandler, func() { h.ServeHTTP(rec, r) })
		require.Empty(t, c.String())
	})
}

// Check 6.
func TestNoLineCarriesTheTokenCookieQueryOrBody(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "reqlog-secrets")
	userID := plantUser(t, ctx, admin, tenantID, auth.RoleOrgAdmin)
	subject := linkSubject(t, ctx, admin, userID)
	idp := bearertest.New(t)
	claims := idp.Claims(subject, tenantID)
	claims["email"] = "mk507-email@example.invalid"
	token := idp.Mint(t, claims)
	parts := strings.Split(token, ".")
	require.Len(t, parts, 3)
	badToken := parts[0] + "." + parts[1] + "." + base64.RawURLEncoding.EncodeToString([]byte("mk507-signature"))

	resolver := bearer.New(idp.Config())
	t.Cleanup(resolver.Close)
	body := fmt.Sprintf(`{"email":"mk507-body-%s@example.invalid","displayName":"mk507 body person","role":"DRIVER"}`, uuid.NewString()[:8])
	send := func(h http.Handler, bearerToken string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodPost, "/api/users?mk507q=mk507-query", strings.NewReader(body))
		r.Header.Set(bearer.HeaderName, "Bearer "+bearerToken)
		r.Header.Set("Cookie", "session=mk507-cookie")
		r.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, r)
		return rec
	}
	requireClean := func(t *testing.T, c *logCapture, status int, forbidden ...string) {
		t.Helper()
		var found bool
		for _, l := range linesNamed(logLines(t, c), "request") {
			if l["status"] == float64(status) {
				found = true
			}
		}
		require.True(t, found, "a request line with status %d: %s", status, c.String())
		for _, f := range append([]string{"mk507", token, parts[1], parts[2], badToken}, forbidden...) {
			require.NotContains(t, c.String(), f)
		}
	}

	t.Run("2xx", func(t *testing.T) {
		c := captureRequestLog(t)
		rec := send(httpapi.New(s, resolver), token)
		require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
		requireClean(t, c, http.StatusCreated)
	})

	t.Run("a refusal", func(t *testing.T) {
		c := captureRequestLog(t)
		rec := send(httpapi.New(s, resolver), badToken)
		require.Equal(t, http.StatusUnauthorized, rec.Code, rec.Body.String())
		requireClean(t, c, http.StatusUnauthorized)
		refusals := linesNamed(logLines(t, c), "refusing an unidentified request")
		require.Len(t, refusals, 1, c.String())
		// The key id is logged by design (spec check 6), and the refusal
		// line is joined to its request line by the id (D2).
		require.Equal(t, bearertest.Kid, refusals[0]["kid"])
		require.Equal(t, rec.Header().Get("X-Request-Id"), refusals[0]["request_id"])
	})

	t.Run("a panic", func(t *testing.T) {
		h := httpapi.New(s, panicResolver{value: func(r *http.Request) any {
			raw, _ := io.ReadAll(r.Body)
			return strings.Join([]string{r.Header.Get(bearer.HeaderName), r.Header.Get("Cookie"), r.URL.RawQuery, string(raw)}, " ")
		}})
		c := captureRequestLog(t)
		rec := send(h, token)
		require.Equal(t, http.StatusInternalServerError, rec.Code, rec.Body.String())
		requireClean(t, c, http.StatusInternalServerError, body)
	})
}
