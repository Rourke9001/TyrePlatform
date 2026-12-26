package httpapi_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/httpapi"
)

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
		joinDepot(t, ctx, admin, f.Tenant, user, f.DepotA)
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
		joinDepot(t, ctx, admin, g.Tenant, user, g.DepotA)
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
	joinDepot(t, ctx, admin, f.Tenant, managerB, f.DepotB)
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

func TestExceptionMovesRefuse(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	f := plantDepotFixture(t, ctx, admin, "moves-refuse")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	open := recordOn(t, ctx, admin, f, f.VehicleA)
	send := func(t *testing.T, id uuid.UUID, route, body string) *httptest.ResponseRecorder {
		t.Helper()
		return post(t, h, "/api/exceptions/"+id.String()+"/"+route, f.Tenant.String(), controller.String(), body)
	}
	moved := func(t *testing.T, id uuid.UUID, route, body string) moveBody {
		t.Helper()
		rec := send(t, id, route, body)
		require.Equal(t, http.StatusOK, rec.Code, "%s %s: %s", route, body, rec.Body.String())
		var out moveBody
		require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &out))
		return out
	}
	refused := func(t *testing.T, id uuid.UUID, route, body, code string) string {
		t.Helper()
		rec := send(t, id, route, body)
		require.Equal(t, http.StatusUnprocessableEntity, rec.Code, "%s %s: %s", route, body, rec.Body.String())
		ref := decodeRefusal(t, rec.Body.Bytes())
		require.Equal(t, code, ref.Code, "%s %s", route, body)
		return ref.Message
	}
	assigneeOf := func(t *testing.T, id uuid.UUID) *uuid.UUID {
		t.Helper()
		var assignee *uuid.UUID
		require.NoError(t, admin.QueryRow(ctx, `SELECT assignee_id FROM app.exception WHERE id = $1`, id).Scan(&assignee))
		return assignee
	}
	longest := strings.Repeat("é", 200)

	t.Run("an exception is acknowledged once", func(t *testing.T) {
		moved(t, open, "acknowledge", ``)
		require.Equal(t, "this exception is acknowledged; only a raised exception is acknowledged",
			refused(t, open, "acknowledge", ``, "TY030"))
	})

	for _, body := range []string{`{}`, `{"note": "   "}`, `{"note": "\t"}`} {
		t.Run("a close needs a note, not "+body, func(t *testing.T) {
			require.Equal(t, "note is required", refused(t, open, "close", body, "invalid_submission"))
		})
	}

	for _, route := range []string{"action", "close"} {
		t.Run("a note over 200 characters is refused by "+route, func(t *testing.T) {
			require.Equal(t, "note is too long",
				refused(t, open, route, `{"note": "`+longest+`x"}`, "invalid_submission"))
		})
	}

	t.Run("an assignee must be able to work exceptions", func(t *testing.T) {
		technician := plantUser(t, ctx, admin, f.Tenant, auth.RoleTechnician)
		refused(t, open, "assignee", `{"userId": "`+technician.String()+`"}`, "TY031")
	})

	t.Run("a refused assignee leaves the last one", func(t *testing.T) {
		moved(t, open, "assignee", `{"userId": "`+controller.String()+`"}`)
		require.Equal(t, "userId is required", refused(t, open, "assignee", `{}`, "invalid_submission"))
		require.Equal(t, "userId must be a uuid", refused(t, open, "assignee", `{"userId": "x"}`, "invalid_submission"))
		require.Equal(t, "userId must be a uuid", refused(t, open, "assignee", `{"userId": 7}`, "invalid_submission"))
		require.Equal(t, &controller, assigneeOf(t, open))
	})

	t.Run("a null assignee clears it", func(t *testing.T) {
		require.Nil(t, moved(t, open, "assignee", `{"userId": null}`).Exception.AssigneeID)
		require.Nil(t, assigneeOf(t, open))
	})

	t.Run("a blank action note is stored as none", func(t *testing.T) {
		require.Nil(t, moved(t, open, "action", `{"note": "   "}`).ActionNote)
	})

	t.Run("a closed exception takes no move", func(t *testing.T) {
		closed := recordOn(t, ctx, admin, f, f.VehicleB)
		require.Equal(t, &longest, moved(t, closed, "action", `{"note": "`+longest+`"}`).ActionNote)
		require.Equal(t, &longest, moved(t, closed, "close", `{"note": "`+longest+`"}`).ResolutionNote)
		for _, m := range moveRoutes {
			refused(t, closed, m.path, m.body, "TY030")
		}
	})
}
