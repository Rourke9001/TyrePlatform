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

type observationDriverJSON struct {
	ID          string `json:"id"`
	DisplayName string `json:"displayName"`
}

type observationRigJSON struct {
	ID                string   `json:"id"`
	MotiveFleetNumber string   `json:"motiveFleetNumber"`
	Members           []string `json:"members"`
}

type observationJSON struct {
	ID           string                `json:"id"`
	InspectionID string                `json:"inspectionId"`
	StartedAt    string                `json:"startedAt"`
	SubmittedAt  string                `json:"submittedAt"`
	Driver       observationDriverJSON `json:"driver"`
	Rig          observationRigJSON    `json:"rig"`
	Observed     []string              `json:"observed"`
	Removed      []string              `json:"removed"`
	Stale        bool                  `json:"stale"`
}

type observationNoteRequest struct {
	Note *string `json:"note"`
}

const pendingObservationWhere = `w.warning_code = 'FR-INS-063'
   AND w.source = 'SERVER'
   AND i.state <> 'VOIDED'
   AND NOT EXISTS (SELECT 1 FROM app.composition_observation o WHERE o.warning_id = w.id)`

func listObservations(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		out := []observationJSON{}
		ok := withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.ViewFleet); err != nil {
				return err
			}
			rows, err := tx.Query(ctx, `
				SELECT w.id, i.id, i.started_at, i.submitted_at,
				       u.id, u.display_name,
				       c.id, mv.fleet_number,
				       (SELECT coalesce(array_agg(v.fleet_number ORDER BY cm.sequence), '{}')
				          FROM app.combination_member cm
				          JOIN app.vehicle v ON v.id = cm.vehicle_id
				         WHERE cm.combination_id = c.id),
				       (SELECT coalesce(array_agg(coalesce(v.fleet_number, o.id) ORDER BY coalesce(v.fleet_number, o.id))
				                        FILTER (WHERE o.id IS NOT NULL), '{}')
				          FROM jsonb_array_elements_text(w.entered_value::jsonb) o(id)
				          LEFT JOIN app.vehicle v ON v.id = o.id::uuid),
				       (SELECT coalesce(array_agg(v.fleet_number ORDER BY cm.sequence), '{}')
				          FROM app.combination_member cm
				          JOIN app.vehicle v ON v.id = cm.vehicle_id
				         WHERE cm.combination_id = c.id
				           AND NOT EXISTS (
				                 SELECT 1 FROM jsonb_array_elements_text(w.entered_value::jsonb) e
				                  WHERE e = cm.vehicle_id::text)),
				       c.effective_to IS NOT NULL
				  FROM app.inspection_warning w
				  JOIN app.inspection i  ON i.id = w.inspection_id
				  JOIN app.combination c ON c.id = i.combination_id
				  JOIN app.vehicle mv    ON mv.id = c.motive_vehicle_id
				  JOIN app.app_user u    ON u.id = i.user_id
				 WHERE `+pendingObservationWhere+`
				   AND EXISTS (SELECT 1 FROM `+unitSource(a)+` v WHERE v.id = c.motive_vehicle_id)
				 ORDER BY i.started_at DESC`)
			if err != nil {
				return fmt.Errorf("listing composition reports: %w", err)
			}
			defer rows.Close()
			for rows.Next() {
				var o observationJSON
				var started, submitted time.Time
				if err := rows.Scan(&o.ID, &o.InspectionID, &started, &submitted,
					&o.Driver.ID, &o.Driver.DisplayName,
					&o.Rig.ID, &o.Rig.MotiveFleetNumber, &o.Rig.Members,
					&o.Observed, &o.Removed, &o.Stale); err != nil {
					return fmt.Errorf("scanning composition report: %w", err)
				}
				o.StartedAt = started.UTC().Format(time.RFC3339)
				o.SubmittedAt = submitted.UTC().Format(time.RFC3339)
				out = append(out, o)
			}
			return rows.Err()
		})
		if !ok {
			return
		}
		writeJSON(ctx, w, out)
	}
}

func reachableObservation(ctx context.Context, tx pgx.Tx, a auth.Actor, warningID uuid.UUID) error {
	if a.Scope() == auth.ScopeTenant {
		return nil
	}
	const notFound = "no such report in this fleet"
	locked, err := lockOfferedRigUnits(ctx, tx, a, warningID)
	if err != nil {
		return err
	}
	if locked == 0 {
		return refusalError{refusal{status: http.StatusNotFound, code: codeNotFound, message: notFound}}
	}
	var in bool
	err = tx.QueryRow(ctx,
		`SELECT EXISTS (SELECT 1 FROM `+unitSource(a)+` s WHERE s.id = c.motive_vehicle_id)
		   FROM app.inspection_warning w
		   JOIN app.inspection i  ON i.id = w.inspection_id
		   JOIN app.combination c ON c.id = i.combination_id
		  WHERE w.id = $1`, warningID).Scan(&in)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && !in) {
		return refusalError{refusal{status: http.StatusNotFound, code: codeNotFound, message: notFound}}
	}
	if err != nil {
		return fmt.Errorf("resolving composition report %s: %w", warningID, err)
	}
	return nil
}

// FOR UPDATE, because applying the report takes that lock on these rows later.
// Two requests that both upgraded a shared lock would deadlock.
func lockOfferedRigUnits(ctx context.Context, tx pgx.Tx, a auth.Actor, warningID uuid.UUID) (int64, error) {
	tag, err := tx.Exec(ctx,
		`SELECT v.id
		   FROM app.vehicle v
		  WHERE v.id IN (SELECT u.id
		                   FROM app.inspection_warning w
		                   JOIN app.inspection i ON i.id = w.inspection_id
		                   JOIN app.combination c ON c.id = i.combination_id
		                  CROSS JOIN LATERAL (SELECT c.motive_vehicle_id
		                                       UNION
		                                      SELECT cm.vehicle_id FROM app.combination_member cm
		                                       WHERE cm.combination_id = c.id) u (id)
		                  WHERE w.id = $1
		                    AND EXISTS (SELECT 1 FROM `+unitSource(a)+` s WHERE s.id = c.motive_vehicle_id))
		  ORDER BY v.id
		  FOR UPDATE OF v`, warningID)
	if err != nil {
		return 0, fmt.Errorf("locking the units of composition report %s: %w", warningID, err)
	}
	return tag.RowsAffected(), nil
}

type applyObservationResponse struct {
	// Null when the driver saw the motive alone: the rig ends and no new one
	// opens.
	ResultingRigID *string `json:"resultingRigId"`
}

func applyObservation(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		warningID, ok := pathID(w, r, "observationID")
		if !ok {
			return
		}
		var body observationNoteRequest
		if !decodeJSON(w, r, &body) {
			return
		}
		note, err := text("note", body.Note)
		if refuseInvalid(w, r, err) {
			return
		}

		var out applyObservationResponse
		ok = withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.ManageAssignments); err != nil {
				return err
			}
			if a.Scope() == auth.ScopeTenant {
				if _, err := lockOfferedRigUnits(ctx, tx, a, warningID); err != nil {
					return err
				}
			}
			if err := reachableObservation(ctx, tx, a, warningID); err != nil {
				return err
			}
			var rigID *uuid.UUID
			if err := tx.QueryRow(ctx,
				`SELECT app.apply_composition_observation($1, $2)`,
				warningID, note).Scan(&rigID); err != nil {
				return fmt.Errorf("applying composition report %s: %w", warningID, err)
			}
			if rigID != nil {
				id := rigID.String()
				out.ResultingRigID = &id
			}
			return nil
		})
		if !ok {
			return
		}
		writeJSON(ctx, w, out)
	}
}

func dismissObservation(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		warningID, ok := pathID(w, r, "observationID")
		if !ok {
			return
		}
		var body observationNoteRequest
		if !decodeJSON(w, r, &body) {
			return
		}
		note, err := text("note", body.Note)
		if refuseInvalid(w, r, err) {
			return
		}

		ok = withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.ManageAssignments); err != nil {
				return err
			}
			if err := reachableObservation(ctx, tx, a, warningID); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx,
				`SELECT app.dismiss_composition_observation($1, $2)`,
				warningID, note); err != nil {
				return fmt.Errorf("dismissing composition report %s: %w", warningID, err)
			}
			return nil
		})
		if !ok {
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}
