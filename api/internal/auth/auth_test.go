package auth_test

import (
	"testing"

	"github.com/stretchr/testify/require"

	"tyreplatform/api/internal/auth"
)

func TestRoleCapabilities(t *testing.T) {
	tests := []struct {
		name string
		role auth.Role
		can  []auth.Capability
		cant []auth.Capability
	}{
		{
			name: "driver",
			role: auth.RoleDriver,
			can:  []auth.Capability{auth.CaptureInspection},
			cant: []auth.Capability{auth.ViewFleet, auth.ManageAssets, auth.LogRetread, auth.ViewValuation, auth.ManageConfig, auth.ManageUsers, auth.ManageTemplates, auth.InviteDriver, auth.VoidInspection, auth.ManageExceptions},
		},
		{
			name: "technician",
			role: auth.RoleTechnician,
			can:  []auth.Capability{auth.ViewFleet},
			cant: []auth.Capability{auth.CaptureInspection, auth.ManageAssets, auth.LogRetread, auth.ViewValuation, auth.ManageConfig, auth.ManageTemplates, auth.InviteDriver, auth.VoidInspection, auth.ManageExceptions},
		},
		{
			name: "controller",
			role: auth.RoleController,
			can:  []auth.Capability{auth.ViewFleet, auth.CaptureInspection, auth.ManageAssignments, auth.ManageAssets, auth.LogRetread, auth.ViewValuation, auth.ManageConfig, auth.InviteDriver, auth.VoidInspection, auth.ManageExceptions},
			cant: []auth.Capability{auth.ManageUsers, auth.ManageTemplates},
		},
		{
			name: "depot manager",
			role: auth.RoleDepotManager,
			can:  []auth.Capability{auth.ViewFleet, auth.CaptureInspection, auth.ManageAssignments, auth.ManageAssets, auth.LogRetread, auth.ViewValuation, auth.ManageConfig, auth.InviteDriver, auth.VoidInspection, auth.ManageExceptions},
			cant: []auth.Capability{auth.ManageUsers, auth.ManageTemplates},
		},
		{
			name: "org admin",
			role: auth.RoleOrgAdmin,
			can:  []auth.Capability{auth.ViewFleet, auth.CaptureInspection, auth.ManageAssignments, auth.ManageAssets, auth.LogRetread, auth.ViewValuation, auth.ManageConfig, auth.ManageUsers, auth.ManageTemplates, auth.VoidInspection, auth.ManageExceptions},
			cant: []auth.Capability{auth.InviteDriver},
		},
		{
			name: "platform admin",
			role: auth.RolePlatformAdmin,
			can:  nil,
			cant: []auth.Capability{auth.ViewFleet, auth.CaptureInspection, auth.ViewValuation, auth.ManageUsers, auth.InviteDriver},
		},
		{
			name: "unknown role",
			role: auth.Role("NOT_A_ROLE"),
			can:  nil,
			cant: []auth.Capability{auth.ViewFleet, auth.CaptureInspection, auth.ManageAssets, auth.ViewValuation, auth.InviteDriver},
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			a := auth.Actor{Role: tt.role}
			for _, c := range tt.can {
				require.True(t, a.Can(c), "%s must hold %s", tt.role, c)
			}
			for _, c := range tt.cant {
				require.False(t, a.Can(c), "%s must not hold %s", tt.role, c)
			}
			require.Len(t, a.Capabilities(), len(tt.can), "Capabilities must list exactly what Can allows")
		})
	}
}

func TestHoldsAnswersForARoleNotTheCaller(t *testing.T) {
	require.False(t, auth.Holds(auth.RoleTechnician, auth.CaptureInspection))
	require.True(t, auth.Holds(auth.RoleTechnician, auth.ViewFleet))
	require.True(t, auth.Holds(auth.RoleDriver, auth.CaptureInspection))
	require.False(t, auth.Holds("UNKNOWN", auth.CaptureInspection))
}

func TestCapabilitiesIsACopy(t *testing.T) {
	a := auth.Actor{Role: auth.RoleDriver}
	got := a.Capabilities()
	require.Equal(t, []auth.Capability{auth.CaptureInspection}, got)

	got[0] = auth.ManageUsers
	require.Equal(t, []auth.Capability{auth.CaptureInspection}, a.Capabilities())
	require.False(t, a.Can(auth.ManageUsers))
}

func TestScopeDefaultsToDepot(t *testing.T) {
	tests := []struct {
		role auth.Role
		want auth.Scope
	}{
		{auth.RoleController, auth.ScopeTenant},
		{auth.RoleOrgAdmin, auth.ScopeTenant},
		{auth.RoleTechnician, auth.ScopeDepot},
		{auth.RoleDepotManager, auth.ScopeDepot},
		{auth.RoleDriver, auth.ScopeDepot},
		{auth.RolePlatformAdmin, auth.ScopeDepot},
		{auth.Role("SOMETHING_ADDED_LATER"), auth.ScopeDepot},
		{auth.Role(""), auth.ScopeDepot},
	}
	for _, tt := range tests {
		t.Run(string(tt.role), func(t *testing.T) {
			require.Equal(t, tt.want, auth.Actor{Role: tt.role}.Scope())
		})
	}
}
