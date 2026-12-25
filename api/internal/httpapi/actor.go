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

type Identity struct {
	TenantID  uuid.UUID
	UserID    uuid.UUID
	Subject   uuid.UUID
	SessionID string
	Source    netip.Addr
}

type ActorResolver interface {
	Identify(ctx context.Context, r *http.Request) (Identity, error)
}

var (
	ErrUnauthenticated = errors.New("the request does not identify a user")
	ErrNotProvisioned  = errors.New("a valid token with no usable tenant claim")
	ErrAuthUnavailable = errors.New("the identity provider is unavailable")
)

type logAttrs interface{ LogAttrs() []any }

type logLevel interface{ LogLevel() slog.Level }

type identityKey struct{}

type clientKey struct{}

func clientFrom(ctx context.Context) string {
	c, _ := ctx.Value(clientKey{}).(string)
	return c
}

func sourceAddr(client string) netip.Addr {
	a, err := netip.ParseAddr(strings.TrimSuffix(strings.TrimPrefix(client, "["), "]"))
	if err != nil {
		return netip.Addr{}
	}
	return a.Unmap().WithZone("")
}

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
