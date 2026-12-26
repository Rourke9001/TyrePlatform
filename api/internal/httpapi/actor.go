package httpapi

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"net/netip"
	"strings"

	"github.com/google/uuid"

	"tyreplatform/api/internal/store"
)

type Identity struct {
	TenantID      uuid.UUID
	UserID        uuid.UUID
	EntraObjectID uuid.UUID
	SessionID     string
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

type actorCtxKey struct{}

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
				noteTenant(ctx, id.TenantID)
				next.ServeHTTP(w, r.WithContext(context.WithValue(ctx, actorCtxKey{}, store.ActorKey{
					TenantID:      id.TenantID,
					UserID:        id.UserID,
					EntraObjectID: id.EntraObjectID,
					SessionID:     id.SessionID,
					Source:        sourceAddr(client),
				})))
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

func actorKeyFrom(ctx context.Context) (store.ActorKey, bool) {
	key, ok := ctx.Value(actorCtxKey{}).(store.ActorKey)
	return key, ok
}

func actorAttrs(ctx context.Context, key store.ActorKey) []any {
	attrs := []any{"client", clientFrom(ctx), "tenant", key.TenantID}
	if key.EntraObjectID != uuid.Nil {
		attrs = append(attrs, "subject", key.EntraObjectID)
	}
	if key.UserID != uuid.Nil {
		attrs = append(attrs, "user", key.UserID)
	}
	return append(attrs, "session", key.SessionID)
}
