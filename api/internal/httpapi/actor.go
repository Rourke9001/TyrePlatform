package httpapi

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"net/netip"
	"strings"

	"github.com/google/uuid"
)

// Identity is who a request claims to be and where it came from. It carries
// no role: the role is read from app.app_user on every request, so a stale or
// forged claim cannot grant anything (ADR-0011). Exactly one of UserID and
// Subject is set. Source is set by requireActor, never by a resolver, is only
// as right as TRUSTED_PROXY_HOPS (D7), and is only recorded on audit rows
// (FR-AUD-002).
type Identity struct {
	TenantID  uuid.UUID  // the dev header, or the token's tenant claim: a hint RLS proves (ADR-0016)
	UserID    uuid.UUID  // dev resolver only
	Subject   uuid.UUID  // bearer resolver only: the Entra oid
	SessionID string     // bearer resolver only
	Source    netip.Addr // requireActor's client address; zero when it does not parse (TYRE-383)
}

// ActorResolver names the identity a request acts as. Its error wraps one of
// the three refusals below; any other error is a 500.
type ActorResolver interface {
	Identify(ctx context.Context, r *http.Request) (Identity, error)
}

// The refusals a resolver reports (ADR-0016). A 401 sends the client to sign
// in, so an identity provider that cannot be reached is a 503.
var (
	ErrUnauthenticated = errors.New("the request does not identify a user")
	ErrNotProvisioned  = errors.New("a valid token with no usable tenant claim")
	ErrAuthUnavailable = errors.New("the identity provider is unavailable")
)

// logAttrs is a resolver error that says what may be logged about it: the
// kid alone before the signature verifies, the verified claims after.
type logAttrs interface{ LogAttrs() []any }

// logLevel is a resolver error that knows how loud its log line should be.
type logLevel interface{ LogLevel() slog.Level }

type identityKey struct{}

// clientKey carries the client address to withActor's refusal log
// (FR-AUD-004) and submitRateLimit's address counter (NFR-SEC-007), so
// neither re-derives it from the proxy hop count.
type clientKey struct{}

func clientFrom(ctx context.Context) string {
	c, _ := ctx.Value(clientKey{}).(string)
	return c
}

// sourceAddr is the client address in the form app.audit_log.source_ip
// stores. PostgreSQL 16 refuses a zone in an inet and keeps an IPv4-mapped
// address as IPv6, so both are normalised here, as are the brackets a
// forwarded hop may carry with no port, which clientAddress's SplitHostPort
// leaves on. Anything that does not parse is the zero Addr, and the audit row
// records no address rather than the request failing (TYRE-383).
func sourceAddr(client string) netip.Addr {
	a, err := netip.ParseAddr(strings.TrimSuffix(strings.TrimPrefix(client, "["), "]"))
	if err != nil {
		return netip.Addr{}
	}
	return a.Unmap().WithZone("")
}

// requireActor refuses any request it cannot attribute to a user in a
// tenant. A nil resolver is a deployment with no AUTH_* configured: 503, not
// 401 (ADR-0016). Every refusal is logged with the client address, which is
// FR-AUD-004's record of a token the API refused.
func requireActor(resolver ActorResolver, trustedProxyHops int) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			client := clientAddress(r, trustedProxyHops)
			ctx := context.WithValue(r.Context(), clientKey{}, client)
			r = r.WithContext(ctx)
			if resolver == nil {
				writeError(ctx, w, http.StatusServiceUnavailable, codeAuthUnavailable, msgAuthUnavailable)
				return
			}
			id, err := resolver.Identify(ctx, r)
			if err == nil {
				// Set here and never by a resolver, so the audit row names the
				// address the rate limiter and the refusal log resolve, normalised
				// for inet (FR-AUD-002, NFR-SEC-007).
				id.Source = sourceAddr(client)
				noteTenant(ctx, id.TenantID)
				next.ServeHTTP(w, r.WithContext(context.WithValue(ctx, identityKey{}, id)))
				return
			}
			attrs := []any{"client", client}
			var la logAttrs
			hasAttrs := errors.As(err, &la)
			if hasAttrs {
				attrs = append(attrs, la.LogAttrs()...)
			} else {
				attrs = append(attrs, "err", err.Error())
			}
			switch {
			case errors.Is(err, ErrUnauthenticated):
				slog.WarnContext(ctx, "refusing an unidentified request", attrs...)
				writeError(ctx, w, http.StatusUnauthorized, codeUnauthorized, msgUnauthorized)
			case errors.Is(err, ErrNotProvisioned):
				slog.WarnContext(ctx, "refusing a token with no platform tenant", attrs...)
				writeError(ctx, w, http.StatusForbidden, codeNotProvisioned, msgNotProvisioned)
			case errors.Is(err, ErrAuthUnavailable):
				level := slog.LevelWarn
				var ll logLevel
				if errors.As(err, &ll) {
					level = ll.LogLevel()
				}
				slog.Log(ctx, level, "identity provider unavailable", attrs...)
				writeError(ctx, w, http.StatusServiceUnavailable, codeAuthUnavailable, msgAuthUnavailable)
			default:
				// A 500 is a resolver bug, not a refused token, so what failed is safe
				// to log even beside the resolver's own attributes.
				if hasAttrs {
					attrs = append(attrs, "err", err.Error())
				}
				slog.ErrorContext(ctx, "identity resolver failed", attrs...)
				writeError(ctx, w, http.StatusInternalServerError, codeInternal, msgInternal)
			}
		})
	}
}

func identityFrom(ctx context.Context) (Identity, bool) {
	id, ok := ctx.Value(identityKey{}).(Identity)
	return id, ok
}

// actorAttrs names the actor in a refusal log: the client address, the
// subject or the user id under the dev resolver, the tenant and the session
// (spec section 1, Logging a refusal). The identity field that is nil is
// omitted.
func actorAttrs(ctx context.Context, id Identity) []any {
	attrs := []any{"client", clientFrom(ctx), "tenant", id.TenantID}
	if id.Subject != uuid.Nil {
		attrs = append(attrs, "subject", id.Subject)
	}
	if id.UserID != uuid.Nil {
		attrs = append(attrs, "user", id.UserID)
	}
	return append(attrs, "session", id.SessionID)
}
