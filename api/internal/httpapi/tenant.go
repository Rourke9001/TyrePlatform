package httpapi

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"

	"github.com/jackc/pgx/v5"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/store"
)

type meJSON struct {
	UserID            string   `json:"userId"`
	TenantID          string   `json:"tenantId"`
	DisplayName       string   `json:"displayName"`
	Role              string   `json:"role"`
	Capabilities      []string `json:"capabilities"`
	Depots            []string `json:"depots"`
	Scope             string   `json:"scope"`
	Timezone          string   `json:"timezone"`
	DisplayCodePolicy string   `json:"displayCodePolicy"`
	Currency          string   `json:"currency"`
	PressureUnit      string   `json:"pressureUnit"`
	DistanceUnit      string   `json:"distanceUnit"`
}

func me(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		var body meJSON
		ok := withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			body = meJSON{
				UserID:       a.UserID.String(),
				DisplayName:  a.DisplayName,
				Role:         string(a.Role),
				Capabilities: []string{},
				Depots:       []string{},
				Scope:        scopeName(a.Scope()),
			}
			if err := tx.QueryRow(ctx,
				`SELECT app.current_tenant_id()::text, timezone, display_code_policy,
				        currency::text, pressure_unit, distance_unit
				   FROM app.tenant WHERE id = app.current_tenant_id()`).
				Scan(&body.TenantID, &body.Timezone, &body.DisplayCodePolicy,
					&body.Currency, &body.PressureUnit, &body.DistanceUnit); err != nil {
				return fmt.Errorf("reading the tenant's settings: %w", err)
			}
			for _, c := range a.Capabilities() {
				body.Capabilities = append(body.Capabilities, string(c))
			}
			for _, d := range a.DepotIDs {
				body.Depots = append(body.Depots, d.String())
			}
			return nil
		})
		if !ok {
			return
		}

		writeJSON(ctx, w, body)
	}
}

func scopeName(s auth.Scope) string {
	if s == auth.ScopeTenant {
		return "TENANT"
	}
	return "DEPOT"
}

const defaultPrimaryColor = "#14586E"

type brandingJSON struct {
	DisplayName  string  `json:"displayName"`
	PrimaryColor string  `json:"primaryColor"`
	LogoURL      *string `json:"logoUrl"`
}

func orgBranding(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		var b brandingJSON
		ok := withActor(w, r, s, func(tx pgx.Tx, _ auth.Actor) error {
			var raw []byte
			err := tx.QueryRow(ctx,
				`SELECT value FROM app.configuration
				  WHERE key = 'branding' AND effective_from <= now()
				  ORDER BY effective_from DESC LIMIT 1`).Scan(&raw)
			if err == nil {
				return json.Unmarshal(raw, &b)
			}
			if !errors.Is(err, pgx.ErrNoRows) {
				return err
			}
			if err := tx.QueryRow(ctx,
				`SELECT name FROM app.tenant WHERE id = app.current_tenant_id()`).Scan(&b.DisplayName); err != nil {
				return fmt.Errorf("reading tenant name for branding fallback: %w", err)
			}
			b.PrimaryColor = defaultPrimaryColor
			return nil
		})
		if !ok {
			return
		}

		writeJSON(ctx, w, b)
	}
}
