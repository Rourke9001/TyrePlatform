//go:build devheader

package main

import (
	"context"
	"log/slog"
	"net/http"

	"tyreplatform/api/internal/bearer"
	"tyreplatform/api/internal/httpapi"
)

func devHeaderEnabled(lookup func(string) (string, bool)) bool {
	if _, inContainerApps := lookup("CONTAINER_APP_NAME"); inContainerApps {
		return false
	}
	v, _ := lookup("APP_DEV_TENANT_HEADER")
	return v == "1"
}

func devResolver(lookup func(string) (string, bool), bearerResolver httpapi.ActorResolver, logger *slog.Logger) httpapi.ActorResolver {
	if !devHeaderEnabled(lookup) {
		return bearerResolver
	}
	logger.Warn("X-Tenant-ID/X-User-ID header resolver enabled; anyone who can send a header is anyone")
	if bearerResolver == nil {
		return httpapi.HeaderActorResolver{}
	}
	return routedResolver{bearer: bearerResolver, header: httpapi.HeaderActorResolver{}}
}

type routedResolver struct{ bearer, header httpapi.ActorResolver }

func (r routedResolver) Identify(ctx context.Context, req *http.Request) (httpapi.Identity, error) {
	if req.Header.Get(bearer.HeaderName) != "" {
		return r.bearer.Identify(ctx, req)
	}
	return r.header.Identify(ctx, req)
}
