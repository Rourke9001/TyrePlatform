// Package auth holds the authorisation vocabulary: who is acting, what role
// they hold, and what that role may do. It knows nothing of HTTP and nothing
// of SQL. The resolver supplies identity, the store supplies the role, and
// this package answers only "may they".
package auth

import "github.com/google/uuid"

// Role mirrors app.user_role. The database is the authority (ADR-0011); this
// type exists only so Go can hold the value it read.
type Role string

const (
	RoleDriver        Role = "DRIVER"
	RoleTechnician    Role = "TECHNICIAN"
	RoleController    Role = "CONTROLLER"
	RoleDepotManager  Role = "DEPOT_MANAGER"
	RoleOrgAdmin      Role = "ORG_ADMIN"
	RolePlatformAdmin Role = "PLATFORM_ADMIN"
)

// Capability is what a handler asserts. Handlers never test a role name: the
// fleet-controller and asset-controller jobs are one role (SRS §4.3,
// FR-FIT-018), and separating them later has to be an edit to the table
// below rather than a sweep through every handler.
type Capability string

const (
	ViewFleet         Capability = "ViewFleet"
	CaptureInspection Capability = "CaptureInspection"
	ManageAssignments Capability = "ManageAssignments"
	ManageAssets      Capability = "ManageAssets"
	LogRetread        Capability = "LogRetread"
	// ViewValuation gates every monetary field and its aggregates: purchase
	// price, rand/mm, casing value, tread value, total value, sale proceeds
	// (FR-AUT-005a). The restriction is enforced server-side by projection: a
	// client surface that omits the field is not the control (NFR-SEC-006).
	ViewValuation Capability = "ViewValuation"
	ManageConfig  Capability = "ManageConfig"
	// ManageTemplates is separate from ManageConfig on purpose (D8). A tenant
	// picks its axle configuration from the platform-seeded library
	// (FR-CFG-001..007); authoring one outside it is ORG_ADMIN's alone,
	// because a wrong template silently corrupts every position on every unit
	// that uses it. ManageConfig reaches thresholds, bands, rates and cadence
	// and is held by CONTROLLER and DEPOT_MANAGER. Sharing a gate would hand
	// template authoring to both.
	ManageTemplates Capability = "ManageTemplates"
	ManageUsers     Capability = "ManageUsers"
	// InviteDriver is ManageUsers narrowed to one role (D9, amending
	// FR-AUT-010). Driver onboarding otherwise queues behind the one person
	// holding ManageUsers, and the fleet stops capturing while it waits. It
	// grants no path to create or promote an administrator: createUser pairs
	// it with the requested role, and DRIVER is the only pairing it accepts,
	// so there is no privilege escalation to reason about.
	InviteDriver Capability = "InviteDriver"
	// VoidInspection is FR-INS-012's "CONTROLLER or higher": the one
	// correction an immutable inspection has. It is not folded into
	// ManageAssets because voiding rewrites what the register prices, which
	// a role that may edit a unit's registration should not inherit by
	// accident (ADR-0011).
	VoidInspection Capability = "VoidInspection"
	// ManageExceptions works an exception record: acknowledge, assign, mark
	// actioned and close (FR-EXC-007, 008). Controllers and org admins act
	// across the tenant and depot managers on their own depots, by the scope
	// views; technicians see the list and cannot act (U264 items 1 and 5).
	ManageExceptions Capability = "ManageExceptions"
)

// FR-AUT-005..009, D1. DEPOT_MANAGER holds everything CONTROLLER does;
// FR-AUT-008's depot narrowing lives in the scope views, not here.
// ManageConfig has no depot-scoped variant (D1); template authoring is held
// away from it entirely (TYRE-84).
var capabilities = map[Role][]Capability{
	RoleDriver:       {CaptureInspection},
	RoleTechnician:   {ViewFleet},
	RoleController:   {ViewFleet, CaptureInspection, ManageAssignments, ManageAssets, LogRetread, ViewValuation, ManageConfig, InviteDriver, VoidInspection, ManageExceptions},
	RoleDepotManager: {ViewFleet, CaptureInspection, ManageAssignments, ManageAssets, LogRetread, ViewValuation, ManageConfig, InviteDriver, VoidInspection, ManageExceptions},
	RoleOrgAdmin:     {ViewFleet, CaptureInspection, ManageAssignments, ManageAssets, LogRetread, ViewValuation, ManageConfig, ManageUsers, ManageTemplates, VoidInspection, ManageExceptions},
}

// Scope is how much of the tenant an actor reads. It is deliberately not a
// capability: CONTROLLER and DEPOT_MANAGER may do the same things
// (FR-AUT-008) and differ only in breadth, so folding breadth into the
// capability table would make two different questions share one answer.
// Handlers ask for the scope and compose the matching view; the role name
// stays in this package.
type Scope int

const (
	// ScopeDepot is the zero value on purpose. A role absent from the table
	// below reads only its own depots, so a role added later without a scope
	// entry is under-permissioned and visibly broken rather than silently
	// handed the whole tenant. The same absence-fails-closed rule governs
	// capabilities above: PLATFORM_ADMIN holds none because its rows carry a
	// NULL tenant_id and are never the actor on a tenant-scoped request
	// (ADR-0011), so an unrecognised role in either map answers "may do
	// nothing" rather than "may do everything".
	ScopeDepot Scope = iota
	ScopeTenant
)

// FR-AUT-006/007/008. Only the tenant-wide roles appear; everything else
// takes the depot-narrowed zero value.
var scopes = map[Role]Scope{
	RoleController: ScopeTenant,
	RoleOrgAdmin:   ScopeTenant,
}

func (a Actor) Scope() Scope { return scopes[a.Role] }

// Actor is the resolved caller: who they are, which tenant they act for, and
// what the database says they may do.
type Actor struct {
	UserID      uuid.UUID
	TenantID    uuid.UUID
	DisplayName string
	Role        Role
	DepotIDs    []uuid.UUID
}

func (a Actor) Can(c Capability) bool { return Holds(a.Role, c) }

// Holds is Can for a user who is not the caller. A trip or a nomination
// names someone who must be able to act on it, and only this table says
// whether their role can.
func Holds(r Role, c Capability) bool {
	for _, held := range capabilities[r] {
		if held == c {
			return true
		}
	}
	return false
}

// Capabilities lists what the actor may do, for GET /api/me. The client uses
// it to decide what to render; the server re-checks on every request
// (NFR-SEC-006). The copy is deliberate. The caller must not be able to
// edit the table through the slice it is handed.
func (a Actor) Capabilities() []Capability {
	held := capabilities[a.Role]
	out := make([]Capability, len(held))
	copy(out, held)
	return out
}
