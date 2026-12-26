package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/Azure/azure-sdk-for-go/sdk/azcore"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/bearer"
	"tyreplatform/api/internal/httpapi"
	"tyreplatform/api/internal/photostore"
)

func TestDevHeaderResolverGating(t *testing.T) {
	tests := []struct {
		name string
		env  map[string]string
		want bool
	}{
		{"off by default", map[string]string{}, false},
		{"on when asked", map[string]string{"APP_DEV_TENANT_HEADER": "1"}, true},
		{"refused inside Container Apps even when asked",
			map[string]string{"APP_DEV_TENANT_HEADER": "1", "CONTAINER_APP_NAME": "ca-api-staging"}, false},
		{"refused when CONTAINER_APP_NAME is present but empty",
			map[string]string{"APP_DEV_TENANT_HEADER": "1", "CONTAINER_APP_NAME": ""}, false},
		{"other values do not enable it", map[string]string{"APP_DEV_TENANT_HEADER": "true"}, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			lookup := func(k string) (string, bool) { v, ok := tt.env[k]; return v, ok }
			require.Equal(t, tt.want, devHeaderEnabled(lookup))
		})
	}
}

func TestDevResolverWiring(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	lookup := func(env map[string]string) func(string) (string, bool) {
		return func(k string) (string, bool) { v, ok := env[k]; return v, ok }
	}

	require.Nil(t, devResolver(lookup(map[string]string{}), nil, logger),
		"off by default, and nothing configured")
	require.Equal(t, httpapi.HeaderActorResolver{},
		devResolver(lookup(map[string]string{"APP_DEV_TENANT_HEADER": "1"}), nil, logger))
	require.Nil(t, devResolver(lookup(map[string]string{"APP_DEV_TENANT_HEADER": "1", "CONTAINER_APP_NAME": "ca-api-staging"}), nil, logger),
		"the veto still holds in a devheader build")
}

func TestTrustedProxyHopsParsing(t *testing.T) {
	tests := []struct {
		name    string
		raw     string
		want    int
		wantErr bool
	}{
		{"absent means the documented default of 1", "", 1, false},
		{"a valid positive integer is parsed", "2", 2, false},
		{"zero is not a valid hop count", "0", 0, true},
		{"negative is not a valid hop count", "-1", 0, true},
		{"non-numeric is a deploy mistake, not a silent 1", "two", 0, true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			getenv := func(k string) string {
				if k == "TRUSTED_PROXY_HOPS" {
					return tt.raw
				}
				return ""
			}
			got, err := trustedProxyHops(getenv)
			if tt.wantErr {
				require.Error(t, err)
				return
			}
			require.NoError(t, err)
			require.Equal(t, tt.want, got)
		})
	}
}

func authEnv(overrides map[string]string) func(string) string {
	env := map[string]string{
		"AUTH_DISCOVERY_URL": "https://example.ciamlogin.com/tid/v2.0/.well-known/openid-configuration?appid=0c0ffee0-0000-4000-8000-000000000002",
		"AUTH_ISSUER":        "https://example.ciamlogin.com/tid/v2.0",
		"AUTH_TENANT_ID":     "0c0ffee0-0000-4000-8000-000000000001",
		"AUTH_AUDIENCE":      "0c0ffee0-0000-4000-8000-000000000002",
		"AUTH_CLIENT_ID":     "0c0ffee0-0000-4000-8000-000000000003",
		"AUTH_TENANT_CLAIM":  "extension_abc_platformTenantId",
	}
	for k, v := range overrides {
		env[k] = v
	}
	return func(k string) string { return env[k] }
}

func TestAuthConfig(t *testing.T) {
	none := map[string]string{
		"AUTH_DISCOVERY_URL": "", "AUTH_ISSUER": "", "AUTH_TENANT_ID": "",
		"AUTH_AUDIENCE": "", "AUTH_CLIENT_ID": "", "AUTH_TENANT_CLAIM": "",
	}
	const base = "https://example.ciamlogin.com/tid/v2.0/.well-known/openid-configuration"
	tests := []struct {
		name      string
		env       map[string]string
		wantWired bool
		wantErr   bool
	}{
		{"all six set", nil, true, false},
		{"none set", none, false, false},
		{"one set", map[string]string{"AUTH_DISCOVERY_URL": "", "AUTH_ISSUER": "", "AUTH_TENANT_ID": "", "AUTH_AUDIENCE": "", "AUTH_CLIENT_ID": ""}, false, true},
		{"five set", map[string]string{"AUTH_TENANT_CLAIM": ""}, false, true},
		{"a loopback http URL is accepted for tests", map[string]string{
			"AUTH_DISCOVERY_URL": "http://127.0.0.1:8081/discovery?appid=0c0ffee0-0000-4000-8000-000000000002", "AUTH_ISSUER": "http://localhost:8081/tid/v2.0"}, true, false},
		{"http on a real host", map[string]string{"AUTH_ISSUER": "http://example.ciamlogin.com/tid/v2.0"}, false, true},
		{"a relative URL", map[string]string{"AUTH_DISCOVERY_URL": "/discovery"}, false, true},
		{"a tenant id that is not a uuid", map[string]string{"AUTH_TENANT_ID": "sandbox"}, false, true},
		{"an audience that is not a uuid", map[string]string{"AUTH_AUDIENCE": "api://tyre-api"}, false, true},
		{"a client id that is not a uuid", map[string]string{"AUTH_CLIENT_ID": "tyre-pwa"}, false, true},
		{"a claim name with a space", map[string]string{"AUTH_TENANT_CLAIM": "platform tenant"}, false, true},
		{"an issuer with a trailing space", map[string]string{"AUTH_ISSUER": "https://example.ciamlogin.com/tid/v2.0 "}, false, true},
		{"an upper-case scheme", map[string]string{"AUTH_ISSUER": "HTTPS://example.ciamlogin.com/tid/v2.0"}, false, true},
		{"an issuer with a fragment", map[string]string{"AUTH_ISSUER": "https://example.ciamlogin.com/tid/v2.0#x"}, false, true},
		{"an issuer with userinfo", map[string]string{"AUTH_ISSUER": "https://user:secret@example.ciamlogin.com/tid/v2.0"}, false, true},
		{"an issuer with an empty hostname", map[string]string{"AUTH_ISSUER": "https://:443/tid/v2.0"}, false, true},
		{"an IPv6 loopback http URL", map[string]string{"AUTH_ISSUER": "http://[::1]:8081/tid/v2.0"}, true, false},
		{"a discovery URL with no appid", map[string]string{"AUTH_DISCOVERY_URL": base}, false, true},
		{"a discovery appid naming another app", map[string]string{"AUTH_DISCOVERY_URL": base + "?appid=0c0ffee0-0000-4000-8000-000000000003"}, false, true},
		{"a discovery appid that is not a uuid", map[string]string{"AUTH_DISCOVERY_URL": base + "?appid=tyre-api"}, false, true},
		{"a discovery appid in another case still matches", map[string]string{"AUTH_DISCOVERY_URL": base + "?appid=0C0FFEE0-0000-4000-8000-000000000002"}, true, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			cfg, wired, err := authConfig(authEnv(tt.env))
			if tt.wantErr {
				require.Error(t, err)
				return
			}
			require.NoError(t, err)
			require.Equal(t, tt.wantWired, wired)
			if wired {
				require.NotEmpty(t, cfg.Issuer)
				require.Equal(t, "extension_abc_platformTenantId", cfg.TenantClaim)
			}
		})
	}
}

type recordingResolver struct{ calls int }

func (r *recordingResolver) Identify(context.Context, *http.Request) (httpapi.Identity, error) {
	r.calls++
	return httpapi.Identity{TenantID: uuid.New(), EntraObjectID: uuid.New(), SessionID: "sid:x"}, nil
}

func TestDevResolverRoutesByTheAuthorizationHeader(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	on := func(k string) (string, bool) {
		if k == "APP_DEV_TENANT_HEADER" {
			return "1", true
		}
		return "", false
	}
	bearerStub := &recordingResolver{}
	resolver := devResolver(on, bearerStub, logger)

	withBoth := httptest.NewRequest(http.MethodGet, "/api/me", nil)
	withBoth.Header.Set("Authorization", "Bearer token")
	withBoth.Header.Set("X-Tenant-ID", uuid.NewString())
	withBoth.Header.Set("X-User-ID", uuid.NewString())
	id, err := resolver.Identify(context.Background(), withBoth)
	require.NoError(t, err)
	require.Equal(t, 1, bearerStub.calls)
	require.NotEqual(t, uuid.Nil, id.EntraObjectID)

	headersOnly := httptest.NewRequest(http.MethodGet, "/api/me", nil)
	headersOnly.Header.Set("X-Tenant-ID", uuid.NewString())
	userID := uuid.New()
	headersOnly.Header.Set("X-User-ID", userID.String())
	id, err = resolver.Identify(context.Background(), headersOnly)
	require.NoError(t, err)
	require.Equal(t, 1, bearerStub.calls, "a request with no token never reaches the bearer resolver")
	require.Equal(t, userID, id.UserID)

	require.Same(t, bearerStub, devResolver(func(string) (string, bool) { return "", false }, bearerStub, logger),
		"with the dev switch off only the bearer resolver is wired")
}

func TestAuthConfigMapsEachVariableToItsField(t *testing.T) {
	cfg, wired, err := authConfig(authEnv(nil))
	require.NoError(t, err)
	require.True(t, wired)
	require.Equal(t, bearer.Config{
		DiscoveryURL: "https://example.ciamlogin.com/tid/v2.0/.well-known/openid-configuration?appid=0c0ffee0-0000-4000-8000-000000000002",
		Issuer:       "https://example.ciamlogin.com/tid/v2.0",
		TenantID:     "0c0ffee0-0000-4000-8000-000000000001",
		Audience:     "0c0ffee0-0000-4000-8000-000000000002",
		ClientID:     "0c0ffee0-0000-4000-8000-000000000003",
		TenantClaim:  "extension_abc_platformTenantId",
	}, cfg)
}

func TestAuthConfigLowerCasesUUIDs(t *testing.T) {
	cfg, _, err := authConfig(authEnv(map[string]string{
		"AUTH_TENANT_ID": "0C0FFEE0-0000-4000-8000-000000000001",
		"AUTH_AUDIENCE":  "0C0FFEE0-0000-4000-8000-000000000002",
		"AUTH_CLIENT_ID": "0C0FFEE0-0000-4000-8000-000000000003",
	}))
	require.NoError(t, err)
	require.Equal(t, "0c0ffee0-0000-4000-8000-000000000001", cfg.TenantID)
	require.Equal(t, "0c0ffee0-0000-4000-8000-000000000002", cfg.Audience)
	require.Equal(t, "0c0ffee0-0000-4000-8000-000000000003", cfg.ClientID)
}

func TestAuthConfigNamesTheUnsetVariables(t *testing.T) {
	_, _, err := authConfig(authEnv(map[string]string{"AUTH_ISSUER": "", "AUTH_CLIENT_ID": "", "AUTH_TENANT_CLAIM": ""}))
	require.ErrorContains(t, err, "AUTH_ISSUER")
	require.ErrorContains(t, err, "AUTH_CLIENT_ID")
	require.ErrorContains(t, err, "AUTH_TENANT_CLAIM")
	require.NotContains(t, err.Error(), "AUTH_AUDIENCE")
}

func TestAllowedOriginsParsing(t *testing.T) {
	tests := []struct {
		name    string
		raw     string
		want    []string
		wantErr bool
	}{
		{"unset means none", "", nil, false},
		{"one origin", "https://web.example.test", []string{"https://web.example.test"}, false},
		{"two, trimmed", "https://a.example.test, https://b.example.test", []string{"https://a.example.test", "https://b.example.test"}, false},
		{"http on a loopback host", "http://localhost:5173", []string{"http://localhost:5173"}, false},
		{"a trailing slash", "https://web.example.test/", nil, true},
		{"a path", "https://web.example.test/app", nil, true},
		{"a wildcard", "*", nil, true},
		{"a pattern", "https://*.azurestaticapps.net", nil, true},
		{"http off loopback", "http://web.example.test", nil, true},
		{"upper case", "https://Web.example.test", nil, true},
		{"an empty entry", "https://a.example.test,,https://b.example.test", nil, true},
		{"a query", "https://web.example.test?x=1", nil, true},
		{"userinfo", "https://user@web.example.test", nil, true},
		{"the default https port", "https://web.example.test:443", nil, true},
		{"the default http port", "http://localhost:80", nil, true},
		{"an empty port", "https://web.example.test:", nil, true},
		{"no host", "https://", nil, true},
		{"a port and no host", "https://:8443", nil, true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			getenv := func(k string) string {
				if k == "CORS_ALLOWED_ORIGINS" {
					return tt.raw
				}
				return ""
			}
			got, err := allowedOrigins(getenv)
			if tt.wantErr {
				require.Error(t, err)
				return
			}
			require.NoError(t, err)
			require.Equal(t, tt.want, got)
		})
	}
}

func TestAzureStoreConfig(t *testing.T) {
	const client = "6f1c1f0e-8f1e-4d6e-9d2a-3c1a2b4c5d6e"
	const good = "https://sttyrestaging.blob.core.windows.net/photos"
	tests := []struct {
		name    string
		url     string
		client  string
		wantSet bool
		wantErr bool
	}{
		{"unset", "", "", false, false},
		{"the container with a client id", good, client, true, false},
		{"plain http", "http://sttyrestaging.blob.core.windows.net/photos", client, false, true},
		{"a query", good + "?sv=x", client, false, true},
		{"a fragment", good + "#x", client, false, true},
		{"user info", "https://u:p@sttyrestaging.blob.core.windows.net/photos", client, false, true},
		{"no container", "https://sttyrestaging.blob.core.windows.net/", client, false, true},
		{"two path segments", good + "/more", client, false, true},
		{"no host", "https:///photos", client, false, true},
		{"a client id that is not a uuid", good, "not-a-uuid", false, true},
		{"no client id", good, "", false, true},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			env := map[string]string{"PHOTO_STORE_URL": tc.url, "AZURE_CLIENT_ID": tc.client}
			gotURL, gotClient, set, err := azureStoreConfig(func(k string) string { return env[k] })
			if tc.wantErr {
				require.Error(t, err)
				return
			}
			require.NoError(t, err)
			require.Equal(t, tc.wantSet, set)
			if set {
				require.Equal(t, tc.url, gotURL)
				require.Equal(t, tc.client, gotClient)
			}
		})
	}
}

type fakeProber struct{ err error }

func (f fakeProber) Probe(context.Context) error { return f.err }

func TestProbePhotoStoreLogsTheResultTheStatusAndTheCode(t *testing.T) {
	for _, tc := range []struct {
		name  string
		probe error
		want  map[string]any
	}{
		{"a healthy store", nil, map[string]any{"level": "INFO", "result": "answered", "status": 404.0}},
		{"a refusal", fmt.Errorf("probing: %w", &azcore.ResponseError{StatusCode: http.StatusForbidden, ErrorCode: "AuthorizationPermissionMismatch"}),
			map[string]any{"level": "WARN", "result": "refused", "status": 403.0, "code": "AuthorizationPermissionMismatch"}},
		{"a refusal with no code", &azcore.ResponseError{StatusCode: http.StatusNotFound},
			map[string]any{"level": "WARN", "result": "refused", "status": 404.0, "code": ""}},
		{"no answer", errors.New("dial tcp: no route"),
			map[string]any{"level": "WARN", "result": "unreachable", "err": "dial tcp: no route"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var buf bytes.Buffer
			probePhotoStore(context.Background(), fakeProber{tc.probe}, slog.New(slog.NewJSONHandler(&buf, nil)))
			var line map[string]any
			require.NoError(t, json.Unmarshal(buf.Bytes(), &line), buf.String())
			require.Equal(t, "photo store probe", line["msg"])
			delete(line, "msg")
			delete(line, "time")
			require.Equal(t, tc.want, line)
		})
	}
}

func TestDevPhotoStoreFallsBackToTemp(t *testing.T) {
	ps, az, err := photoStore(func(string) string { return "" }, slog.New(slog.NewTextHandler(io.Discard, nil)))
	require.NoError(t, err)
	require.Nil(t, az)
	_, ok := ps.(*photostore.Dir)
	require.True(t, ok, "%T", ps)
	name := "test/" + uuid.NewString() + ".jpg"
	_, _, err = ps.PutIfAbsent(context.Background(), name, []byte{1})
	require.NoError(t, err)
	where := filepath.Join(os.TempDir(), "tyre-photos", filepath.FromSlash(name))
	t.Cleanup(func() { _ = os.Remove(where) })
	_, err = os.Stat(where)
	require.NoError(t, err)
}

func TestParseSchemaHead(t *testing.T) {
	cases := []struct {
		raw     string
		want    int64
		present bool
		wantErr bool
	}{
		{"", 0, false, false},
		{"74", 74, true, false},
		{"000074", 74, true, false},
		{"0", 0, false, true},
		{"-1", 0, false, true},
		{"+74", 0, false, true},
		{" 74", 0, false, true},
		{"7x", 0, false, true},
		{"99999999999999999999", 0, false, true},
	}
	for _, tc := range cases {
		t.Run(tc.raw, func(t *testing.T) {
			got, present, err := parseSchemaHead(tc.raw)
			if tc.wantErr {
				require.Error(t, err)
				return
			}
			require.NoError(t, err)
			require.Equal(t, tc.want, got)
			require.Equal(t, tc.present, present)
		})
	}
}
