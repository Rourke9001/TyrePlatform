package httpapi_test

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/httpapi"
)

func TestEveryTextLimitCountsCharacters(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, fleet := plantTenantWithVehicle(t, ctx, admin, "text-limits")
	orgAdmin := plantUser(t, ctx, admin, tenantID, auth.RoleOrgAdmin)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	var unit, config string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT id, configuration_id FROM app.vehicle WHERE tenant_id = $1 AND fleet_number = $2`,
		tenantID, fleet).Scan(&unit, &config))
	missing := uuid.NewString()

	for _, tt := range []struct {
		name        string
		method      string
		path        string
		body        func(text string) map[string]any
		refusal     string
		wantAtLimit int
	}{
		{"a new unit's fleet number", http.MethodPost, "/api/vehicles", func(text string) map[string]any {
			return map[string]any{"fleetNumber": text, "configurationId": config, "unitKind": "HORSE"}
		}, "fleetNumber is too long", http.StatusCreated},
		{"a unit's changed fleet number", http.MethodPatch, "/api/vehicles/" + unit, func(text string) map[string]any {
			return map[string]any{"fleetNumber": "p" + strings.TrimPrefix(text, "é"), "seen": map[string]any{"fleetNumber": fleet}}
		}, "fleetNumber is too long", http.StatusOK},
		{"a unit's tag", http.MethodPatch, "/api/vehicles/" + unit, func(text string) map[string]any {
			return map[string]any{"tags": []string{text}, "seen": map[string]any{"tags": []string{}}}
		}, "tags contains a name that is too long", http.StatusOK},
		{"a user's email", http.MethodPost, "/api/users", func(text string) map[string]any {
			return map[string]any{"email": strings.TrimSuffix(text, strings.Repeat("é", 16)) + "@example.invalid", "displayName": "Email", "role": "DRIVER"}
		}, "email is too long", http.StatusCreated},
		{"a user's name", http.MethodPost, "/api/users", func(text string) map[string]any {
			return map[string]any{"email": uuid.NewString() + "@example.invalid", "displayName": text, "role": "DRIVER"}
		}, "displayName is too long", http.StatusCreated},
		{"a removal reason", http.MethodPost, "/api/fitments/" + missing + "/remove", func(text string) map[string]any {
			return map[string]any{"reason": text, "treadMm": "8.0"}
		}, "reason is too long", http.StatusUnprocessableEntity},
		{"a void reason", http.MethodPost, "/api/inspections/" + missing + "/void", func(text string) map[string]any {
			return map[string]any{"reason": text}
		}, "reason is too long", http.StatusUnprocessableEntity},
		{"a retread report reference", http.MethodPost, "/api/retread-jobs/" + missing + "/return", func(text string) map[string]any {
			return map[string]any{"casingAccepted": true, "reportReference": text, "returnedOn": "2026-07-01"}
		}, "reportReference is too long", http.StatusUnprocessableEntity},
		{"a closing note", http.MethodPost, "/api/exceptions/" + missing + "/close", func(text string) map[string]any {
			return map[string]any{"note": text}
		}, "note is too long", http.StatusNotFound},
	} {
		t.Run(tt.name, func(t *testing.T) {
			try := func(characters int) (int, refusalBody) {
				body, err := json.Marshal(tt.body(strings.Repeat("é", characters)))
				require.NoError(t, err)
				rec := send(t, h, tt.method, tt.path, tenantID.String(), orgAdmin.String(), string(body))
				var ref refusalBody
				_ = json.Unmarshal(rec.Body.Bytes(), &ref)
				return rec.Code, ref
			}

			status, ref := try(201)
			require.Equal(t, http.StatusUnprocessableEntity, status)
			require.Equal(t, refusalBody{Code: "invalid_submission", Message: tt.refusal}, ref)

			status, ref = try(200)
			require.Equal(t, tt.wantAtLimit, status, ref.Message)
			require.NotEqual(t, "invalid_submission", ref.Code, ref.Message)
		})
	}
}
