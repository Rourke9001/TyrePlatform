package httpapi_test

import (
	"context"
	"encoding/json"
	"net/http"
	"sort"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/httpapi"
	"tyreplatform/api/internal/store"
)

// onboardingFixture is plantUnitFixture's tenant with a third unit on the
// same three-position configuration, two tyres on mine and other retired.
// Three units on one configuration share position ids (lessons
// 2026-08-26), so a fit on mine counting on third would show. A second
// tenant with one fit is planted beside it as the cross-tenant control.
type onboardingFixture struct {
	tenantID, mine, other, third, configID uuid.UUID
}

func plantOnboardingFixture(t *testing.T, ctx context.Context, s *store.Store, admin *pgx.Conn, label string) onboardingFixture {
	t.Helper()
	var f onboardingFixture
	var leftPos, sparePos uuid.UUID
	f.tenantID, f.mine, f.other, leftPos, _, sparePos = plantUnitFixture(t, ctx, admin, label)
	require.NoError(t, admin.QueryRow(ctx,
		`SELECT configuration_id FROM app.vehicle WHERE id = $1`, f.mine).Scan(&f.configID))
	require.NoError(t, admin.QueryRow(ctx,
		`INSERT INTO app.vehicle (tenant_id, fleet_number, configuration_id, unit_kind, status)
		 VALUES ($1, $2, $3, 'HORSE', 'ACTIVE') RETURNING id`,
		f.tenantID, "UNIT-THIRD-"+uuid.NewString()[:8], f.configID).Scan(&f.third))
	controller := plantUser(t, ctx, admin, f.tenantID, auth.RoleController)
	for _, pos := range []uuid.UUID{leftPos, sparePos} {
		tyre := plantTyre(t, ctx, admin, f.tenantID, "ONB-"+uuid.NewString()[:8], nil)
		fitTyreViaActor(t, ctx, s, f.tenantID, controller, tyre, f.mine, pos, "12.0", "MARK_OUTBOARD", int64Ptr(40000))
	}
	_, err := admin.Exec(ctx, `UPDATE app.vehicle SET status = 'INACTIVE' WHERE id = $1`, f.other)
	require.NoError(t, err)

	otherTenant, otherMine, _, otherLeft, _, _ := plantUnitFixture(t, ctx, admin, label+"-other")
	otherController := plantUser(t, ctx, admin, otherTenant, auth.RoleController)
	otherTyre := plantTyre(t, ctx, admin, otherTenant, "ONB-OTHER", nil)
	fitTyreViaActor(t, ctx, s, otherTenant, otherController, otherTyre, otherMine, otherLeft, "12.0", "MARK_OUTBOARD", int64Ptr(40000))
	return f
}

// listRows reads GET /api/vehicles as raw rows, so a null is told apart
// from an absent key.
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

// sumRows is the test's own sum of the list's non-null figures, the figure
// the fleet read must equal (owner's answer 2, U277).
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
	controller := plantUser(t, ctx, admin, f.tenantID, auth.RoleController)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rows := listRows(t, h, f.tenantID.String(), controller.String())
	require.Len(t, rows, 3)
	require.JSONEq(t, `2`, string(rows[f.mine.String()]["tyresFitted"]))
	require.JSONEq(t, `3`, string(rows[f.mine.String()]["positionsExpected"]))
	require.JSONEq(t, `0`, string(rows[f.third.String()]["tyresFitted"]))
	require.JSONEq(t, `3`, string(rows[f.third.String()]["positionsExpected"]))
	require.JSONEq(t, `null`, string(rows[f.other.String()]["tyresFitted"]), "a retired unit is not counted")
	require.JSONEq(t, `null`, string(rows[f.other.String()]["positionsExpected"]))

	mine := unitRead(t, h, f.mine.String(), f.tenantID.String(), controller.String())
	require.NotNil(t, mine.TyresFitted)
	require.NotNil(t, mine.PositionsExpected)
	require.Equal(t, int64(2), *mine.TyresFitted)
	require.Equal(t, int64(3), *mine.PositionsExpected)
	other := unitRead(t, h, f.other.String(), f.tenantID.String(), controller.String())
	require.Nil(t, other.TyresFitted)
	require.Nil(t, other.PositionsExpected)

	// The create keeps its own answer; only the list's rows gain the figures
	// (spec D7).
	orgAdmin := plantUser(t, ctx, admin, f.tenantID, auth.RoleOrgAdmin)
	rec := post(t, h, "/api/vehicles", f.tenantID.String(), orgAdmin.String(),
		`{"fleetNumber":"ONB-NEW","registration":"CA 1","configurationId":"`+f.configID.String()+`","unitKind":"HORSE"}`)
	require.Equal(t, http.StatusCreated, rec.Code, rec.Body.String())
	var created map[string]json.RawMessage
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &created))
	keys := []string{}
	for k := range created {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	require.Equal(t, []string{"fleetNumber", "id", "registration", "status", "unitKind"}, keys)
}

func TestOnboardingProgressSumsTheUnitsTheViewerSees(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	f := plantOnboardingFixture(t, ctx, s, admin, "onboarding")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	// Homed at a depot each, never NULL: a NULL home is outside every depot
	// join, so it cannot tell a working predicate from a broken one.
	depotD, _ := plantDepotOfType(t, ctx, admin, f.tenantID, "DEPOT")
	depotE, _ := plantDepotOfType(t, ctx, admin, f.tenantID, "DEPOT")
	depotEmpty, _ := plantDepotOfType(t, ctx, admin, f.tenantID, "DEPOT")
	_, err := admin.Exec(ctx, `UPDATE app.vehicle SET home_depot_id = $1 WHERE id = $2`, depotD, f.mine)
	require.NoError(t, err)
	_, err = admin.Exec(ctx, `UPDATE app.vehicle SET home_depot_id = $1 WHERE id = $2`, depotE, f.third)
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
			user := plantUser(t, ctx, admin, f.tenantID, tc.role)
			if tc.depot != nil {
				assignDepot(t, ctx, admin, f.tenantID, user, *tc.depot)
			}
			rec := get(t, h, "/api/onboarding-progress", f.tenantID.String(), user.String())
			require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
			require.JSONEq(t, tc.want, rec.Body.String())

			var got struct {
				UnitCount         int   `json:"unitCount"`
				PositionsExpected int64 `json:"positionsExpected"`
				TyresFitted       int64 `json:"tyresFitted"`
			}
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &got))
			units, expected, fitted := sumRows(t, listRows(t, h, f.tenantID.String(), user.String()))
			require.Equal(t, units, got.UnitCount, "the fleet figure covers the list's own units")
			require.Equal(t, expected, got.PositionsExpected)
			require.Equal(t, fitted, got.TyresFitted)
		})
	}

	driver := plantUser(t, ctx, admin, f.tenantID, auth.RoleDriver)
	rec := get(t, h, "/api/onboarding-progress", f.tenantID.String(), driver.String())
	require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
}
