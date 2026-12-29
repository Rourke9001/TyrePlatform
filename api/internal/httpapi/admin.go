package httpapi

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/store"
)

type axleConfigurationJSON struct {
	ID        string `json:"id"`
	Code      string `json:"code"`
	Name      string `json:"name"`
	Version   int    `json:"version"`
	AxleCount int    `json:"axleCount"`
}

func listAxleConfigurations(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		configs := []axleConfigurationJSON{}
		ok := withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.ManageAssets); err != nil {
				return err
			}
			rows, err := tx.Query(ctx,
				`SELECT id, code, name, version, axle_count
				   FROM app.axle_configuration
				  WHERE active
				  ORDER BY code, version`)
			if err != nil {
				return fmt.Errorf("listing axle configurations: %w", err)
			}
			defer rows.Close()
			for rows.Next() {
				var c axleConfigurationJSON
				var id uuid.UUID
				if err := rows.Scan(&id, &c.Code, &c.Name, &c.Version, &c.AxleCount); err != nil {
					return fmt.Errorf("scanning axle configuration: %w", err)
				}
				c.ID = id.String()
				configs = append(configs, c)
			}
			return rows.Err()
		})
		if !ok {
			return
		}
		writeJSON(ctx, w, configs)
	}
}

type createVehicleRequest struct {
	FleetNumber     string  `json:"fleetNumber"`
	Registration    *string `json:"registration"`
	Description     *string `json:"description"`
	ConfigurationID string  `json:"configurationId"`
	UnitKind        string  `json:"unitKind"`
	HomeDepotID     *string `json:"homeDepotId"`
}

type vehicleInsert struct {
	fleetNumber     string
	registration    *string
	description     *string
	configurationID uuid.UUID
	unitKind        string
	homeDepotID     *uuid.UUID
}

var unitKinds = map[string]bool{"HORSE": true, "TRAILER": true, "RIGID": true, "LIGHT": true}

func (b createVehicleRequest) validate() (vehicleInsert, error) {
	var v vehicleInsert
	var err error
	if v.fleetNumber, err = requiredText("fleetNumber", b.FleetNumber); err != nil {
		return v, err
	}

	if b.UnitKind == "" {
		return v, invalid("unitKind", "is required")
	}
	if !unitKinds[b.UnitKind] {
		return v, invalid("unitKind", "must be one of HORSE, TRAILER, RIGID, LIGHT")
	}
	v.unitKind = b.UnitKind

	id, err := uuid.Parse(b.ConfigurationID)
	if err != nil {
		return v, invalid("configurationId", "must be a uuid")
	}
	v.configurationID = id

	if b.HomeDepotID != nil && strings.TrimSpace(*b.HomeDepotID) != "" {
		depot, err := uuid.Parse(*b.HomeDepotID)
		if err != nil {
			return v, invalid("homeDepotId", "must be a uuid")
		}
		v.homeDepotID = &depot
	}

	if v.registration, err = text("registration", b.Registration); err != nil {
		return v, err
	}
	if v.description, err = text("description", b.Description); err != nil {
		return v, err
	}
	return v, nil
}

func createVehicle(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		var body createVehicleRequest
		if !decodeJSON(w, r, &body) {
			return
		}
		ins, err := body.validate()
		if refuseInvalid(w, r, err) {
			return
		}

		var created fleetUnitJSON
		ok := withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.ManageAssets); err != nil {
				return err
			}
			if a.Scope() != auth.ScopeTenant {
				if ins.homeDepotID == nil {
					return refusalError{refusal{
						status:  http.StatusUnprocessableEntity,
						code:    codeInvalidSubmission,
						message: "homeDepotId is required when you manage a depot rather than the whole fleet",
					}}
				}
				if !slices.Contains(a.DepotIDs, *ins.homeDepotID) {
					return refusalError{refusal{
						status:  http.StatusUnprocessableEntity,
						code:    codeInvalidSubmission,
						message: "homeDepotId must be one of your own depots",
					}}
				}
			}
			if err := refuseClosedLayout(ctx, tx, ins.configurationID.String()); err != nil {
				return err
			}
			if ins.homeDepotID != nil {
				if err := refuseUnlessDepotOrStore(ctx, tx, ins.homeDepotID.String()); err != nil {
					return err
				}
			}
			var id uuid.UUID
			err := tx.QueryRow(ctx,
				`INSERT INTO app.vehicle
				   (tenant_id, fleet_number, registration, description,
				    configuration_id, unit_kind, home_depot_id)
				 VALUES (app.current_tenant_id(), $1, $2, $3, $4, $5::app.unit_kind, $6)
				 RETURNING id, fleet_number, registration, unit_kind::text, status::text`,
				ins.fleetNumber, ins.registration, ins.description,
				ins.configurationID, ins.unitKind, ins.homeDepotID).
				Scan(&id, &created.FleetNumber, &created.Registration, &created.UnitKind, &created.Status)
			if err != nil {
				return fmt.Errorf("creating vehicle: %w", err)
			}
			created.ID = id.String()
			return nil
		})
		if !ok {
			return
		}
		writeStatus(ctx, w, http.StatusCreated, created)
	}
}

type createUserRequest struct {
	Email       string  `json:"email"`
	DisplayName string  `json:"displayName"`
	StaffNumber *string `json:"staffNumber"`
	Role        string  `json:"role"`
	Reactivate  bool    `json:"reactivate"`
}

type userInsert struct {
	email            string
	displayName      string
	staffNumber      *string
	clearStaffNumber bool
	role             string
	reactivate       bool
}

var tenantRoles = map[string]bool{
	"DRIVER": true, "TECHNICIAN": true, "CONTROLLER": true,
	"DEPOT_MANAGER": true, "ORG_ADMIN": true,
}

func (b createUserRequest) validate() (userInsert, error) {
	var u userInsert
	var err error
	if u.email, err = requiredText("email", b.Email); err != nil {
		return u, err
	}
	if u.displayName, err = requiredText("displayName", b.DisplayName); err != nil {
		return u, err
	}

	if b.Role == "" {
		return u, invalid("role", "is required")
	}
	if !tenantRoles[b.Role] {
		return u, invalid("role", "is not a role this tenant may create")
	}
	u.role = b.Role

	if u.staffNumber, err = text("staffNumber", b.StaffNumber); err != nil {
		return u, err
	}
	u.clearStaffNumber = b.StaffNumber != nil && u.staffNumber == nil
	u.reactivate = b.Reactivate
	return u, nil
}

func mayCreateRole(a auth.Actor, role string) error {
	if a.Can(auth.ManageUsers) {
		return nil
	}
	if a.Can(auth.InviteDriver) && role == string(auth.RoleDriver) {
		return nil
	}
	return fmt.Errorf("%w: %s may not create %s", errForbidden, a.Role, role)
}

func createUser(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		var body createUserRequest
		if !decodeJSON(w, r, &body) {
			return
		}
		ins, err := body.validate()
		if refuseInvalid(w, r, err) {
			return
		}

		var created userJSON
		var createdID uuid.UUID
		status := http.StatusCreated
		ok := withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := mayCreateRole(a, ins.role); err != nil {
				return err
			}

			var existingActive bool
			lookup := tx.QueryRow(ctx,
				`SELECT active FROM app.app_user WHERE lower(email) = lower($1)`,
				ins.email).
				Scan(&existingActive)
			switch {
			case lookup == nil && existingActive:
				return refusalError{refusal{http.StatusConflict, codeEmailTaken, msgEmailTaken}}
			case lookup == nil && !a.Can(auth.ManageUsers):
				return refusalError{refusal{http.StatusForbidden, codeReactivateForbidden, msgReactivateForbidden}}
			case lookup == nil && !ins.reactivate:
				return refusalError{refusal{http.StatusConflict, codeEmailInactive, msgEmailInactive}}
			case lookup == nil:
				status = http.StatusOK
				err := tx.QueryRow(ctx,
					`UPDATE app.app_user
					    SET active = true, display_name = $2,
					        staff_number = CASE WHEN $5 THEN NULL
					                            ELSE COALESCE($3, staff_number) END,
					        role = $4::app.user_role
					  WHERE lower(email) = lower($1) AND NOT active
					 RETURNING id, email, display_name, role::text, staff_number, active`,
					ins.email, ins.displayName, ins.staffNumber, ins.role, ins.clearStaffNumber).
					Scan(&createdID, &created.Email, &created.DisplayName, &created.Role,
						&created.StaffNumber, &created.Active)
				if errors.Is(err, pgx.ErrNoRows) {
					return refusalError{refusal{http.StatusConflict, codeEmailTaken, msgEmailTaken}}
				}
				if err != nil {
					return fmt.Errorf("reactivating user: %w", err)
				}
				created.ID = createdID.String()
				return nil
			case errors.Is(lookup, pgx.ErrNoRows) && ins.reactivate:
				return refusalError{refusal{http.StatusConflict, codeNothingToReactivate, msgNothingToReactivate}}
			case errors.Is(lookup, pgx.ErrNoRows):
			default:
				return fmt.Errorf("checking for an existing user: %w", lookup)
			}

			err := tx.QueryRow(ctx,
				`INSERT INTO app.app_user
				   (tenant_id, email, display_name, staff_number, role)
				 VALUES (app.current_tenant_id(), $1, $2, $3, $4::app.user_role)
				 RETURNING id, email, display_name, role::text, staff_number, active`,
				ins.email, ins.displayName, ins.staffNumber, ins.role).
				Scan(&createdID, &created.Email, &created.DisplayName, &created.Role,
					&created.StaffNumber, &created.Active)
			if err != nil {
				return fmt.Errorf("creating user: %w", err)
			}
			created.ID = createdID.String()
			return nil
		})
		if !ok {
			return
		}
		writeStatus(ctx, w, status, created)
	}
}

type userJSON struct {
	ID          string  `json:"id"`
	Email       string  `json:"email"`
	DisplayName string  `json:"displayName"`
	Role        string  `json:"role"`
	StaffNumber *string `json:"staffNumber"`
	Active      bool    `json:"active"`
}

func refuseNonCapturer(ctx context.Context, tx pgx.Tx, field string, userID uuid.UUID) error {
	var role string
	err := tx.QueryRow(ctx, `SELECT role::text FROM app.app_user WHERE id = $1`, userID).Scan(&role)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("reading the role of user %s: %w", userID, err)
	}
	if !auth.Holds(auth.Role(role), auth.CaptureInspection) {
		return refusalError{refusal{
			status:  http.StatusUnprocessableEntity,
			code:    codeInvalidSubmission,
			message: field + " names a user whose role cannot capture inspections",
		}}
	}
	return nil
}
