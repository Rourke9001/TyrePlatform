package httpapi

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"testing"

	"github.com/google/uuid"
	req "github.com/stretchr/testify/require"

	"tyreplatform/api/internal/reqlog"
)

type stubResolver struct {
	id  Identity
	err error
}

func (s stubResolver) Identify(context.Context, *http.Request) (Identity, error) { return s.id, s.err }

type loggedRefusal struct{ kind error }

func (e loggedRefusal) Error() string   { return "refused" }
func (e loggedRefusal) Unwrap() error   { return e.kind }
func (e loggedRefusal) LogAttrs() []any { return []any{"reason", "expired", "kid", "key-1"} }

func serveThrough(resolver ActorResolver, authorization string) *httptest.ResponseRecorder {
	h := requireActor(resolver, 1)(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	r := httptest.NewRequest(http.MethodGet, "/api/me", nil)
	if authorization != "" {
		r.Header.Set("Authorization", authorization)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, r)
	return rec
}

func captureLog(t *testing.T) *bytes.Buffer {
	t.Helper()
	var buf bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(reqlog.NewJSONLogger(&buf))
	t.Cleanup(func() { slog.SetDefault(prev) })
	return &buf
}

func TestRequireActorMapsEachRefusalToItsStatus(t *testing.T) {
	cases := []struct {
		name   string
		err    error
		status int
		code   string
	}{
		{"unauthenticated", fmt.Errorf("%w: expired", ErrUnauthenticated), http.StatusUnauthorized, codeUnauthorized},
		{"not provisioned", fmt.Errorf("%w: no tenant claim", ErrNotProvisioned), http.StatusForbidden, codeNotProvisioned},
		{"unavailable", fmt.Errorf("%w: discovery down", ErrAuthUnavailable), http.StatusServiceUnavailable, codeAuthUnavailable},
		{"anything else", errors.New("resolver bug"), http.StatusInternalServerError, codeInternal},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := serveThrough(stubResolver{err: tc.err}, "")
			req.Equal(t, tc.status, rec.Code, rec.Body.String())
			req.Contains(t, rec.Body.String(), `"code":"`+tc.code+`"`)
		})
	}
}

func TestRequireActorWithNoResolverIsUnavailable(t *testing.T) {
	rec := serveThrough(nil, "")
	req.Equal(t, http.StatusServiceUnavailable, rec.Code)
	req.Contains(t, rec.Body.String(), `"code":"auth_unavailable"`)
}

func TestRequireActorLogsTheRefusalButNeverTheToken(t *testing.T) {
	buf := captureLog(t)
	rec := serveThrough(stubResolver{err: loggedRefusal{kind: ErrUnauthenticated}}, "Bearer secret-token-text")
	req.Equal(t, http.StatusUnauthorized, rec.Code)
	line := buf.String()
	req.Contains(t, line, `"kid":"key-1"`)
	req.Contains(t, line, `"reason":"expired"`)
	req.Contains(t, line, `"client":"192.0.2.1"`)
	req.NotContains(t, line, "secret-token-text")
}

func TestActorAttrsOmitTheIdentityFieldThatIsNil(t *testing.T) {
	tenant, subject, user := uuid.New(), uuid.New(), uuid.New()
	ctx := context.Background()

	bearer := fmt.Sprint(actorAttrs(ctx, Identity{TenantID: tenant, Subject: subject, SessionID: "sid:a"}))
	req.Contains(t, bearer, "subject "+subject.String())
	req.NotContains(t, bearer, "user")
	req.NotContains(t, bearer, uuid.Nil.String())

	dev := fmt.Sprint(actorAttrs(ctx, Identity{TenantID: tenant, UserID: user}))
	req.Contains(t, dev, "user "+user.String())
	req.NotContains(t, dev, "subject")
	req.NotContains(t, dev, uuid.Nil.String())
}

func TestHeaderResolverRefusesANilUUID(t *testing.T) {
	nilID := uuid.Nil.String()
	good := uuid.NewString()
	for _, tc := range []struct{ name, tenant, user string }{
		{"nil tenant", nilID, good},
		{"nil user", good, nilID},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := httptest.NewRequest(http.MethodGet, "/api/me", nil)
			r.Header.Set("X-Tenant-ID", tc.tenant)
			r.Header.Set("X-User-ID", tc.user)
			_, err := HeaderActorResolver{}.Identify(context.Background(), r)
			req.ErrorIs(t, err, ErrUnauthenticated)
		})
	}
}

func TestRequireActorLogsWhatFailedOnA500(t *testing.T) {
	buf := captureLog(t)
	rec := serveThrough(stubResolver{err: loggedRefusal{kind: errors.New("resolver bug")}}, "")
	req.Equal(t, http.StatusInternalServerError, rec.Code)
	req.Contains(t, buf.String(), `"err":"refused"`)
	req.Contains(t, buf.String(), `"kid":"key-1"`)
}

func TestRequireActorSetsSourceFromTheClientAddress(t *testing.T) {
	preset := netip.MustParseAddr("198.51.100.1")
	cases := []struct {
		name   string
		xff    []string
		hops   int
		remote string
		want   netip.Addr
	}{
		{"the trusted forwarded hop", []string{"9.9.9.9, 203.0.113.9:51712"}, 1, "10.0.0.4:443",
			netip.MustParseAddr("203.0.113.9")},
		{"the second trusted hop from the right", []string{"9.9.9.9, 203.0.113.9:51712, 10.10.10.5:443"}, 2, "10.0.0.4:443",
			netip.MustParseAddr("203.0.113.9")},
		{"RemoteAddr with no forwarded header", nil, 1, "192.0.2.7:1234",
			netip.MustParseAddr("192.0.2.7")},
		{"RemoteAddr when no hop is trusted", []string{"203.0.113.9"}, 0, "192.0.2.7:1234",
			netip.MustParseAddr("192.0.2.7")},
		{"a zone is stripped", nil, 1, "[fe80::1%eth0]:443",
			netip.MustParseAddr("fe80::1")},
		{"an IPv4-mapped trusted hop on its own header line is unmapped", []string{"9.9.9.9", "::ffff:203.0.113.9"}, 1, "10.0.0.4:443",
			netip.MustParseAddr("203.0.113.9")},
		{"an IPv6 hop stays IPv6", []string{"2001:db8::1"}, 1, "10.0.0.4:443",
			netip.MustParseAddr("2001:db8::1")},
		{"a hop that is not an address is the zero Addr", []string{"unknown"}, 1, "10.0.0.4:443",
			netip.Addr{}},
		{"a bracketed IPv6 hop with no port is unbracketed", []string{"[2001:db8::1]"}, 1, "10.0.0.4:443",
			netip.MustParseAddr("2001:db8::1")},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var got Identity
			reached := false
			resolver := stubResolver{id: Identity{TenantID: uuid.New(), UserID: uuid.New(), Source: preset}}
			h := requireActor(resolver, tc.hops)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				got, reached = identityFrom(r.Context())
				w.WriteHeader(http.StatusOK)
			}))
			r := httptest.NewRequest(http.MethodGet, "/api/me", nil)
			r.RemoteAddr = tc.remote
			for _, line := range tc.xff {
				r.Header.Add("X-Forwarded-For", line)
			}
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, r)
			req.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
			req.True(t, reached, "the handler never saw an identity")
			req.Equal(t, tc.want, got.Source)
		})
	}
}
