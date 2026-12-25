//go:build devheader

package httpapi

import (
	"context"
	"fmt"
	"net/http"

	"github.com/google/uuid"
)

type HeaderActorResolver struct{}

func (HeaderActorResolver) Identify(_ context.Context, r *http.Request) (Identity, error) {
	tenantID, err := uuid.Parse(r.Header.Get("X-Tenant-ID"))
	if err != nil || tenantID == uuid.Nil {
		return Identity{}, fmt.Errorf("%w: X-Tenant-ID names no tenant", ErrUnauthenticated)
	}
	userID, err := uuid.Parse(r.Header.Get("X-User-ID"))
	if err != nil || userID == uuid.Nil {
		return Identity{}, fmt.Errorf("%w: X-User-ID names no user", ErrUnauthenticated)
	}
	return Identity{TenantID: tenantID, UserID: userID}, nil
}
