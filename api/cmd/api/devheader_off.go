//go:build !devheader

package main

import (
	"log/slog"

	"tyreplatform/api/internal/httpapi"
)

func devResolver(_ func(string) (string, bool), bearerResolver httpapi.ActorResolver, _ *slog.Logger) httpapi.ActorResolver {
	return bearerResolver
}
