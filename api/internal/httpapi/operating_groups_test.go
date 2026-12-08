package httpapi_test

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/httpapi"
)

// ViewFleet, as the depot and catalogue reads are: the unit screen, open to
// ViewFleet, names a unit's group (TYRE-109, spec lead's call 1).
func TestOperatingGroupsAreCapabilityGated(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, _ := plantTenant(t, ctx, admin, "groups-gate")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	tests := []struct {
		role auth.Role
		want int
	}{
		{auth.RoleDriver, http.StatusForbidden},
		{auth.RoleTechnician, http.StatusOK},
		{auth.RoleController, http.StatusOK},
		{auth.RoleDepotManager, http.StatusOK},
		{auth.RoleOrgAdmin, http.StatusOK},
	}
	for _, tt := range tests {
		t.Run(string(tt.role), func(t *testing.T) {
			userID := plantUser(t, ctx, admin, tenantID, tt.role)
			rec := get(t, h, "/api/operating-groups", tenantID.String(), userID.String())
			require.Equal(t, tt.want, rec.Code, rec.Body.String())
		})
	}
}

// Active groups of one tenant, by name; a retired group is not offered
// (DR-014), another tenant's never is (rule 1), and none is [] on the wire.
func TestOperatingGroupsOfferOneTenantsActiveGroupsByName(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantA, _ := plantTenant(t, ctx, admin, "groups-a")
	tenantB, _ := plantTenant(t, ctx, admin, "groups-b")
	tenantC, _ := plantTenant(t, ctx, admin, "groups-c")
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	northern := plantNamed(t, ctx, admin, "operating_group", tenantA, "Northern", true)
	eastern := plantNamed(t, ctx, admin, "operating_group", tenantA, "Eastern", true)
	plantNamed(t, ctx, admin, "operating_group", tenantA, "Western", false)
	plantNamed(t, ctx, admin, "operating_group", tenantB, "Southern", true)

	tech := plantUser(t, ctx, admin, tenantA, auth.RoleTechnician)
	rec := get(t, h, "/api/operating-groups", tenantA.String(), tech.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.JSONEq(t,
		`[{"id":"`+eastern.String()+`","name":"Eastern"},{"id":"`+northern.String()+`","name":"Northern"}]`,
		rec.Body.String())

	techC := plantUser(t, ctx, admin, tenantC, auth.RoleTechnician)
	rec = get(t, h, "/api/operating-groups", tenantC.String(), techC.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Equal(t, "[]", strings.TrimSpace(rec.Body.String()))
}

// The unit read names whatever group the unit holds, active or not, so a
// retired group still shows (TYRE-109 D2, Review Focus 1).
func TestUnitReadNamesItsOperatingGroup(t *testing.T) {
	ctx := context.Background()
	s, admin := testStore(t, ctx)
	tenantID, mine, _, _, _, _ := plantUnitFixture(t, ctx, admin, "group-name")
	controller := plantUser(t, ctx, admin, tenantID, auth.RoleController)
	groupID := plantNamed(t, ctx, admin, "operating_group", tenantID, "Long haul", true)
	h := httpapi.New(s, httpapi.HeaderActorResolver{})

	rec := get(t, h, "/api/vehicles/"+mine.String(), tenantID.String(), controller.String())
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	require.Contains(t, rec.Body.String(), `"operatingGroupName":null`)

	set := patchedUnit(t, h, mine.String(), tenantID.String(), controller.String(),
		`{"operatingGroupId":"`+groupID.String()+`"}`)
	require.NotNil(t, set.OperatingGroupName)
	require.Equal(t, "Long haul", *set.OperatingGroupName)

	_, err := admin.Exec(ctx, `UPDATE app.operating_group SET active = false WHERE id = $1`, groupID)
	require.NoError(t, err)
	retired := unitRead(t, h, mine.String(), tenantID.String(), controller.String())
	require.NotNil(t, retired.OperatingGroupName, "a retired group is still the unit's")
	require.Equal(t, "Long haul", *retired.OperatingGroupName)

	cleared := patchedUnit(t, h, mine.String(), tenantID.String(), controller.String(),
		`{"operatingGroupId":""}`)
	require.Nil(t, cleared.OperatingGroupName)
}

// unitRead reads one unit and answers its body, the 200 asserted here.
func unitRead(t *testing.T, h http.Handler, vehicleID, tenant, user string) unitBody {
	t.Helper()
	rec := get(t, h, "/api/vehicles/"+vehicleID, tenant, user)
	require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
	var out unitBody
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &out))
	return out
}
