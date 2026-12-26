package httpapi

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/store"
)

func TestRateLimiterAllowsUpToTheLimitThenRefuses(t *testing.T) {
	l := newRateLimiter(2)
	now := time.Now()

	got := []bool{
		l.allow("acct-1", now),
		l.allow("acct-1", now),
		l.allow("acct-1", now),
		l.allow("acct-1", now),
	}
	require.Equal(t, []bool{true, true, false, false}, got)
}

func TestRateLimiterWindowTurnsOver(t *testing.T) {
	l := newRateLimiter(1)
	now := time.Now()

	require.True(t, l.allow("acct-1", now))
	require.False(t, l.allow("acct-1", now), "second request in the same minute is over the limit of 1")
	require.True(t, l.allow("acct-1", now.Add(61*time.Second)),
		"a new minute must not still be refusing on the previous one's overflow")
}

func submitThrough(limiter func(http.Handler) http.Handler) func(id store.ActorKey, client string) int {
	h := limiter(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	return func(id store.ActorKey, client string) int {
		req := httptest.NewRequest(http.MethodPost, "/api/inspections", nil)
		ctx := context.WithValue(req.Context(), clientKey{}, client)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req.WithContext(context.WithValue(ctx, actorCtxKey{}, id)))
		return rec.Code
	}
}

func newAccount() store.ActorKey {
	return store.ActorKey{TenantID: uuid.New(), UserID: uuid.New()}
}

func TestSubmitRateLimitCountsTheAccountAndTheAddress(t *testing.T) {
	allowed, refused := http.StatusOK, http.StatusTooManyRequests
	want := []int{allowed, allowed, refused}

	t.Run("one account over many addresses", func(t *testing.T) {
		send := submitThrough(submitRateLimit(newRateLimiter(2), newRateLimiter(100)))
		id := newAccount()
		require.Equal(t, want, []int{send(id, "203.0.113.1"), send(id, "203.0.113.2"), send(id, "203.0.113.3")})
	})
	t.Run("many accounts on one address", func(t *testing.T) {
		send := submitThrough(submitRateLimit(newRateLimiter(100), newRateLimiter(2)))
		require.Equal(t, want, []int{
			send(newAccount(), "203.0.113.1"), send(newAccount(), "203.0.113.1"), send(newAccount(), "203.0.113.1"),
		})
	})
	t.Run("a request over the account's limit still counts against the address", func(t *testing.T) {
		send := submitThrough(submitRateLimit(newRateLimiter(1), newRateLimiter(3)))
		id := newAccount()
		require.Equal(t, []int{allowed, refused, refused},
			[]int{send(id, "203.0.113.1"), send(id, "203.0.113.1"), send(id, "203.0.113.1")})
		require.Equal(t, refused, send(newAccount(), "203.0.113.1"))
		require.Equal(t, allowed, send(newAccount(), "203.0.113.2"))
	})
}

func TestClientAddressUsesRightmostForwardedForHop(t *testing.T) {
	tests := []struct {
		name        string
		xff         []string
		trustedHops int
		remote      string
		want        string
	}{
		{
			name:        "single hop with a port is stripped to the host",
			xff:         []string{"203.0.113.9:51712"},
			trustedHops: 1,
			remote:      "10.0.0.4:443",
			want:        "203.0.113.9",
		},
		{
			name:        "a forged leftmost entry within one line is ignored in favour of the trusted rightmost one",
			xff:         []string{"9.9.9.9, 203.0.113.9:51712"},
			trustedHops: 1,
			remote:      "10.0.0.4:443",
			want:        "203.0.113.9",
		},
		{
			name:        "a forged entry on its own EARLIER header line is ignored in favour of the real LAST line",
			xff:         []string{"9.9.9.9", "203.0.113.9:51712"},
			trustedHops: 1,
			remote:      "10.0.0.4:443",
			want:        "203.0.113.9",
		},
		{
			name:        "no header falls back to RemoteAddr",
			xff:         nil,
			trustedHops: 1,
			remote:      "192.0.2.7:1234",
			want:        "192.0.2.7",
		},
		{
			name:        "a header present but blank falls back to RemoteAddr",
			xff:         []string{"   "},
			trustedHops: 1,
			remote:      "192.0.2.7:1234",
			want:        "192.0.2.7",
		},
		{
			name:        "two trusted hops (an L7 hop in front of the ingress) picks second-from-right",
			xff:         []string{"9.9.9.9, 203.0.113.9:51712, 10.10.10.5:443"},
			trustedHops: 2,
			remote:      "10.0.0.4:443",
			want:        "203.0.113.9",
		},
		{
			name:        "fewer entries than the configured trusted-hop count falls back to RemoteAddr",
			xff:         []string{"203.0.113.9:51712"},
			trustedHops: 2,
			remote:      "192.0.2.7:1234",
			want:        "192.0.2.7",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			hreq := httptest.NewRequest(http.MethodPost, "/api/inspections", nil)
			hreq.RemoteAddr = tt.remote
			for _, line := range tt.xff {
				hreq.Header.Add("X-Forwarded-For", line)
			}
			require.Equal(t, tt.want, clientAddress(hreq, tt.trustedHops))
		})
	}
}

func TestSubmitRateLimitKeysAddressOnRightmostForwardedForHop(t *testing.T) {
	limiter := submitRateLimit(newRateLimiter(100), newRateLimiter(2))
	h := requireActor(HeaderActorResolver{}, 1)(limiter(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	})))

	send := func(forwardedFor string) int {
		hreq := httptest.NewRequest(http.MethodPost, "/api/inspections", nil)
		hreq.RemoteAddr = "10.0.0.4:443"
		if forwardedFor != "" {
			hreq.Header.Set("X-Forwarded-For", forwardedFor)
		}
		hreq.Header.Set("X-Tenant-ID", uuid.NewString())
		hreq.Header.Set("X-User-ID", uuid.NewString())
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, hreq)
		return rec.Code
	}

	require.Equal(t, http.StatusOK, send("9.9.9.9, 203.0.113.9:1"))
	require.Equal(t, http.StatusOK, send("8.8.8.8, 203.0.113.9:2"),
		"a different forged leftmost entry shares the same rightmost hop, and so the same address bucket")
	require.Equal(t, http.StatusTooManyRequests, send("7.7.7.7, 203.0.113.9:3"),
		"the third request against the unchanged rightmost hop exceeds the two-per-minute address limit")
	require.Equal(t, http.StatusOK, send("203.0.113.50:1"),
		"a genuinely different rightmost hop is a fresh address bucket")
}

func TestSubmitRateLimitKeysAddressOnTheBoundClient(t *testing.T) {
	limiter := submitRateLimit(newRateLimiter(100), newRateLimiter(1))
	h := limiter(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))

	send := func(client, remoteAddr string) int {
		hreq := httptest.NewRequest(http.MethodPost, "/api/inspections", nil)
		hreq.RemoteAddr = remoteAddr
		ctx := context.WithValue(hreq.Context(), clientKey{}, client)
		id := store.ActorKey{TenantID: uuid.New(), UserID: uuid.New()}
		hreq = hreq.WithContext(context.WithValue(ctx, actorCtxKey{}, id))
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, hreq)
		return rec.Code
	}

	require.Equal(t, http.StatusOK, send("203.0.113.1", "10.0.0.4:443"))
	require.Equal(t, http.StatusOK, send("203.0.113.2", "10.0.0.4:443"),
		"a different bound client is a different bucket, over the same socket")
	require.Equal(t, http.StatusTooManyRequests, send("203.0.113.1", "10.0.0.5:443"),
		"the same bound client is the same bucket, over a different socket")
}

func TestSubmitRateLimitMiddlewareRefusesOverLimit(t *testing.T) {
	limiter := submitRateLimit(newRateLimiter(2), newRateLimiter(100))
	h := limiter(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))

	id := store.ActorKey{TenantID: uuid.New(), UserID: uuid.New()}
	var codes []int
	var lastRec *httptest.ResponseRecorder
	for i := 0; i < 4; i++ {
		hreq := httptest.NewRequest(http.MethodPost, "/api/inspections", nil)
		hreq = hreq.WithContext(context.WithValue(hreq.Context(), actorCtxKey{}, id))
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, hreq)
		codes = append(codes, rec.Code)
		lastRec = rec
	}
	require.Equal(t,
		[]int{http.StatusOK, http.StatusOK, http.StatusTooManyRequests, http.StatusTooManyRequests},
		codes)
	require.Equal(t, "60", lastRec.Header().Get("Retry-After"),
		"Retry-After must derive from the window constant, not repeat a literal")
}

func TestSubmitRateLimitRefusesWithoutIdentity(t *testing.T) {
	limiter := submitRateLimit(newRateLimiter(10), newRateLimiter(10))
	h := limiter(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))

	hreq := httptest.NewRequest(http.MethodPost, "/api/inspections", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, hreq)

	require.Equal(t, http.StatusInternalServerError, rec.Code)
}

func TestRequireActorRunsBeforeInlineRateLimitMiddleware(t *testing.T) {
	router := chi.NewRouter()
	limiter := submitRateLimit(newRateLimiter(10), newRateLimiter(10))
	router.Route("/api", func(r chi.Router) {
		r.Use(requireActor(HeaderActorResolver{}, 1))
		r.With(limiter).Post("/inspections", func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusOK)
		})
	})

	hreq := httptest.NewRequest(http.MethodPost, "/api/inspections", nil)
	hreq.Header.Set("X-Tenant-ID", uuid.NewString())
	hreq.Header.Set("X-User-ID", uuid.NewString())
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, hreq)

	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
}

func TestSubmitRateLimitGivesEachBearerAccountItsOwnBucket(t *testing.T) {
	tenant, subject := uuid.New(), uuid.New()
	tests := []struct {
		name string
		ids  []store.ActorKey
	}{
		{"each subject in one tenant", []store.ActorKey{
			{TenantID: tenant, EntraObjectID: uuid.New(), SessionID: "sid:a"},
			{TenantID: tenant, EntraObjectID: uuid.New(), SessionID: "sid:b"},
		}},
		{"one subject in each tenant", []store.ActorKey{
			{TenantID: uuid.New(), EntraObjectID: subject, SessionID: "sid:a"},
			{TenantID: uuid.New(), EntraObjectID: subject, SessionID: "sid:b"},
			{TenantID: uuid.New(), EntraObjectID: subject, SessionID: "sid:c"},
		}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			limiter := submitRateLimit(newRateLimiter(1), newRateLimiter(100))
			h := limiter(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(http.StatusOK)
			}))
			var codes, want []int
			for _, id := range tt.ids {
				hreq := httptest.NewRequest(http.MethodPost, "/api/inspections", nil)
				hreq = hreq.WithContext(context.WithValue(hreq.Context(), actorCtxKey{}, id))
				rec := httptest.NewRecorder()
				h.ServeHTTP(rec, hreq)
				codes = append(codes, rec.Code)
				want = append(want, http.StatusOK)
			}
			require.Equal(t, want, codes)
		})
	}
}
