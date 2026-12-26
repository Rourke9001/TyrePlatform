package httpapi_test

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/httpapi"
)

type tyreDifferenceRow struct {
	ID           string `json:"id"`
	InspectionID string `json:"inspectionId"`
	StartedAt    string `json:"startedAt"`
	SubmittedAt  string `json:"submittedAt"`
	Driver       struct {
		ID          string `json:"id"`
		DisplayName string `json:"displayName"`
	} `json:"driver"`
	Unit struct {
		ID          string `json:"id"`
		FleetNumber string `json:"fleetNumber"`
	} `json:"unit"`
	Position struct {
		ID   string `json:"id"`
		Code string `json:"code"`
	} `json:"position"`
	Tyre struct {
		ID   string `json:"id"`
		Code string `json:"code"`
	} `json:"tyre"`
	Reports int `json:"reports"`
}

func plantTyreReport(t *testing.T, ctx context.Context, admin *pgx.Conn, f depotFixture, driver uuid.UUID) uuid.UUID {
	t.Helper()
	tx, err := admin.Begin(ctx)
	require.NoError(t, err)
	defer tx.Rollback(ctx)
	var insp, reading, warning uuid.UUID
	require.NoError(t, tx.QueryRow(ctx,
		`INSERT INTO app.inspection (tenant_id, vehicle_id, user_id, client_uuid, started_at, submitted_at, odometer)
		 VALUES ($1, $2, $3, $4, now() - interval '5 minutes', now() - interval '3 minutes', 60000) RETURNING id`,
		f.Tenant, f.VehicleA, driver, uuid.New()).Scan(&insp))
	require.NoError(t, tx.QueryRow(ctx,
		`INSERT INTO app.reading (tenant_id, inspection_id, vehicle_id, position_id, tyre_id, pressure_kpa)
		 SELECT $1, $2, $3, p.id, $4, 800 FROM app.position p JOIN app.vehicle v ON v.configuration_id = p.configuration_id
		  WHERE v.id = $3 AND p.code = '1' RETURNING id`,
		f.Tenant, insp, f.VehicleA, f.TyreA).Scan(&reading))
	require.NoError(t, tx.QueryRow(ctx,
		`INSERT INTO app.inspection_warning (tenant_id, inspection_id, reading_id, warning_code, entered_value, source)
		 VALUES ($1, $2, $3, 'FR-INS-027', $4::text, 'SERVER') RETURNING id`,
		f.Tenant, insp, reading, f.TyreA).Scan(&warning))
	require.NoError(t, tx.Commit(ctx))
	return warning
}

func listTyreDifferences(t *testing.T, h http.Handler, tenant, user uuid.UUID) []tyreDifferenceRow {
	t.Helper()
	rec := get(t, h, "/api/tyre-differences", tenant.String(), user.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.NotEqual(t, "null", rec.Body.String())
	var out []tyreDifferenceRow
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &out))
	return out
}

func TestTyreDifferencesList(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	t.Run("a fleet with no report", func(t *testing.T) {
		empty := plantDepotFixture(t, ctx, admin, "tyre-diff-empty")
		controller := plantUser(t, ctx, admin, empty.Tenant, auth.RoleController)
		require.Empty(t, listTyreDifferences(t, h, empty.Tenant, controller))
	})

	f := plantDepotFixture(t, ctx, admin, "tyre-diff-list")
	driver := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	techA := plantUser(t, ctx, admin, f.Tenant, auth.RoleTechnician)
	joinDepot(t, ctx, admin, f.Tenant, techA, f.DepotA)
	techB := plantUser(t, ctx, admin, f.Tenant, auth.RoleTechnician)
	joinDepot(t, ctx, admin, f.Tenant, techB, f.DepotB)
	managerB := plantUser(t, ctx, admin, f.Tenant, auth.RoleDepotManager)
	joinDepot(t, ctx, admin, f.Tenant, managerB, f.DepotB)
	warning := plantTyreReport(t, ctx, admin, f, driver)

	t.Run("a controller reads the whole report", func(t *testing.T) {
		rows := listTyreDifferences(t, h, f.Tenant, controller)
		require.Len(t, rows, 1)
		r := rows[0]
		require.Equal(t, warning.String(), r.ID)
		require.NotEmpty(t, r.InspectionID)
		require.NotEmpty(t, r.StartedAt)
		require.NotEmpty(t, r.SubmittedAt)
		require.Equal(t, driver.String(), r.Driver.ID)
		require.NotEmpty(t, r.Driver.DisplayName)
		require.Equal(t, f.VehicleA.String(), r.Unit.ID)
		require.NotEmpty(t, r.Unit.FleetNumber)
		require.NotEmpty(t, r.Position.ID)
		require.Equal(t, "1", r.Position.Code)
		require.Equal(t, f.TyreA.String(), r.Tyre.ID)
		require.NotEmpty(t, r.Tyre.Code)
		require.Equal(t, 1, r.Reports)
	})
	t.Run("the unit's own depot reads it", func(t *testing.T) {
		require.Len(t, listTyreDifferences(t, h, f.Tenant, techA), 1)
	})
	t.Run("another depot does not", func(t *testing.T) {
		require.Empty(t, listTyreDifferences(t, h, f.Tenant, techB), "a technician")
		require.Empty(t, listTyreDifferences(t, h, f.Tenant, managerB), "a depot manager")
	})
	t.Run("a driver is refused", func(t *testing.T) {
		require.Equal(t, http.StatusForbidden,
			get(t, h, "/api/tyre-differences", f.Tenant.String(), driver.String()).Code)
	})
}

func TestDismissTyreDifference(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	f := plantDepotFixture(t, ctx, admin, "tyre-diff-dismiss")
	driver := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	tech := plantUser(t, ctx, admin, f.Tenant, auth.RoleTechnician)
	joinDepot(t, ctx, admin, f.Tenant, tech, f.DepotA)
	managerB := plantUser(t, ctx, admin, f.Tenant, auth.RoleDepotManager)
	joinDepot(t, ctx, admin, f.Tenant, managerB, f.DepotB)
	warning := plantTyreReport(t, ctx, admin, f, driver)
	path := func(id uuid.UUID) string { return "/api/tyre-differences/" + id.String() + "/dismiss" }
	tn := f.Tenant.String()

	t.Run("a technician is refused", func(t *testing.T) {
		require.Equal(t, http.StatusForbidden, post(t, h, path(warning), tn, tech.String(), `{"note":"x"}`).Code)
	})
	t.Run("a manager of another depot does not find it", func(t *testing.T) {
		rec := post(t, h, path(warning), tn, managerB.String(), `{"note":"x"}`)
		require.Equal(t, http.StatusNotFound, rec.Code, rec.Body.String())
		ref := decodeRefusal(t, rec.Body.Bytes())
		require.Equal(t, "not_found", ref.Code)
		require.Equal(t, "no such report in this fleet", ref.Message)
	})
	t.Run("a blank reason", func(t *testing.T) {
		rec := post(t, h, path(warning), tn, controller.String(), `{"note":"  "}`)
		require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
		ref := decodeRefusal(t, rec.Body.Bytes())
		require.Equal(t, "TY022", ref.Code)
		require.Equal(t, "a dismissal carries a reason", ref.Message)
	})
	t.Run("a dismissed report leaves the list", func(t *testing.T) {
		rec := post(t, h, path(warning), tn, controller.String(), `{"note":"tapped by mistake"}`)
		require.Equal(t, http.StatusNoContent, rec.Code, rec.Body.String())
		require.Empty(t, rec.Body.String())
		require.Empty(t, listTyreDifferences(t, h, f.Tenant, controller))
	})
	t.Run("a report that was dismissed before", func(t *testing.T) {
		rec := post(t, h, path(warning), tn, controller.String(), `{"note":"again"}`)
		require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
		require.Equal(t, "this report has left the list: it was dismissed, or the tyre has moved",
			decodeRefusal(t, rec.Body.Bytes()).Message)
	})
	t.Run("a report that does not exist", func(t *testing.T) {
		rec := post(t, h, path(uuid.New()), tn, controller.String(), `{"note":"x"}`)
		require.Equal(t, http.StatusUnprocessableEntity, rec.Code, rec.Body.String())
		require.Equal(t, "TY012", decodeRefusal(t, rec.Body.Bytes()).Code)
	})
}
