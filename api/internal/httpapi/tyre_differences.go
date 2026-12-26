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
	WarningID           string                 `json:"id"`
	InspectionID        string                 `json:"inspectionId"`
	StartedAt           string                 `json:"startedAt"`
	SubmittedAt         string                 `json:"submittedAt"`
	Driver              observationDriverJSON  `json:"driver"`
	Unit                tyreDifferenceUnitJSON `json:"unit"`
	Position            tyreDifferenceRefJSON  `json:"position"`
	Tyre                tyreDifferenceRefJSON  `json:"tyre"`
	ReportsSinceSettled int64                  `json:"reports"`
}

func listTyreDifferences(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		out := []tyreDifferenceJSON{}
		ok := withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.ViewFleet); err != nil {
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
				if err := rows.Scan(&o.WarningID, &o.InspectionID, &started, &submitted,
					&o.Driver.ID, &o.Driver.DisplayName, &o.Unit.ID, &o.Unit.FleetNumber,
					&o.Position.ID, &o.Position.Code, &o.Tyre.ID, &o.Tyre.Code, &o.ReportsSinceSettled); err != nil {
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
		note, err := text("note", body.Note)
		if refuseInvalid(w, r, err) {
			return
		}

		ok = withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.ManageAssets); err != nil {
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
