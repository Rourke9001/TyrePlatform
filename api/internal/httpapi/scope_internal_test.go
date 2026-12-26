package httpapi

import (
	"net/url"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/auth"
)

func TestUnitScopeChoosesTheRelationByScopeNotRole(t *testing.T) {
	controller := auth.Actor{Role: auth.RoleController}
	technician := auth.Actor{Role: auth.RoleTechnician}
	require.Contains(t, unitScope(controller, "e.vehicle_id"), "FROM app.vehicle sv")
	require.Contains(t, unitScope(technician, "e.vehicle_id"), "FROM app.v_depot_vehicle sv")
	require.Contains(t, unitScope(technician, "e.vehicle_id"), "$1::uuid IS NULL OR")
}

func TestAggregateScopeReadsTenantRowOrOwnDepotRows(t *testing.T) {
	controller := auth.Actor{Role: auth.RoleController}
	manager := auth.Actor{Role: auth.RoleDepotManager}

	byID := aggregateScope(controller, depotByID)
	require.Contains(t, byID, "v.level = 'TENANT'")
	require.Contains(t, byID, "v.depot_id = $1::uuid")

	own := aggregateScope(manager, depotByID)
	require.NotContains(t, own, "'TENANT'")
	require.Contains(t, own, "v.depot_id IN (SELECT depot_id FROM app.v_actor_depot)")

	named := aggregateScope(manager, depotByName)
	require.Contains(t, named, "v.key_name IN (SELECT d.name FROM app.depot d JOIN app.v_actor_depot ad ON ad.depot_id = d.id)")
	require.True(t, strings.Contains(aggregateScope(controller, depotByName), "(SELECT name FROM app.depot WHERE id = $1)"))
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
	q := url.Values{"from": {"2026-08-01"}, "bad": {"01/08/2026"}, "n": {"7"}, "zero": {"0"}, "level": {"DEPOT"}, "flag": {"true"},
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

	require.True(t, boolParam(q, "flag"))
	require.False(t, boolParam(q, "missing"))
}

func TestDepotRowsScopeListsOnlyReachableDepots(t *testing.T) {
	controller := auth.Actor{Role: auth.RoleController}
	technician := auth.Actor{Role: auth.RoleTechnician}
	require.Contains(t, depotRowsScope(controller, depotByName), "v.level = 'DEPOT'")
	require.NotContains(t, depotRowsScope(controller, depotByName), "v_actor_depot")
	require.Contains(t, depotRowsScope(technician, depotByName), "v.key_name IN (SELECT d.name FROM app.depot d JOIN app.v_actor_depot ad ON ad.depot_id = d.id)")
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
