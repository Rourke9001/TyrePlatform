package httpapi

import (
	"context"
	"fmt"
	"net/http"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/store"
)

type voidInspectionRequest struct {
	Reason string `json:"reason"`
}

func voidInspection(s *store.Store, pass exceptionPass) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		inspectionID, ok := pathID(w, r, "inspectionID")
		if !ok {
			return
		}
		var body voidInspectionRequest
		if !decodeJSON(w, r, &body) {
			return
		}
		reason, err := requiredText("reason", body.Reason)
		if refuseInvalid(w, r, err) {
			return
		}
		var tenant uuid.UUID
		ok = withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.VoidInspection); err != nil {
				return err
			}
			tenant = a.TenantID
			if err := lockInspectionInScope(ctx, tx, a, inspectionID); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `SELECT app.void_inspection($1, $2)`, inspectionID, reason); err != nil {
				return fmt.Errorf("voiding inspection %s: %w", inspectionID, err)
			}
			return nil
		})
		if !ok {
			return
		}
		pass.runLoggingFailure(ctx, tenant)
		w.WriteHeader(http.StatusNoContent)
	}
}

// FOR SHARE keeps these units in the actor's depots until the void commits, in
// id order against deadlocks. Postgres does not check the depot again after a
// wait, so each locked unit is asked for again.
func lockInspectionInScope(ctx context.Context, tx pgx.Tx, a auth.Actor, inspectionID uuid.UUID) error {
	if a.Scope() == auth.ScopeTenant {
		return nil
	}
	rows, err := tx.Query(ctx, `
		SELECT v.id FROM app.vehicle v
		 WHERE v.id IN (SELECT ui.vehicle_id FROM app.v_unit_inspection ui WHERE ui.inspection_id = $1)
		   AND EXISTS (SELECT 1 FROM `+unitSource(a)+` s WHERE s.id = v.id)
		 ORDER BY v.id
		 FOR SHARE OF v`, inspectionID)
	if err != nil {
		return fmt.Errorf("resolving the units of inspection %s: %w", inspectionID, err)
	}
	locked, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
	if err != nil {
		return fmt.Errorf("resolving the units of inspection %s: %w", inspectionID, err)
	}
	for _, unit := range locked {
		if in, err := unitInScope(ctx, tx, a, unit); err != nil || in {
			return err
		}
	}
	return refusalError{refusal{status: http.StatusNotFound, code: codeNotFound, message: "no such inspection in this fleet"}}
}
