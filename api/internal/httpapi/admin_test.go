package httpapi_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/httpapi"
	"tyreplatform/api/internal/store"
)

type axleConfigBody struct {
	ID        string `json:"id"`
	Code      string `json:"code"`
	Name      string `json:"name"`
	Version   int    `json:"version"`
	AxleCount int    `json:"axleCount"`
}

func TestAxleConfigurationsAreCapabilityGatedAndTenantScoped(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenantWithVehicle(t, ctx, admin, "axlecfg")
	otherID, _ := plantTenantWithVehicle(t, ctx, admin, "axlecfg-other")

	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	require.Equal(t, http.StatusForbidden,
		get(t, h, "/api/axle-configurations", tenantID.String(), driver.String()).Code)

	orgAdmin := plantUser(t, ctx, admin, tenantID, auth.RoleOrgAdmin)
	rec := get(t, h, "/api/axle-configurations", tenantID.String(), orgAdmin.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

	var configs []axleConfigBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &configs))
	require.Len(t, configs, 1, "the fixture plants exactly one configuration per tenant")
	require.Equal(t, "HTTPTEST", configs[0].Code)
	require.Equal(t, 2, configs[0].AxleCount)

	otherAdmin := plantUser(t, ctx, admin, otherID, auth.RoleOrgAdmin)
	rec = get(t, h, "/api/axle-configurations", otherID.String(), otherAdmin.String())
	require.Equal(t, http.StatusOK, rec.Code)
	var otherConfigs []axleConfigBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &otherConfigs))
	require.Len(t, otherConfigs, 1)
	require.NotEqual(t, configs[0].ID, otherConfigs[0].ID)
}

type createdVehicleBody struct {
	ID           string  `json:"id"`
	FleetNumber  string  `json:"fleetNumber"`
	Registration *string `json:"registration"`
	UnitKind     *string `json:"unitKind"`
	Status       string  `json:"status"`
}

type refusalBody struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func TestCreateVehicle(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenantWithVehicle(t, ctx, admin, "createveh")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	var configID string
	orgAdmin := plantUser(t, ctx, admin, tenantID, auth.RoleOrgAdmin)
	rec := get(t, h, "/api/axle-configurations", tenantID.String(), orgAdmin.String())
	var configs []axleConfigBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &configs))
	require.NotEmpty(t, configs)
	configID = configs[0].ID

	body := func(fleet string) string {
		return `{"fleetNumber":"` + fleet + `","registration":"CA123456",` +
			`"configurationId":"` + configID + `","unitKind":"HORSE"}`
	}

	t.Run("a driver is refused", func(t *testing.T) {
		driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
		rec := post(t, h, "/api/vehicles", tenantID.String(), driver.String(), body("REFUSED-1"))
		require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
	})

	t.Run("an org admin creates an active unit in their own tenant", func(t *testing.T) {
		rec := post(t, h, "/api/vehicles", tenantID.String(), orgAdmin.String(), body("NEW-1"))
		require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
		var created createdVehicleBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &created))
		require.Equal(t, "NEW-1", created.FleetNumber)
		require.NotEmpty(t, created.ID)
		require.NotNil(t, created.UnitKind)
		require.Equal(t, "HORSE", *created.UnitKind)
		require.Equal(t, "ACTIVE", created.Status)

		var createdBy string
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT created_by FROM app.vehicle WHERE id = $1`, created.ID).Scan(&createdBy))
		require.Equal(t, orgAdmin.String(), createdBy)
		var landedTenant string
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT tenant_id FROM app.vehicle WHERE id = $1`, created.ID).Scan(&landedTenant))
		require.Equal(t, tenantID.String(), landedTenant)
	})

	t.Run("a fleet number in use is a conflict", func(t *testing.T) {
		rec := post(t, h, "/api/vehicles", tenantID.String(), orgAdmin.String(), body("NEW-1"))
		require.Equal(t, http.StatusConflict, rec.Code)
		var refusal refusalBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &refusal))
		require.Equal(t, "fleet_number_taken", refusal.Code)
		require.NotContains(t, rec.Body.String(), "vehicle_tenant_id_fleet_number_key")
	})

	for _, tt := range []struct{ name, payload, wantMessage string }{
		{"no fleet number", `{"fleetNumber":"  ","configurationId":"` + configID + `","unitKind":"HORSE"}`, "fleetNumber is required"},
		{"no unit kind", `{"fleetNumber":"X1","configurationId":"` + configID + `"}`, "unitKind is required"},
		{"unknown unit kind", `{"fleetNumber":"X2","configurationId":"` + configID + `","unitKind":"SPACESHIP"}`, "unitKind must be one of HORSE, TRAILER, RIGID, LIGHT"},
		{"unparseable configuration", `{"fleetNumber":"X3","configurationId":"not-a-uuid","unitKind":"HORSE"}`, "configurationId must be a uuid"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			rec := post(t, h, "/api/vehicles", tenantID.String(), orgAdmin.String(), tt.payload)
			require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
			var ref refusalBody
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
			require.Equal(t, "invalid_submission", ref.Code)
			require.Equal(t, tt.wantMessage, ref.Message)
		})
	}

	t.Run("another tenant's configuration is refused", func(t *testing.T) {
		otherID, _ := plantTenantWithVehicle(t, ctx, admin, "createveh-other")
		otherAdmin := plantUser(t, ctx, admin, otherID, auth.RoleOrgAdmin)
		rec := get(t, h, "/api/axle-configurations", otherID.String(), otherAdmin.String())
		var otherConfigs []axleConfigBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &otherConfigs))
		rec = post(t, h, "/api/vehicles", tenantID.String(), orgAdmin.String(),
			`{"fleetNumber":"CROSS-1","configurationId":"`+otherConfigs[0].ID+`","unitKind":"HORSE"}`)
		require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
	})
}

func TestCreateVehicleDescriptionBoundedInRunes(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenantWithVehicle(t, ctx, admin, "runes")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	orgAdmin := plantUser(t, ctx, admin, tenantID, auth.RoleOrgAdmin)
	rec := get(t, h, "/api/axle-configurations", tenantID.String(), orgAdmin.String())
	var configs []axleConfigBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &configs))
	require.NotEmpty(t, configs)
	configID := configs[0].ID

	body := func(fleet, description string) string {
		b, err := json.Marshal(map[string]string{
			"fleetNumber":     fleet,
			"configurationId": configID,
			"unitKind":        "HORSE",
			"description":     description,
		})
		require.NoError(t, err)
		return string(b)
	}

	for _, tt := range []struct {
		name        string
		runes       int
		wantStatus  int
		wantMessage string
	}{
		{"200 runes at the bound", 200, http.StatusCreated, ""},
		{"201 runes over the bound", 201, http.StatusUnprocessableEntity, "description is too long"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			fleet := fmt.Sprintf("RUNES-%d-%s", tt.runes, uuid.NewString()[:8])
			rec := post(t, h, "/api/vehicles", tenantID.String(), orgAdmin.String(),
				body(fleet, strings.Repeat("ü", tt.runes)))
			require.Equal(t, tt.wantStatus, rec.Code, rec.Body.String())
			if tt.wantMessage != "" {
				var ref refusalBody
				require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
				require.Equal(t, tt.wantMessage, ref.Message)
			}
		})
	}
}

func TestWriteAimedAtAnotherTenantIsRefused(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantA, _ := plantTenantWithVehicle(t, ctx, admin, "withcheck-a")
	tenantB, _ := plantTenantWithVehicle(t, ctx, admin, "withcheck-b")

	var configB uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT id FROM app.axle_configuration WHERE tenant_id = $1`, tenantB).Scan(&configB))

	userA := plantUser(t, ctx, admin, tenantA, auth.RoleOrgAdmin)
	userB := plantUser(t, ctx, admin, tenantB, auth.RoleOrgAdmin)
	err := s.InActorTx(ctx, store.ActorKey{TenantID: tenantA, UserID: userA}, func(tx pgx.Tx, _ auth.Actor) error {
		_, err := tx.Exec(ctx,
			`INSERT INTO app.vehicle (tenant_id, fleet_number, configuration_id, unit_kind, created_by)
			 VALUES ($1, 'SMUGGLED', $2, 'HORSE', $3)`,
			tenantB, configB, userB)
		return err
	})
	require.Error(t, err, "a row aimed at another tenant was accepted")
	requireRowPolicyRefusal(t, err, "vehicle")

	var landed int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.vehicle WHERE fleet_number = 'SMUGGLED'`).Scan(&landed))
	require.Zero(t, landed)
}

type createdUserBody struct {
	ID          string  `json:"id"`
	Email       string  `json:"email"`
	DisplayName string  `json:"displayName"`
	Role        string  `json:"role"`
	StaffNumber *string `json:"staffNumber"`
	Active      bool    `json:"active"`
}

func TestCreateUser(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "createuser")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	orgAdmin := plantUser(t, ctx, admin, tenantID, auth.RoleOrgAdmin)
	email := "new-driver-" + uuid.NewString()[:8] + "@example.invalid"
	body := `{"email":"` + email + `","displayName":"New Driver",` +
		`"staffNumber":"SBX-9001","role":"DRIVER"}`

	t.Run("a technician is refused", func(t *testing.T) {
		technician := plantUser(t, ctx, admin, tenantID, auth.RoleTechnician)
		rec := post(t, h, "/api/users", tenantID.String(), technician.String(), body)
		require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
	})

	t.Run("an org admin creates an active user in their own tenant", func(t *testing.T) {
		rec := post(t, h, "/api/users", tenantID.String(), orgAdmin.String(), body)
		require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
		var created createdUserBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &created))
		require.Equal(t, email, created.Email)
		require.Equal(t, "DRIVER", created.Role)
		require.True(t, created.Active, "a created user is active; leaving is active=false and is not built here")
		var landedTenant string
		var mayNotSignInYet bool
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT tenant_id, subject IS NULL FROM app.app_user WHERE id = $1`, created.ID).
			Scan(&landedTenant, &mayNotSignInYet))
		require.Equal(t, tenantID.String(), landedTenant)
		require.True(t, mayNotSignInYet, "the web says so: nobody has linked their sign-in")
	})

	t.Run("an email in use is a conflict", func(t *testing.T) {
		rec := post(t, h, "/api/users", tenantID.String(), orgAdmin.String(), body)
		require.Equal(t, http.StatusConflict, rec.Code)
		var ref refusalBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
		require.Equal(t, "email_taken", ref.Code)
		require.NotContains(t, rec.Body.String(), "app_user_tenant_email_key")
	})

	for _, tt := range []struct{ name, payload, field string }{
		{"no email", `{"displayName":"X","role":"DRIVER"}`, "email"},
		{"no display name", `{"email":"a@example.invalid","role":"DRIVER"}`, "displayName"},
		{"unknown role", `{"email":"b@example.invalid","displayName":"X","role":"WIZARD"}`, "role"},
		{"a platform administrator", `{"email":"c@example.invalid","displayName":"No","role":"PLATFORM_ADMIN"}`, "role"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			rec := post(t, h, "/api/users", tenantID.String(), orgAdmin.String(), tt.payload)
			require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
			var ref refusalBody
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
			require.Equal(t, "invalid_submission", ref.Code)
			require.Contains(t, ref.Message, tt.field)
		})
	}
}

func TestWriteAimedAtAnotherTenantIsRefused_AppUser(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantA, _ := plantTenant(t, ctx, admin, "withcheck-appuser-a")
	tenantB, _ := plantTenant(t, ctx, admin, "withcheck-appuser-b")

	userA := plantUser(t, ctx, admin, tenantA, auth.RoleOrgAdmin)
	userB := plantUser(t, ctx, admin, tenantB, auth.RoleOrgAdmin)
	err := s.InActorTx(ctx, store.ActorKey{TenantID: tenantA, UserID: userA}, func(tx pgx.Tx, _ auth.Actor) error {
		_, err := tx.Exec(ctx,
			`INSERT INTO app.app_user (tenant_id, email, display_name, role, created_by)
			 VALUES ($1, 'smuggled@example.invalid', 'Smuggled', 'DRIVER'::app.user_role, $2)`,
			tenantB, userB)
		return err
	})
	require.Error(t, err, "a row aimed at another tenant was accepted")
	requireRowPolicyRefusal(t, err, "app_user")

	var landed int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.app_user WHERE email = 'smuggled@example.invalid'`).Scan(&landed))
	require.Zero(t, landed)
}

func TestAssignRoutesAreGone(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, horseID, _ := plantTenantWithHorseAndTrailer(t, ctx, admin, "assign-gone")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	driver := plantUser(t, ctx, admin, tenantID, auth.RoleDriver)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	path := "/api/vehicles/" + horseID.String() + "/drivers"
	require.Equal(t, http.StatusNotFound, get(t, h, path, tenantID.String(), controller.String()).Code)
	rec := post(t, h, path, tenantID.String(), controller.String(), fmt.Sprintf(`{"userId":%q}`, driver))
	require.Equal(t, http.StatusNotFound, rec.Code, rec.Body.String())
	var n int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.vehicle_driver WHERE tenant_id = $1`, tenantID).Scan(&n))
	require.Zero(t, n)
}

func TestTieredInvite(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenantWithVehicle(t, ctx, admin, "tiered")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	body := func(email, role string) string {
		return fmt.Sprintf(`{"email":%q,"displayName":"Someone","role":%q}`, email, role)
	}

	tests := []struct {
		name  string
		role  auth.Role
		makes string
		want  int
	}{
		{"controller invites a driver", auth.RoleController, "DRIVER", http.StatusCreated},
		{"depot manager invites a driver", auth.RoleDepotManager, "DRIVER", http.StatusCreated},
		{"controller may not invite an org admin", auth.RoleController, "ORG_ADMIN", http.StatusForbidden},
		{"controller may not invite a controller", auth.RoleController, "CONTROLLER", http.StatusForbidden},
		{"depot manager may not invite an org admin", auth.RoleDepotManager, "ORG_ADMIN", http.StatusForbidden},
		{"org admin invites any role", auth.RoleOrgAdmin, "ORG_ADMIN", http.StatusCreated},
		{"technician invites nobody", auth.RoleTechnician, "DRIVER", http.StatusForbidden},
		{"driver invites nobody", auth.RoleDriver, "DRIVER", http.StatusForbidden},
	}
	for i, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			actor := plantUser(t, ctx, admin, tenantID, tt.role)
			email := fmt.Sprintf("tiered-%d-%s@example.invalid", i, uuid.NewString()[:8])
			rec := post(t, h, "/api/users", tenantID.String(), actor.String(), body(email, tt.makes))
			require.Equal(t, tt.want, rec.Code, rec.Body.String())
			if tt.want != http.StatusCreated {
				return
			}
			var created userBody
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &created))
			var landedRole, landedTenant string
			require.NoError(t, admin.QueryRow(ctx,
				`SELECT role::text, tenant_id FROM app.app_user WHERE id = $1`, created.ID).
				Scan(&landedRole, &landedTenant))
			require.Equal(t, tt.makes, landedRole)
			require.Equal(t, tenantID.String(), landedTenant)
		})
	}
}

func TestOnlySomebodyWhoManagesUsersBringsAPersonBack(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "bring-back")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	plantStopped := func(t *testing.T, role auth.Role) (uuid.UUID, string) {
		t.Helper()
		suffix := uuid.NewString()[:8]
		email := "stopped-" + suffix + "@example.invalid"
		var id uuid.UUID
		require.NoError(t, admin.QueryRow(ctx,
			`INSERT INTO app.app_user (tenant_id, email, display_name, staff_number, role, active, subject)
			 VALUES ($1, $2, 'Thandi Left', $3, $4::app.user_role, false, gen_random_uuid()) RETURNING id`,
			tenantID, email, "SBX-"+suffix, string(role)).Scan(&id))
		return id, email
	}
	type person struct {
		DisplayName, Role, Subject string
		Active                     bool
		WholeRow                   string
		Changes, PeopleInTenant    int
	}
	read := func(t *testing.T, id uuid.UUID) person {
		t.Helper()
		rows, err := admin.Query(ctx,
			`SELECT u.display_name, u.role::text, u.subject::text, u.active, to_jsonb(u)::text,
			        (SELECT count(*) FROM app.audit_log a WHERE a.entity_id = u.id),
			        (SELECT count(*) FROM app.app_user p WHERE p.tenant_id = u.tenant_id)
			   FROM app.app_user u WHERE u.id = $1`, id)
		require.NoError(t, err)
		found, err := pgx.CollectExactlyOneRow(rows, pgx.RowToStructByPos[person])
		require.NoError(t, err)
		return found
	}
	send := func(t *testing.T, actor uuid.UUID, email string, reactivate bool) *httptest.ResponseRecorder {
		t.Helper()
		return post(t, h, "/api/users", tenantID.String(), actor.String(), fmt.Sprintf(
			`{"email":%q,"displayName":"Somebody Else","role":"DRIVER","staffNumber":"","reactivate":%t}`,
			email, reactivate))
	}

	spellings := []struct {
		name  string
		typed func(string) string
	}{
		{"as it is stored", func(email string) string { return email }},
		{"in capitals", strings.ToUpper},
		{"with spaces round it", func(email string) string { return "  " + email + " \n" }},
	}
	for _, inviter := range []auth.Role{auth.RoleController, auth.RoleDepotManager} {
		actor := plantUser(t, ctx, admin, tenantID, inviter)
		for _, former := range []auth.Role{auth.RoleDriver, auth.RoleOrgAdmin} {
			for _, spelling := range spellings {
				for _, reactivate := range []bool{false, true} {
					t.Run(fmt.Sprintf("FR-AUT-010 a %s may not bring back a %s, email %s, reactivate %t",
						inviter, former, spelling.name, reactivate), func(t *testing.T) {
						id, email := plantStopped(t, former)
						before := read(t, id)
						rec := send(t, actor, spelling.typed(email), reactivate)
						require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
						require.Equal(t, "reactivate_forbidden", errorCode(t, rec))
						require.Contains(t, rec.Body.String(), "Ask an organisation admin to bring them back.")
						require.Equal(t, before, read(t, id))
					})
				}
			}
		}
	}

	t.Run("FR-AUT-010 an organisation admin brings the same person back, with the name and role they send", func(t *testing.T) {
		id, email := plantStopped(t, auth.RoleOrgAdmin)
		before := read(t, id)
		rec := send(t, plantUser(t, ctx, admin, tenantID, auth.RoleOrgAdmin), email, true)
		require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
		var answer userBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &answer))
		require.Equal(t, id.String(), answer.ID)
		after := read(t, id)
		require.True(t, after.Active)
		require.Equal(t, "Somebody Else", after.DisplayName)
		require.Equal(t, "DRIVER", after.Role)
		require.Equal(t, before.Subject, after.Subject)
	})
}

func TestReactivateAnInactiveUser(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenantWithVehicle(t, ctx, admin, "rehire")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	orgAdmin := plantUser(t, ctx, admin, tenantID, auth.RoleOrgAdmin)

	email := "rehire-" + uuid.NewString()[:8] + "@example.invalid"
	create := fmt.Sprintf(
		`{"email":%q,"displayName":"Thandi First","role":"DRIVER","staffNumber":"BAC-4471"}`, email)

	rec := post(t, h, "/api/users", tenantID.String(), orgAdmin.String(), create)
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	var first userBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &first))
	require.NotNil(t, first.StaffNumber)
	require.Equal(t, "BAC-4471", *first.StaffNumber)

	rec = post(t, h, "/api/users", tenantID.String(), orgAdmin.String(), create)
	require.Equal(t, http.StatusConflict, rec.Code)
	require.Equal(t, "email_taken", errorCode(t, rec))

	_, err := admin.Exec(ctx, `UPDATE app.app_user SET active = false WHERE id = $1`, first.ID)
	require.NoError(t, err)

	rec = post(t, h, "/api/users", tenantID.String(), orgAdmin.String(), create)
	require.Equal(t, http.StatusConflict, rec.Code)
	require.Equal(t, "email_inactive", errorCode(t, rec))

	reactivate := fmt.Sprintf(
		`{"email":%q,"displayName":"Thandi Returned","role":"DRIVER","reactivate":true}`, email)
	rec = post(t, h, "/api/users", tenantID.String(), orgAdmin.String(), reactivate)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var again userBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &again))
	require.Equal(t, first.ID, again.ID, "a rehire is the same person, not a new row")
	require.True(t, again.Active)
	require.Equal(t, "Thandi Returned", again.DisplayName)
	require.NotNil(t, again.StaffNumber, "a rehire that omits staffNumber must not clear it")
	require.Equal(t, "BAC-4471", *again.StaffNumber, "the returning employee's identifier survives")

	rec = post(t, h, "/api/users", tenantID.String(), orgAdmin.String(), reactivate)
	require.Equal(t, http.StatusConflict, rec.Code)
	require.Equal(t, "email_taken", errorCode(t, rec))
}

func TestCreatingAndRehiringAUserIsAudited(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenantWithVehicle(t, ctx, admin, "user-audit")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	orgAdmin := plantUser(t, ctx, admin, tenantID, auth.RoleOrgAdmin)
	email := "audited-" + uuid.NewString()[:8] + "@example.invalid"

	rec := post(t, h, "/api/users", tenantID.String(), orgAdmin.String(),
		fmt.Sprintf(`{"email":%q,"displayName":"Thandi First","role":"DRIVER"}`, email))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	var person userBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &person))
	_, err := admin.Exec(ctx, `UPDATE app.app_user SET active = false WHERE id = $1`, person.ID)
	require.NoError(t, err)
	rec = post(t, h, "/api/users", tenantID.String(), orgAdmin.String(),
		fmt.Sprintf(`{"email":%q,"displayName":"Thandi Returned","role":"DRIVER","reactivate":true}`, email))
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

	type entry struct {
		Action                   string
		Actor                    *uuid.UUID
		ActiveBefore, NameBefore *string
		ActiveAfter, NameAfter   string
	}
	rows, err := admin.Query(ctx,
		`SELECT action, actor_id, before->>'active', before->>'display_name', after->>'active', after->>'display_name'
		   FROM app.audit_log
		  WHERE tenant_id = $1 AND entity_type = 'app_user' AND entity_id = $2 ORDER BY id`, tenantID, person.ID)
	require.NoError(t, err)
	got, err := pgx.CollectRows(rows, pgx.RowToStructByPos[entry])
	require.NoError(t, err)
	first, yes, no := "Thandi First", "true", "false"
	require.Equal(t, []entry{
		{"INSERT", &orgAdmin, nil, nil, "true", first},
		{"UPDATE", nil, &yes, &first, "false", first},
		{"UPDATE", &orgAdmin, &no, &first, "true", "Thandi Returned"},
	}, got)
}

func TestReactivateCollidesWithReusedStaffNumber(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenantWithVehicle(t, ctx, admin, "staffnum")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	orgAdmin := plantUser(t, ctx, admin, tenantID, auth.RoleOrgAdmin)

	aliceEmail := "alice-" + uuid.NewString()[:8] + "@example.invalid"
	create := fmt.Sprintf(
		`{"email":%q,"displayName":"Alice First","role":"DRIVER","staffNumber":"SBX-100"}`, aliceEmail)
	rec := post(t, h, "/api/users", tenantID.String(), orgAdmin.String(), create)
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	var alice userBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &alice))

	_, err := admin.Exec(ctx, `UPDATE app.app_user SET active = false WHERE id = $1`, alice.ID)
	require.NoError(t, err)

	bobEmail := "bob-" + uuid.NewString()[:8] + "@example.invalid"
	rec = post(t, h, "/api/users", tenantID.String(), orgAdmin.String(),
		fmt.Sprintf(`{"email":%q,"displayName":"Bob","role":"DRIVER","staffNumber":"SBX-100"}`, bobEmail))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())

	reactivate := fmt.Sprintf(
		`{"email":%q,"displayName":"Alice Returned","role":"DRIVER","reactivate":true}`, aliceEmail)
	rec = post(t, h, "/api/users", tenantID.String(), orgAdmin.String(), reactivate)
	require.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())
	require.Equal(t, "staff_number_taken", errorCode(t, rec))
	require.NotContains(t, rec.Body.String(), "one_active_staff_number_per_tenant")
}

func plantFormerUser(t *testing.T, ctx context.Context, admin *pgx.Conn, tenantID uuid.UUID, email string) uuid.UUID {
	t.Helper()
	var id uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.app_user (tenant_id, email, display_name, role, active)
		 VALUES ($1, $2, 'Their Person', 'DRIVER', false) RETURNING id`,
		tenantID, email).Scan(&id))
	return id
}

func TestReactivateCannotReachAnotherTenant(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	mine, _ := plantTenantWithVehicle(t, ctx, admin, "rehire-mine")
	theirs, _ := plantTenantWithVehicle(t, ctx, admin, "rehire-theirs")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	email := "cross-" + uuid.NewString()[:8] + "@example.invalid"
	victim := plantFormerUser(t, ctx, admin, theirs, email)

	mineAdmin := plantUser(t, ctx, admin, mine, auth.RoleOrgAdmin)
	rec := post(t, h, "/api/users", mine.String(), mineAdmin.String(),
		fmt.Sprintf(`{"email":%q,"displayName":"Mine","role":"DRIVER","reactivate":true}`, email))
	require.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())
	require.Equal(t, "nothing_to_reactivate", errorCode(t, rec))

	var stillInactive bool
	var owner uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT active, tenant_id FROM app.app_user WHERE id = $1`, victim).
		Scan(&stillInactive, &owner))
	require.False(t, stillInactive, "the other tenant's row must not have been reactivated")
	require.Equal(t, theirs, owner)

	var minted int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.app_user
		  WHERE tenant_id = $1 AND lower(email) = lower($2)`,
		mine, email).Scan(&minted))
	require.Zero(t, minted, "a refused reactivate must not create a user")
}

func TestCreateUserTakesAnEmailThatAnotherTenantHolds(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	mine, _ := plantTenant(t, ctx, admin, "same-email-mine")
	theirs, _ := plantTenant(t, ctx, admin, "same-email-theirs")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	email := "cross-" + uuid.NewString()[:8] + "@example.invalid"
	plantFormerUser(t, ctx, admin, theirs, email)
	mineAdmin := plantUser(t, ctx, admin, mine, auth.RoleOrgAdmin)

	rec := post(t, h, "/api/users", mine.String(), mineAdmin.String(),
		fmt.Sprintf(`{"email":%q,"displayName":"Mine","role":"DRIVER"}`, email))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	var created userBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &created))
	var landedTenant string
	var landedActive bool
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT tenant_id, active FROM app.app_user WHERE id = $1`, created.ID).
		Scan(&landedTenant, &landedActive))
	require.Equal(t, mine.String(), landedTenant)
	require.True(t, landedActive)
}

func TestReactivateWithNothingToRestoreRefuses(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenantWithVehicle(t, ctx, admin, "rehire-gone")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	orgAdmin := plantUser(t, ctx, admin, tenantID, auth.RoleOrgAdmin)

	email := "gone-" + uuid.NewString()[:8] + "@example.invalid"
	rec := post(t, h, "/api/users", tenantID.String(), orgAdmin.String(),
		fmt.Sprintf(`{"email":%q,"displayName":"Nobody","role":"DRIVER","reactivate":true}`, email))
	require.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())
	require.Equal(t, "nothing_to_reactivate", errorCode(t, rec))

	var minted int
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*) FROM app.app_user
		  WHERE tenant_id = $1 AND lower(email) = lower($2)`,
		tenantID, email).Scan(&minted))
	require.Zero(t, minted, "a refused reactivate must not create a user")

	rec = post(t, h, "/api/users", tenantID.String(), orgAdmin.String(),
		fmt.Sprintf(`{"email":%q,"displayName":"Somebody New","role":"DRIVER"}`, email))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
}

func TestReactivateClearsAnExplicitlyBlankStaffNumber(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenantWithVehicle(t, ctx, admin, "rehire-clear")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	orgAdmin := plantUser(t, ctx, admin, tenantID, auth.RoleOrgAdmin)

	email := "clear-" + uuid.NewString()[:8] + "@example.invalid"
	rec := post(t, h, "/api/users", tenantID.String(), orgAdmin.String(),
		fmt.Sprintf(`{"email":%q,"displayName":"Nomsa","role":"DRIVER","staffNumber":"BAC-9001"}`, email))
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	var first userBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &first))

	_, err := admin.Exec(ctx, `UPDATE app.app_user SET active = false WHERE id = $1`, first.ID)
	require.NoError(t, err)

	rec = post(t, h, "/api/users", tenantID.String(), orgAdmin.String(),
		fmt.Sprintf(`{"email":%q,"displayName":"Nomsa Returned","role":"DRIVER","staffNumber":"","reactivate":true}`, email))
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())

	var cleared *string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT staff_number FROM app.app_user WHERE id = $1`, first.ID).Scan(&cleared))
	require.Nil(t, cleared, "an explicitly blank staffNumber clears the column")
}

func TestRehireEmailDiffersOnlyInCase(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenantWithVehicle(t, ctx, admin, "rehire-case")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	orgAdmin := plantUser(t, ctx, admin, tenantID, auth.RoleOrgAdmin)

	suffix := uuid.NewString()[:8]
	stored := "thandi-" + suffix + "@example.invalid"
	retyped := "Thandi-" + suffix + "@Example.INVALID"

	var original uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.app_user (tenant_id, email, display_name, role, active)
		 VALUES ($1, $2, 'Thandi Left', 'DRIVER', false) RETURNING id`,
		tenantID, stored).Scan(&original))

	create := fmt.Sprintf(
		`{"email":%q,"displayName":"Thandi Returned","role":"DRIVER"}`, retyped)
	rec := post(t, h, "/api/users", tenantID.String(), orgAdmin.String(), create)
	require.Equal(t, http.StatusConflict, rec.Code, rec.Body.String())
	require.Equal(t, "email_inactive", errorCode(t, rec))

	reactivate := fmt.Sprintf(
		`{"email":%q,"displayName":"Thandi Returned","role":"DRIVER","reactivate":true}`, retyped)
	rec = post(t, h, "/api/users", tenantID.String(), orgAdmin.String(), reactivate)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var again userBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &again))
	require.Equal(t, original.String(), again.ID, "a case-variant rehire is the same person")
	require.True(t, again.Active)

	var rows int
	var keptEmail string
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT count(*), min(email) FROM app.app_user
		  WHERE tenant_id = $1 AND lower(email) = lower($2)`,
		tenantID, retyped).Scan(&rows, &keptEmail))
	require.Equal(t, 1, rows, "the rehire must not have minted a second row")
	require.Equal(t, stored, keptEmail)
}

type userBody struct {
	ID          string  `json:"id"`
	Email       string  `json:"email"`
	DisplayName string  `json:"displayName"`
	Role        string  `json:"role"`
	StaffNumber *string `json:"staffNumber"`
	Active      bool    `json:"active"`
}

func errorCode(t *testing.T, rec *httptest.ResponseRecorder) string {
	t.Helper()
	var body refusalBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &body), rec.Body.String())
	return body.Code
}

func TestAUnitWithNoHomeDepotIsHiddenFromADepotActor(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "unhomed-unit")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	own := plantDepotWithVehicle(t, ctx, admin, tenantID)
	manager := plantUser(t, ctx, admin, tenantID, auth.RoleDepotManager)
	joinDepot(t, ctx, admin, tenantID, manager, own.Depot)
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)

	var unhomed uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.vehicle (tenant_id, fleet_number, configuration_id, unit_kind)
		 VALUES ($1, $2, $3, 'HORSE'::app.unit_kind) RETURNING id`,
		tenantID, "NULLHOME-"+uuid.NewString()[:8], own.Config).Scan(&unhomed))
	rec := get(t, h, "/api/vehicles/"+unhomed.String(), tenantID.String(), manager.String())
	require.Equal(t, http.StatusNotFound, rec.Code, rec.Body.String())
	rec = get(t, h, "/api/vehicles/"+unhomed.String(), tenantID.String(), controller.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
}

func TestCreateVehicleRequiresAHomeDepotFromADepotActor(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "createvehdepot")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	var configID uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.axle_configuration (tenant_id, code, name, axle_count)
		 VALUES ($1, 'CREATEVEHDEPOT', 'depot create test rig', 2) RETURNING id`,
		tenantID).Scan(&configID))

	ownDepot := plantDepotWithVehicle(t, ctx, admin, tenantID).Depot
	otherDepot := plantDepotWithVehicle(t, ctx, admin, tenantID).Depot

	manager := plantUser(t, ctx, admin, tenantID, auth.RoleDepotManager)
	joinDepot(t, ctx, admin, tenantID, manager, ownDepot)
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)

	body := func(fleet, homeDepotJSON string) string {
		return `{"fleetNumber":"` + fleet + `","configurationId":"` + configID.String() +
			`","unitKind":"HORSE"` + homeDepotJSON + `}`
	}

	t.Run("no home depot is refused", func(t *testing.T) {
		rec := post(t, h, "/api/vehicles", tenantID.String(), manager.String(), body("NOHOME-1", ""))
		require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
		var ref refusalBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
		require.Equal(t, "invalid_submission", ref.Code)
		require.Contains(t, ref.Message, "is required when you manage a depot")
	})

	t.Run("a depot the actor does not belong to is refused", func(t *testing.T) {
		rec := post(t, h, "/api/vehicles", tenantID.String(), manager.String(),
			body("NOHOME-2", `,"homeDepotId":"`+otherDepot.String()+`"`))
		require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
		var ref refusalBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
		require.Equal(t, "invalid_submission", ref.Code)
		require.Contains(t, ref.Message, "must be one of your own depots")
	})

	t.Run("the actor's own depot is stored", func(t *testing.T) {
		rec := post(t, h, "/api/vehicles", tenantID.String(), manager.String(),
			body("HOME-1", `,"homeDepotId":"`+ownDepot.String()+`"`))
		require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
		var created createdVehicleBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &created))
		var landedHome uuid.UUID
		require.NoError(t, admin.QueryRow(ctx,
			`SELECT home_depot_id FROM app.vehicle WHERE id = $1`, created.ID).Scan(&landedHome))
		require.Equal(t, ownDepot, landedHome)
	})

	t.Run("a controller may leave it out", func(t *testing.T) {
		rec := post(t, h, "/api/vehicles", tenantID.String(), controller.String(), body("CTL-1", ""))
		require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	})
	t.Run("a controller may name one", func(t *testing.T) {
		rec := post(t, h, "/api/vehicles", tenantID.String(), controller.String(),
			body("CTL-2", `,"homeDepotId":"`+ownDepot.String()+`"`))
		require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	})
}
