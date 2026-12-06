package httpapi_test

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/httpapi"
)

// The four moves over HTTP (TYRE-243 D8): acknowledge, mark actioned, close
// and assign, gated on ManageExceptions and the actor's depots.

type moveBody struct {
	Exception struct {
		State          string     `json:"state"`
		AcknowledgedAt *string    `json:"acknowledgedAt"`
		ActionedAt     *string    `json:"actionedAt"`
		ClosedAt       *string    `json:"closedAt"`
		AssigneeID     *uuid.UUID `json:"assigneeId"`
	} `json:"exception"`
	ActionNote     *string           `json:"actionNote"`
	ResolutionNote *string           `json:"resolutionNote"`
	ClosedBecause  *string           `json:"closedBecause"`
	Moves          []string          `json:"moves"`
	Timeline       []json.RawMessage `json:"timeline"`
}

func recordOn(t *testing.T, ctx context.Context, admin *pgx.Conn, f depotFixture, vehicle uuid.UUID) uuid.UUID {
	t.Helper()
	var id uuid.UUID
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT id FROM app.exception WHERE tenant_id = $1 AND vehicle_id = $2`, f.Tenant, vehicle).Scan(&id))
	return id
}

// The routes and a body each accepts on an open record.
var moveRoutes = []struct{ path, body string }{
	{"acknowledge", ``},
	{"action", `{"note": null}`},
	{"close", `{"note": "replaced"}`},
	{"assignee", `{"userId": null}`},
}

func TestExceptionMovesAreCapabilityGated(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	f := plantDepotFixture(t, ctx, admin, "moves-gate")
	id := recordOn(t, ctx, admin, f, f.VehicleA)
	for _, role := range []auth.Role{auth.RoleTechnician, auth.RoleDriver} {
		user := plantUser(t, ctx, admin, f.Tenant, role)
		assignDepot(t, ctx, admin, f.Tenant, user, f.DepotA)
		for _, m := range moveRoutes {
			rec := post(t, h, "/api/exceptions/"+id.String()+"/"+m.path, f.Tenant.String(), user.String(), m.body)
			require.Equal(t, http.StatusForbidden, rec.Code, "%s %s: %s", role, m.path, rec.Body.String())
			var ref refusalBody
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref))
			require.Equal(t, "forbidden", ref.Code)
		}
	}
	for _, role := range []auth.Role{auth.RoleController, auth.RoleDepotManager, auth.RoleOrgAdmin} {
		g := plantDepotFixture(t, ctx, admin, "moves-gate-"+strings.ToLower(string(role)))
		user := plantUser(t, ctx, admin, g.Tenant, role)
		assignDepot(t, ctx, admin, g.Tenant, user, g.DepotA)
		rec := post(t, h, "/api/exceptions/"+recordOn(t, ctx, admin, g, g.VehicleA).String()+"/acknowledge",
			g.Tenant.String(), user.String(), ``)
		require.Equal(t, http.StatusOK, rec.Code, "%s: %s", role, rec.Body.String())
	}
}

func TestExceptionMovesAreDepotScoped(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	f := plantDepotFixture(t, ctx, admin, "moves-scope")
	other, _ := plantTenant(t, ctx, admin, "moves-scope-other")
	managerB := plantUser(t, ctx, admin, f.Tenant, auth.RoleDepotManager)
	assignDepot(t, ctx, admin, f.Tenant, managerB, f.DepotB)
	stranger := plantUser(t, ctx, admin, other, auth.RoleController)
	id := recordOn(t, ctx, admin, f, f.VehicleA)
	for _, who := range []struct{ tenant, user string }{
		{f.Tenant.String(), managerB.String()}, {other.String(), stranger.String()},
	} {
		for _, m := range moveRoutes {
			rec := post(t, h, "/api/exceptions/"+id.String()+"/"+m.path, who.tenant, who.user, m.body)
			require.Equal(t, http.StatusNotFound, rec.Code, "%s: %s", m.path, rec.Body.String())
		}
	}
	var state string
	var assignee *uuid.UUID
	require.NoError(t, admin.QueryRow(ctx, `SELECT state::text, assignee_id FROM app.exception WHERE id = $1`, id).
		Scan(&state, &assignee))
	require.Equal(t, "RAISED", state)
	require.Nil(t, assignee)
}

func TestExceptionMovesWorkARecord(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	f := plantDepotFixture(t, ctx, admin, "moves-work")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	path := "/api/exceptions/" + recordOn(t, ctx, admin, f, f.VehicleA).String()
	move := func(route, body string) moveBody {
		rec := post(t, h, path+"/"+route, f.Tenant.String(), controller.String(), body)
		require.Equal(t, http.StatusOK, rec.Code, "%s: %s", route, rec.Body.String())
		var out moveBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &out))
		return out
	}

	out := move("acknowledge", ``)
	require.Equal(t, "ACKNOWLEDGED", out.Exception.State)
	require.NotNil(t, out.Exception.AcknowledgedAt)
	out = move("assignee", `{"userId": "`+controller.String()+`"}`)
	require.Equal(t, &controller, out.Exception.AssigneeID)
	out = move("action", `{"note": "swapped the tyre"}`)
	require.Equal(t, "ACTIONED", out.Exception.State)
	require.NotNil(t, out.Exception.ActionedAt)
	require.Equal(t, "swapped the tyre", *out.ActionNote)
	out = move("close", `{"note": " replaced "}`)
	require.Equal(t, "CLOSED", out.Exception.State)
	require.NotNil(t, out.Exception.ClosedAt)
	require.Equal(t, "replaced", *out.ResolutionNote)
	require.Equal(t, "BY_HAND", *out.ClosedBecause)
	require.Equal(t, []string{}, out.Moves)
	require.Len(t, out.Timeline, 5)
}

// Review Focus 3 and 4: notes of white space or over the bound, a second
// tap, an assignee who cannot take it, and a closed record.
func TestExceptionMovesRefuse(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	f := plantDepotFixture(t, ctx, admin, "moves-refuse")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	technician := plantUser(t, ctx, admin, f.Tenant, auth.RoleTechnician)
	a := "/api/exceptions/" + recordOn(t, ctx, admin, f, f.VehicleA).String()
	b := "/api/exceptions/" + recordOn(t, ctx, admin, f, f.VehicleB).String()
	send := func(path, route, body string) (int, refusalBody, moveBody) {
		rec := post(t, h, path+"/"+route, f.Tenant.String(), controller.String(), body)
		var ref refusalBody
		var out moveBody
		if rec.Code == http.StatusOK {
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &out))
		} else {
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &ref), rec.Body.String())
		}
		return rec.Code, ref, out
	}
	refused := func(path, route, body, code, message string) {
		t.Helper()
		got, ref, _ := send(path, route, body)
		require.Equal(t, http.StatusUnprocessableEntity, got, "%s %s", route, body)
		require.Equal(t, code, ref.Code, "%s %s", route, body)
		if message != "" {
			require.Equal(t, message, ref.Message, "%s %s", route, body)
		}
	}
	assigneeOf := func(path string) *uuid.UUID {
		var id *uuid.UUID
		require.NoError(t, admin.QueryRow(ctx, `SELECT assignee_id FROM app.exception WHERE id = $1`,
			uuid.MustParse(strings.TrimPrefix(path, "/api/exceptions/"))).Scan(&id))
		return id
	}

	code, _, _ := send(a, "acknowledge", ``)
	require.Equal(t, http.StatusOK, code)
	refused(a, "acknowledge", ``, "TY030", "this exception is acknowledged; only a raised exception is acknowledged")
	for _, body := range []string{`{}`, `{"note": "   "}`, `{"note": "\t"}`} {
		refused(a, "close", body, "invalid_submission", "note is required")
	}
	// The bound counts characters, not bytes: 201 é is 402 bytes, 200 is 400.
	long, bound := strings.Repeat("é", 201), strings.Repeat("é", 200)
	refused(a, "close", `{"note": "`+long+`"}`, "invalid_submission", "note is too long")
	refused(a, "action", `{"note": "`+long+`"}`, "invalid_submission", "note is too long")

	refused(a, "assignee", `{"userId": "`+technician.String()+`"}`, "TY031", "")
	code, _, _ = send(a, "assignee", `{"userId": "`+controller.String()+`"}`)
	require.Equal(t, http.StatusOK, code)
	// An absent key is not a clear (red team round 2 M9).
	refused(a, "assignee", `{}`, "invalid_submission", "userId is required")
	require.Equal(t, &controller, assigneeOf(a))
	refused(a, "assignee", `{"userId": "x"}`, "invalid_submission", "userId must be a uuid")
	code, _, _ = send(a, "assignee", `{"userId": null}`)
	require.Equal(t, http.StatusOK, code)
	require.Nil(t, assigneeOf(a))
	code, _, out := send(a, "action", `{"note": "   "}`)
	require.Equal(t, http.StatusOK, code)
	require.Nil(t, out.ActionNote)

	code, _, out = send(b, "action", `{"note": "`+bound+`"}`)
	require.Equal(t, http.StatusOK, code)
	require.Equal(t, bound, *out.ActionNote)
	code, _, _ = send(b, "close", `{"note": "`+bound+`"}`)
	require.Equal(t, http.StatusOK, code)
	for _, m := range moveRoutes {
		refused(b, m.path, m.body, "TY030", "")
	}
}
