package httpapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"math"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/auth"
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

// theRequestLine requires exactly one request line and returns it.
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
