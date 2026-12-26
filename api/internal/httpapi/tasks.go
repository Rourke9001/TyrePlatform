package httpapi

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/store"
)

type taskJSON struct {
	ID          string `json:"id"`
	VehicleID   string `json:"vehicleId"`
	FleetNumber string `json:"fleetNumber"`
	DueAt       string `json:"dueAt"`
	State       string `json:"state"`
	Overdue     bool   `json:"overdue"`
}

// Escalated is true for an outstanding task that no driver is responsible for.
type unitTaskJSON struct {
	taskJSON
	ResponsibleUserID      *string `json:"responsibleUserId"`
	ResponsibleDisplayName *string `json:"responsibleDisplayName"`
	ResponsibleVia         *string `json:"responsibleVia"`
	Escalated              bool    `json:"escalated"`
}

// CaptureVehicleID is the unit to open for this task: a coupled trailer is
// inspected through its motive when the driver may capture that motive.
type myTaskJSON struct {
	taskJSON
	CaptureVehicleID string `json:"captureVehicleId"`
}

func loadUnitTasks(ctx context.Context, tx pgx.Tx, vehicleID *uuid.UUID, taskID *uuid.UUID) ([]unitTaskJSON, error) {
	out := []unitTaskJSON{}
	rows, err := tx.Query(ctx, `
		SELECT t.id, t.vehicle_id, v.fleet_number, t.due_at, t.state::text, t.overdue,
		       t.escalated, t.responsible_user_id, u.display_name, t.responsible_via
		  FROM app.v_inspection_task_driver t
		  JOIN app.vehicle v ON v.id = t.vehicle_id
		  LEFT JOIN app.app_user u ON u.id = t.responsible_user_id
		 WHERE ($1::uuid IS NULL OR t.vehicle_id = $1)
		   AND ($2::uuid IS NULL OR t.id = $2)
		   AND t.outstanding
		 ORDER BY t.due_at, t.id`, vehicleID, taskID)
	if err != nil {
		return nil, fmt.Errorf("listing unit tasks: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var (
			t                 unitTaskJSON
			id, taskVehicleID uuid.UUID
			due               time.Time
			responsibleUserID *uuid.UUID
		)
		if err := rows.Scan(&id, &taskVehicleID, &t.FleetNumber, &due, &t.State, &t.Overdue,
			&t.Escalated, &responsibleUserID, &t.ResponsibleDisplayName, &t.ResponsibleVia); err != nil {
			return nil, fmt.Errorf("scanning unit task row: %w", err)
		}
		t.ID = id.String()
		t.VehicleID = taskVehicleID.String()
		t.DueAt = due.UTC().Format(time.RFC3339)
		if responsibleUserID != nil {
			s := responsibleUserID.String()
			t.ResponsibleUserID = &s
		}
		out = append(out, t)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("reading unit tasks: %w", err)
	}
	return out, nil
}

func listUnitTasks(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		vehicleID, ok := pathID(w, r, "vehicleID")
		if !ok {
			return
		}
		out := []unitTaskJSON{}
		ok = withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.ViewFleet); err != nil {
				return err
			}
			var visible bool
			if err := tx.QueryRow(ctx,
				`SELECT EXISTS (SELECT 1 FROM `+unitSource(a)+` s WHERE s.id = $1)`, vehicleID).Scan(&visible); err != nil {
				return fmt.Errorf("resolving unit %s: %w", vehicleID, err)
			}
			if !visible {
				return nil
			}
			loaded, err := loadUnitTasks(ctx, tx, &vehicleID, nil)
			if err != nil {
				return err
			}
			out = loaded
			return nil
		})
		if !ok {
			return
		}
		writeJSON(ctx, w, out)
	}
}

func listMyTasks(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		tasks := []myTaskJSON{}
		ok := withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.CaptureInspection); err != nil {
				return err
			}
			rows, err := tx.Query(ctx,
				`SELECT t.id, t.vehicle_id, v.fleet_number, t.due_at, t.state::text, t.overdue,
				        t.capture_vehicle_id
				   FROM app.v_my_inspection_task t
				   JOIN app.vehicle v ON v.id = t.vehicle_id
				  ORDER BY t.due_at`)
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
				var t myTaskJSON
				var due time.Time
				if err := rows.Scan(&t.ID, &t.VehicleID, &t.FleetNumber, &due, &t.State, &t.Overdue,
					&t.CaptureVehicleID); err != nil {
					return err
				}
				t.DueAt = due.UTC().Format(time.RFC3339)
				tasks = append(tasks, t)
			}
			return rows.Err()
		})
		if !ok {
			return
		}
		writeJSON(ctx, w, tasks)
	}
}

type scheduleTaskRequest struct {
	DueOn         *string `json:"dueOn"`
	NomineeUserID *string `json:"nomineeUserId"`
}

func scheduleInspectionTask(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		vehicleID, ok := pathID(w, r, "vehicleID")
		if !ok {
			return
		}
		var body scheduleTaskRequest
		if !decodeJSON(w, r, &body) {
			return
		}
		var nominee *uuid.UUID
		if body.NomineeUserID != nil {
			id, err := uuidField("nomineeUserId", *body.NomineeUserID)
			if refuseInvalid(w, r, err) {
				return
			}
			nominee = &id
		}
		dueOn, err := dateField("dueOn", body.DueOn)
		if refuseInvalid(w, r, err) {
			return
		}
		var task unitTaskJSON
		ok = withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.ManageAssignments); err != nil {
				return err
			}
			if err := lockUnitInScope(ctx, tx, a, vehicleID, "no such unit in this fleet"); err != nil {
				return err
			}
			if nominee != nil {
				if err := refuseNonCapturer(ctx, tx, "nomineeUserId", *nominee); err != nil {
					return err
				}
			}
			var taskID uuid.UUID
			if err := tx.QueryRow(ctx,
				`SELECT app.create_inspection_task($1, $2::date, $3::uuid)`,
				vehicleID, dueOn, nominee).Scan(&taskID); err != nil {
				return fmt.Errorf("scheduling inspection on unit %s: %w", vehicleID, err)
			}
			created, err := loadTask(ctx, tx, taskID)
			if err != nil {
				return err
			}
			task = created
			return nil
		})
		if !ok {
			return
		}
		writeStatus(ctx, w, http.StatusCreated, task)
	}
}

type nominationRequest struct {
	UserID string `json:"userId"`
}

func nominateForTask(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		taskID, ok := pathID(w, r, "taskID")
		if !ok {
			return
		}
		var body nominationRequest
		if !decodeJSON(w, r, &body) {
			return
		}
		userID, err := uuidField("userId", body.UserID)
		if refuseInvalid(w, r, err) {
			return
		}
		const notFound = "no such inspection task in this fleet"
		var task unitTaskJSON
		ok = withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.ManageAssignments); err != nil {
				return err
			}
			if a.Scope() != auth.ScopeTenant {
				var vehicleID uuid.UUID
				err := tx.QueryRow(ctx,
					`SELECT vehicle_id FROM app.inspection_task WHERE id = $1`, taskID).Scan(&vehicleID)
				if errors.Is(err, pgx.ErrNoRows) {
					return refusalError{refusal{status: http.StatusNotFound, code: codeNotFound, message: notFound}}
				}
				if err != nil {
					return fmt.Errorf("resolving task %s: %w", taskID, err)
				}
				if err := lockUnitInScope(ctx, tx, a, vehicleID, notFound); err != nil {
					return err
				}
			}
			if err := refuseNonCapturer(ctx, tx, "userId", userID); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `SELECT app.nominate_for_task($1, $2)`, taskID, userID); err != nil {
				return fmt.Errorf("nominating for task %s: %w", taskID, err)
			}
			read, err := loadTask(ctx, tx, taskID)
			if err != nil {
				return err
			}
			task = read
			return nil
		})
		if !ok {
			return
		}
		writeStatus(ctx, w, http.StatusCreated, task)
	}
}

func loadTask(ctx context.Context, tx pgx.Tx, taskID uuid.UUID) (unitTaskJSON, error) {
	rows, err := loadUnitTasks(ctx, tx, nil, &taskID)
	if err != nil {
		return unitTaskJSON{}, fmt.Errorf("reading back task %s: %w", taskID, err)
	}
	if len(rows) != 1 {
		return unitTaskJSON{}, fmt.Errorf("reading back task %s: %d rows", taskID, len(rows))
	}
	return rows[0], nil
}
