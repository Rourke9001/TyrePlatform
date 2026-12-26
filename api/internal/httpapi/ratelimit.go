package httpapi

import (
	"log/slog"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"tyreplatform/api/internal/store"
)

// Drivers at one depot often share one public address, so an address gets ten
// times an account's limit.
const (
	accountSubmitsPerMinute = 60
	addressSubmitsPerMinute = 10 * accountSubmitsPerMinute
	rateLimitWindow         = time.Minute
)

// A 26-position rig at two photographs a position is 52 uploads, and a retry
// pass doubles that.
const (
	accountPhotosPerMinute = 120
	addressPhotosPerMinute = 10 * accountPhotosPerMinute
)

// Counts live in this replica, so each running replica allows the full limit.
// Requests on both sides of a window's edge can reach twice the limit within a
// minute.
type rateLimiter struct {
	mu      sync.Mutex
	perMin  int
	windows map[string]*rateWindow
}

type rateWindow struct {
	start time.Time
	count int
}

func newRateLimiter(perMinute int) *rateLimiter {
	return &rateLimiter{perMin: perMinute, windows: make(map[string]*rateWindow)}
}

func (l *rateLimiter) allow(key string, now time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()

	for k, w := range l.windows {
		if now.Sub(w.start) > 2*rateLimitWindow {
			delete(l.windows, k)
		}
	}

	w, seen := l.windows[key]
	if !seen || now.Sub(w.start) >= rateLimitWindow {
		l.windows[key] = &rateWindow{start: now, count: 1}
		return true
	}
	w.count++
	return w.count <= l.perMin
}

func submitRateLimit(account, address *rateLimiter) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			key, ok := actorKeyFrom(r.Context())
			if !ok {
				slog.ErrorContext(r.Context(), "rate limiter reached with no bound actor")
				writeError(r.Context(), w, http.StatusInternalServerError, codeInternal, msgInternal)
				return
			}

			host := clientFrom(r.Context())

			now := time.Now()
			// Count both before refusing, so a request that one counter refuses
			// still counts against the other.
			accountOK := account.allow(accountKey(key), now)
			addressOK := address.allow(host, now)
			if !accountOK || !addressOK {
				w.Header().Set("Retry-After", strconv.Itoa(int(rateLimitWindow.Seconds())))
				writeError(r.Context(), w, http.StatusTooManyRequests, codeRateLimited, "too many requests")
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

func accountKey(key store.ActorKey) string {
	if key.EntraObjectID != uuid.Nil {
		return key.TenantID.String() + "/subject/" + key.EntraObjectID.String()
	}
	return key.TenantID.String() + "/user/" + key.UserID.String()
}

func clientAddress(r *http.Request, trustedProxyHops int) string {
	hops := forwardedHops(r)
	if trustedProxyHops >= 1 && len(hops) >= trustedProxyHops {
		hop := hops[len(hops)-trustedProxyHops]
		if host, _, err := net.SplitHostPort(hop); err == nil {
			return host
		}
		return hop
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

func forwardedHops(r *http.Request) []string {
	var hops []string
	for _, line := range r.Header.Values("X-Forwarded-For") {
		for _, hop := range strings.Split(line, ",") {
			if h := strings.TrimSpace(hop); h != "" {
				hops = append(hops, h)
			}
		}
	}
	return hops
}
