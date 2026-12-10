// The driver's tyre reports (TYRE-448, FR-INS-027 and FR-EXC-029 as revised
// by E-59): a controller reads the reports still standing and dismisses one
// with a reason. What is pending, and what may be dismissed, are
// app.v_tyre_difference's and app.dismiss_tyre_difference's alone (000076);
// this file gates the capability, narrows by depot and projects the row
// (ADR-0013 decision 5).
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

type tyreDifferenceUnitJSON struct {
	ID          string `json:"id"`
	FleetNumber string `json:"fleetNumber"`
}

type tyreDifferenceRefJSON struct {
	ID   string `json:"id"`
	Code string `json:"code"`
}

type tyreDifferenceJSON struct {
	// The listed report's warning id, the one a dismissal names.
	ID           string                 `json:"id"`
	InspectionID string                 `json:"inspectionId"`
	StartedAt    string                 `json:"startedAt"`
	SubmittedAt  string                 `json:"submittedAt"`
	Driver       observationDriverJSON  `json:"driver"`
	Unit         tyreDifferenceUnitJSON `json:"unit"`
	Position     tyreDifferenceRefJSON  `json:"position"`
	Tyre         tyreDifferenceRefJSON  `json:"tyre"`
	// The inspections that flagged this tyre here since the matter was last
	// settled (spec, Lead's call 20).
	Reports int64 `json:"reports"`
}

// listTyreDifferences narrows by the reading's unit, the unit the tyre is on
// (spec D2). Newest capture first, as the rig reports are.
func listTyreDifferences(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		// Initialised, not nil. See listAxleConfigurations (admin.go).
		out := []tyreDifferenceJSON{}
		ok := withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := require(a, auth.ViewFleet); err != nil {
				return err
			}
			rows, err := tx.Query(ctx, `
				SELECT d.warning_id, d.inspection_id, d.started_at, d.submitted_at,
				       d.driver_id, d.driver_name, d.vehicle_id, d.fleet_number,
				       d.position_id, d.position_code, d.tyre_id, d.tyre_code, d.report_count
				  FROM app.v_tyre_difference d
				 WHERE EXISTS (SELECT 1 FROM `+unitSource(a)+` s WHERE s.id = d.vehicle_id)
				 ORDER BY d.started_at DESC, d.warning_id`)
			if err != nil {
				return fmt.Errorf("listing tyre reports: %w", err)
			}
			defer rows.Close()
			for rows.Next() {
				var o tyreDifferenceJSON
				var started, submitted time.Time
				if err := rows.Scan(&o.ID, &o.InspectionID, &started, &submitted,
					&o.Driver.ID, &o.Driver.DisplayName, &o.Unit.ID, &o.Unit.FleetNumber,
					&o.Position.ID, &o.Position.Code, &o.Tyre.ID, &o.Tyre.Code, &o.Reports); err != nil {
					return fmt.Errorf("scanning tyre report: %w", err)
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

// dismissTyreDifference is gated on ManageAssets, since the other way a
// report leaves the list is a fitment change, which that capability gates
// (spec, Lead's call 6). 204, as the rig report's dismissal answers.
func dismissTyreDifference(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		warningID, ok := pathID(w, r, "reportID")
		if !ok {
			return
		}
		var body observationNoteRequest
		if !decodeJSON(w, r, &body) {
			return
		}
		// The note is required, and that rule is the function's: a blank one
		// answers TY022 "a dismissal carries a reason". text() only bounds
		// and trims it.
		note, err := text("note", body.Note)
		if refuseInvalid(w, r, err) {
			return
		}

		ok = withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := require(a, auth.ManageAssets); err != nil {
				return err
			}
			if err := reachableTyreDifference(ctx, tx, a, warningID); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx,
				`SELECT app.dismiss_tyre_difference($1, $2)`, warningID, note); err != nil {
				return fmt.Errorf("dismissing tyre report %s: %w", warningID, err)
			}
			return nil
		})
		if !ok {
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}

// reachableTyreDifference is FR-AUT-008's narrowing for a depot actor: the
// report's unit is the reading's, and an unknown report is the same 404 as
// one out of depot (ADR-0011).
func reachableTyreDifference(ctx context.Context, tx pgx.Tx, a auth.Actor, warningID uuid.UUID) error {
	if a.Scope() == auth.ScopeTenant {
		return nil
	}
	const notFound = "no such report in this fleet"
	var unit uuid.UUID
	err := tx.QueryRow(ctx,
		`SELECT r.vehicle_id FROM app.inspection_warning w JOIN app.reading r ON r.id = w.reading_id
		  WHERE w.id = $1`, warningID).Scan(&unit)
	if errors.Is(err, pgx.ErrNoRows) {
		return refusalError{refusal{status: http.StatusNotFound, code: codeNotFound, message: notFound}}
	}
	if err != nil {
		return fmt.Errorf("resolving tyre report %s: %w", warningID, err)
	}
	return lockUnitInScope(ctx, tx, a, unit, notFound)
}
