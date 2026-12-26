package httpapi_test

import (
	"context"
	"encoding/json"
	"maps"
	"net/http"
	"slices"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/httpapi"
	"tyreplatform/api/internal/store"
)

type onboardingFixture struct {
	unitFixture
	Third, Config uuid.UUID
}

func plantOnboardingFixture(t *testing.T, ctx context.Context, s *store.Store, admin *pgx.Conn, label string) onboardingFixture {
	t.Helper()
	f := onboardingFixture{unitFixture: plantUnitFixture(t, ctx, admin, label)}
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT configuration_id FROM app.vehicle WHERE id = $1`, f.Horse).Scan(&f.Config))
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.vehicle (tenant_id, fleet_number, configuration_id, unit_kind, status)
		 VALUES ($1, $2, $3, 'HORSE', 'ACTIVE') RETURNING id`,
		f.Tenant, "UNIT-THIRD-"+uuid.NewString()[:8], f.Config).Scan(&f.Third))
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	for _, pos := range []uuid.UUID{f.LeftPos, f.SparePos} {
		tyre := plantTyre(t, ctx, admin, f.Tenant, "ONB-"+uuid.NewString()[:8], nil)
		fitTyreViaActor(t, ctx, s, f.Tenant, controller, tyre, f.Horse, pos, "12.0", "MARK_OUTBOARD", int64Ptr(40000))
	}
	_, err := admin.Exec(ctx, `UPDATE app.vehicle SET status = 'INACTIVE' WHERE id = $1`, f.Trailer)
	require.NoError(t, err)

	other := plantUnitFixture(t, ctx, admin, label+"-other")
	otherController := plantUser(t, ctx, admin, other.Tenant, auth.RoleController)
	otherTyre := plantTyre(t, ctx, admin, other.Tenant, "ONB-OTHER", nil)
	fitTyreViaActor(t, ctx, s, other.Tenant, otherController, otherTyre, other.Horse, other.LeftPos, "12.0", "MARK_OUTBOARD", int64Ptr(40000))
	return f
}

func listRows(t *testing.T, h http.Handler, tenant, user string) map[string]map[string]json.RawMessage {
	t.Helper()
	rec := get(t, h, "/api/vehicles", tenant, user)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var rows []map[string]json.RawMessage
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &rows))
	out := map[string]map[string]json.RawMessage{}
	for _, row := range rows {
		var id string
		require.NoError(t, json.Unmarshal(row["id"], &id))
		out[id] = row
	}
	return out
}

func sumRows(t *testing.T, rows map[string]map[string]json.RawMessage) (units int, expected, fitted int64) {
	t.Helper()
	for _, row := range rows {
		var e, f *int64
		require.NoError(t, json.Unmarshal(row["positionsExpected"], &e))
		require.NoError(t, json.Unmarshal(row["tyresFitted"], &f))
		if e == nil {
			require.Nil(t, f)
			continue
		}
		units++
		expected += *e
		fitted += *f
	}
	return
}

func TestTyresFittedOnTheUnitListAndRead(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantOnboardingFixture(t, ctx, s, admin, "tyres-fitted")
	controller := plantUser(t, ctx, admin, f.Tenant, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	rows := listRows(t, h, f.Tenant.String(), controller.String())
	require.Len(t, rows, 3)

	for _, tc := range []struct {
		name                        string
		unit                        uuid.UUID
		wantFitted, wantOfPositions *int64
	}{
		{"a unit with tyres", f.Horse, int64Ptr(2), int64Ptr(3)},
		{"a unit with none", f.Third, int64Ptr(0), int64Ptr(3)},
		{"a retired unit is not counted", f.Trailer, nil, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			listed := struct{ TyresFitted, PositionsExpected *int64 }{}
			require.Contains(t, rows[tc.unit.String()], "tyresFitted")
			require.Contains(t, rows[tc.unit.String()], "positionsExpected")
			require.NoError(t, json.Unmarshal(rows[tc.unit.String()]["tyresFitted"], &listed.TyresFitted))
			require.NoError(t, json.Unmarshal(rows[tc.unit.String()]["positionsExpected"], &listed.PositionsExpected))
			require.Equal(t, tc.wantFitted, listed.TyresFitted)
			require.Equal(t, tc.wantOfPositions, listed.PositionsExpected)

			read := unitRead(t, h, tc.unit.String(), f.Tenant.String(), controller.String())
			require.Equal(t, tc.wantFitted, read.TyresFitted)
			require.Equal(t, tc.wantOfPositions, read.PositionsExpected)
		})
	}
}

func TestACreatedUnitAnswersWithItsOwnFiveFields(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantOnboardingFixture(t, ctx, s, admin, "created-fields")
	orgAdmin := plantUser(t, ctx, admin, f.Tenant, auth.RoleOrgAdmin)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})
	rec := post(t, h, "/api/vehicles", f.Tenant.String(), orgAdmin.String(),
		`{"fleetNumber":"ONB-NEW","registration":"CA 1","configurationId":"`+f.Config.String()+`","unitKind":"HORSE"}`)
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	var created map[string]json.RawMessage
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &created))
	require.ElementsMatch(t, []string{"fleetNumber", "id", "registration", "status", "unitKind"},
		slices.Collect(maps.Keys(created)))
}

func TestOnboardingProgressSumsTheUnitsTheViewerSees(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantOnboardingFixture(t, ctx, s, admin, "onboarding")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	depotD, _ := plantDepotOfType(t, ctx, admin, f.Tenant, "DEPOT")
	depotE, _ := plantDepotOfType(t, ctx, admin, f.Tenant, "DEPOT")
	depotEmpty, _ := plantDepotOfType(t, ctx, admin, f.Tenant, "DEPOT")
	_, err := admin.Exec(ctx, `UPDATE app.vehicle SET home_depot_id = $1 WHERE id = $2`, depotD, f.Horse)
	require.NoError(t, err)
	_, err = admin.Exec(ctx, `UPDATE app.vehicle SET home_depot_id = $1 WHERE id = $2`, depotE, f.Third)
	require.NoError(t, err)

	cases := []struct {
		name  string
		depot *uuid.UUID
		role  auth.Role
		want  string
	}{
		{"controller", nil, auth.RoleController,
			`{"unitCount":2,"positionsExpected":6,"tyresFitted":2,"pctFitted":33}`},
		{"technician at D", &depotD, auth.RoleTechnician,
			`{"unitCount":1,"positionsExpected":3,"tyresFitted":2,"pctFitted":66}`},
		{"technician at an empty depot", &depotEmpty, auth.RoleTechnician,
			`{"unitCount":0,"positionsExpected":0,"tyresFitted":0,"pctFitted":null}`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			user := plantUser(t, ctx, admin, f.Tenant, tc.role)
			if tc.depot != nil {
				joinDepot(t, ctx, admin, f.Tenant, user, *tc.depot)
			}
			rec := get(t, h, "/api/onboarding-progress", f.Tenant.String(), user.String())
			require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
			require.JSONEq(t, tc.want, rec.Body.String())

			var got struct {
				UnitCount         int   `json:"unitCount"`
				PositionsExpected int64 `json:"positionsExpected"`
				TyresFitted       int64 `json:"tyresFitted"`
			}
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &got))
			units, expected, fitted := sumRows(t, listRows(t, h, f.Tenant.String(), user.String()))
			require.Equal(t, units, got.UnitCount, "the fleet figure covers the list's own units")
			require.Equal(t, expected, got.PositionsExpected)
			require.Equal(t, fitted, got.TyresFitted)
		})
	}

	driver := plantUser(t, ctx, admin, f.Tenant, auth.RoleDriver)
	rec := get(t, h, "/api/onboarding-progress", f.Tenant.String(), driver.String())
	require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
}
