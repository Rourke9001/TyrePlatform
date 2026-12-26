package httpapi

import (
	"net/url"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/auth"
)

func TestUnitScopeChoosesTheRelationByScopeNotRole(t *testing.T) {
	for _, tc := range []struct {
		name, relation string
		role           auth.Role
	}{
		{"a controller reads every unit", "FROM app.vehicle sv", auth.RoleController},
		{"a technician reads their depots' units", "FROM app.v_depot_vehicle sv", auth.RoleTechnician},
	} {
		t.Run(tc.name, func(t *testing.T) {
			require.Contains(t, unitScope(auth.Actor{Role: tc.role}, "e.vehicle_id"), tc.relation)
		})
	}
}

func TestUnitScopeFiltersByADepotOnlyWhenOneIsNamed(t *testing.T) {
	require.Contains(t, unitScope(auth.Actor{Role: auth.RoleTechnician}, "e.vehicle_id"), "$1::uuid IS NULL OR")
}

func TestAggregateScopeReadsTenantRowOrOwnDepotRows(t *testing.T) {
	controller := auth.Actor{Role: auth.RoleController}
	manager := auth.Actor{Role: auth.RoleDepotManager}

	all := aggregateScope(controller)
	require.Contains(t, all, "v.level = 'TENANT'")
	require.Contains(t, all, "v.depot_id = $1")

	own := aggregateScope(manager)
	require.NotContains(t, own, "'TENANT'")
	require.Contains(t, own, "v.depot_id IN (SELECT depot_id FROM app.v_actor_depot)")
}

func TestScopeForLabelsWhatWasSummed(t *testing.T) {
	d := uuid.New()
	controller := auth.Actor{Role: auth.RoleController}
	manager := auth.Actor{Role: auth.RoleDepotManager, DepotIDs: []uuid.UUID{uuid.New(), uuid.New()}}
	require.Equal(t, scopeJSON{Level: "TENANT", DepotCount: 0, Depot: nil}, scopeFor(controller, nil))
	require.Equal(t, scopeJSON{Level: "DEPOT", DepotCount: 1, Depot: &d}, scopeFor(controller, &d))
	require.Equal(t, scopeJSON{Level: "DEPOTS", DepotCount: 2, Depot: nil}, scopeFor(manager, nil))
	require.Equal(t, scopeJSON{Level: "DEPOT", DepotCount: 1, Depot: &d}, scopeFor(manager, &d))
}

func TestQueryParamsRefuseWhatTheyCannotBind(t *testing.T) {
	q := url.Values{"from": {"2026-08-01"}, "bad": {"01/08/2026"}, "n": {"7"}, "zero": {"0"}, "level": {"DEPOT"},
		"max": {"2147483647"}, "past": {"2147483648"}, "huge": {"99999999999999999999"}, "below": {"-99999999999999999999"}}
	from, err := dateParam(q, "from")
	require.NoError(t, err)
	require.Equal(t, "2026-08-01", *from)
	_, err = dateParam(q, "bad")
	require.EqualError(t, err, "bad must be a date as YYYY-MM-DD")
	absent, err := dateParam(q, "missing")
	require.NoError(t, err)
	require.Nil(t, absent)

	n, err := positiveIntParam(q, "n")
	require.NoError(t, err)
	require.Equal(t, 7, *n)
	_, err = positiveIntParam(q, "zero")
	require.EqualError(t, err, "zero must be a whole number of at least 1")
	largest, err := positiveIntParam(q, "max")
	require.NoError(t, err)
	require.Equal(t, 2147483647, *largest)
	_, err = positiveIntParam(q, "past")
	require.EqualError(t, err, "past must be a whole number of at most 2147483647")
	_, err = positiveIntParam(q, "huge")
	require.EqualError(t, err, "huge must be a whole number of at most 2147483647")
	_, err = positiveIntParam(q, "below")
	require.EqualError(t, err, "below must be a whole number of at least 1")

	level, err := oneOfParam(q, "level", "TENANT", "DEPOT")
	require.NoError(t, err)
	require.Equal(t, "DEPOT", *level)
	_, err = oneOfParam(q, "level", "TENANT")
	require.EqualError(t, err, "level must be one of TENANT")

}

func TestBoolParamReadsTrueFalseAndAbsentOnly(t *testing.T) {
	for _, tc := range []struct {
		query   string
		want    bool
		refused bool
	}{
		{"includeSpares=true", true, false},
		{"includeSpares=false", false, false},
		{"includeSpares=", false, false},
		{"", false, false},
		{"includeSpares=1", false, true},
		{"includeSpares=yes", false, true},
	} {
		t.Run("?"+tc.query, func(t *testing.T) {
			q, err := url.ParseQuery(tc.query)
			require.NoError(t, err)
			got, err := boolParam(q, "includeSpares")
			if tc.refused {
				require.EqualError(t, err, "includeSpares must be one of true, false")
				return
			}
			require.NoError(t, err)
			require.Equal(t, tc.want, got)
		})
	}
}

func TestDepotRowsScopeListsOnlyReachableDepots(t *testing.T) {
	controller := auth.Actor{Role: auth.RoleController}
	technician := auth.Actor{Role: auth.RoleTechnician}
	require.Contains(t, depotRowsScope(controller), "v.level = 'DEPOT'")
	require.NotContains(t, depotRowsScope(controller), "v_actor_depot")
	require.Contains(t, depotRowsScope(technician), "v.depot_id IN (SELECT depot_id FROM app.v_actor_depot)")
}

func TestScopeNameIsTheWireWordForBreadth(t *testing.T) {
	for role, want := range map[auth.Role]string{
		auth.RoleOrgAdmin:     "TENANT",
		auth.RoleController:   "TENANT",
		auth.RoleDepotManager: "DEPOT",
		auth.RoleTechnician:   "DEPOT",
		auth.Role("UNKNOWN"):  "DEPOT",
	} {
		require.Equal(t, want, scopeName(auth.Actor{Role: role}.Scope()), string(role))
	}
}
