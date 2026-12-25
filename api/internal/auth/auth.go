package auth

import "github.com/google/uuid"

type Role string

const (
	RoleDriver        Role = "DRIVER"
	RoleTechnician    Role = "TECHNICIAN"
	RoleController    Role = "CONTROLLER"
	RoleDepotManager  Role = "DEPOT_MANAGER"
	RoleOrgAdmin      Role = "ORG_ADMIN"
	RolePlatformAdmin Role = "PLATFORM_ADMIN"
)

type Capability string

const (
	ViewFleet         Capability = "ViewFleet"
	CaptureInspection Capability = "CaptureInspection"
	ManageAssignments Capability = "ManageAssignments"
	ManageAssets      Capability = "ManageAssets"
	LogRetread        Capability = "LogRetread"
	ViewValuation     Capability = "ViewValuation"
	ManageConfig      Capability = "ManageConfig"
	ManageTemplates   Capability = "ManageTemplates"
	ManageUsers       Capability = "ManageUsers"
	InviteDriver      Capability = "InviteDriver"
	VoidInspection    Capability = "VoidInspection"
	ManageExceptions  Capability = "ManageExceptions"
)

var capabilities = map[Role][]Capability{
	RoleDriver:       {CaptureInspection},
	RoleTechnician:   {ViewFleet},
	RoleController:   {ViewFleet, CaptureInspection, ManageAssignments, ManageAssets, LogRetread, ViewValuation, ManageConfig, InviteDriver, VoidInspection, ManageExceptions},
	RoleDepotManager: {ViewFleet, CaptureInspection, ManageAssignments, ManageAssets, LogRetread, ViewValuation, ManageConfig, InviteDriver, VoidInspection, ManageExceptions},
	RoleOrgAdmin:     {ViewFleet, CaptureInspection, ManageAssignments, ManageAssets, LogRetread, ViewValuation, ManageConfig, ManageUsers, ManageTemplates, VoidInspection, ManageExceptions},
}

type Scope int

const (
	ScopeDepot Scope = iota
	ScopeTenant
)

var scopes = map[Role]Scope{
	RoleController: ScopeTenant,
	RoleOrgAdmin:   ScopeTenant,
}

func (a Actor) Scope() Scope { return scopes[a.Role] }

type Actor struct {
	UserID      uuid.UUID
	TenantID    uuid.UUID
	DisplayName string
	Role        Role
	DepotIDs    []uuid.UUID
}

func (a Actor) Can(c Capability) bool { return Holds(a.Role, c) }

func Holds(r Role, c Capability) bool {
	for _, held := range capabilities[r] {
		if held == c {
			return true
		}
	}
	return false
}

func (a Actor) Capabilities() []Capability {
	held := capabilities[a.Role]
	out := make([]Capability, len(held))
	copy(out, held)
	return out
}
