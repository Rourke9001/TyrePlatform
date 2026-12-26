package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/store"
)

type combinationMemberJSON struct {
	VehicleID   string  `json:"vehicleId"`
	FleetNumber string  `json:"fleetNumber"`
	Sequence    int     `json:"sequence"`
	Descriptor  *string `json:"descriptor"`
	UnitKind    *string `json:"unitKind"`
}

type combinationJSON struct {
	ID                string                  `json:"id"`
	MotiveVehicleID   string                  `json:"motiveVehicleId"`
	MotiveFleetNumber string                  `json:"motiveFleetNumber"`
	EffectiveFrom     string                  `json:"effectiveFrom"`
	EffectiveTo       *string                 `json:"effectiveTo"`
	Members           []combinationMemberJSON `json:"members"`
}

type towedRequest struct {
	VehicleID  string  `json:"vehicleId"`
	Descriptor *string `json:"descriptor"`
}

type createCombinationRequest struct {
	MotiveVehicleID string         `json:"motiveVehicleId"`
	Towed           []towedRequest `json:"towed"`
	EffectiveOn     *string        `json:"effectiveOn"`
}

type endCombinationRequest struct {
	EndedOn *string `json:"endedOn"`
}

func loadCombinations(ctx context.Context, tx pgx.Tx, a auth.Actor, id *uuid.UUID, openOnly bool) ([]combinationJSON, error) {
	rigs := []combinationJSON{}
	ids := []uuid.UUID{}
	at := map[uuid.UUID]int{}

	scope := ``
	if a.Scope() != auth.ScopeTenant {
		scope = `AND EXISTS (SELECT 1 FROM app.combination_member cm
		                       WHERE cm.combination_id = c.id
		                         AND EXISTS (SELECT 1 FROM ` + unitSource(a) + ` s WHERE s.id = cm.vehicle_id))`
	}
	rows, err := tx.Query(ctx, `
		SELECT c.id, c.motive_vehicle_id, mv.fleet_number, c.effective_from, c.effective_to
		  FROM app.combination c
		  JOIN app.vehicle mv ON mv.id = c.motive_vehicle_id
		 WHERE ($1::uuid IS NULL OR c.id = $1)
		   AND (NOT $2::boolean OR c.effective_to IS NULL)
		   `+scope+`
		 ORDER BY c.effective_to IS NULL DESC, c.effective_from DESC`, id, openOnly)
	if err != nil {
		return nil, fmt.Errorf("listing rigs: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var rig combinationJSON
		var rigID uuid.UUID
		var from time.Time
		var to *time.Time
		if err := rows.Scan(&rigID, &rig.MotiveVehicleID, &rig.MotiveFleetNumber, &from, &to); err != nil {
			return nil, fmt.Errorf("scanning rig: %w", err)
		}
		rig.ID = rigID.String()
		rig.EffectiveFrom = from.UTC().Format(time.RFC3339)
		if to != nil {
			ended := to.UTC().Format(time.RFC3339)
			rig.EffectiveTo = &ended
		}
		rig.Members = []combinationMemberJSON{}
		at[rigID] = len(rigs)
		ids = append(ids, rigID)
		rigs = append(rigs, rig)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("reading rigs: %w", err)
	}
	if len(ids) == 0 {
		return rigs, nil
	}

	mrows, err := tx.Query(ctx, `
		SELECT cm.combination_id, cm.vehicle_id, v.fleet_number, cm.sequence,
		       cm.descriptor, v.unit_kind::text
		  FROM app.combination_member cm
		  JOIN app.vehicle v ON v.id = cm.vehicle_id
		 WHERE cm.combination_id = ANY($1)
		 ORDER BY cm.combination_id, cm.sequence`, ids)
	if err != nil {
		return nil, fmt.Errorf("listing rig members: %w", err)
	}
	defer mrows.Close()
	for mrows.Next() {
		var rigID uuid.UUID
		var m combinationMemberJSON
		if err := mrows.Scan(&rigID, &m.VehicleID, &m.FleetNumber, &m.Sequence,
			&m.Descriptor, &m.UnitKind); err != nil {
			return nil, fmt.Errorf("scanning rig member: %w", err)
		}
		i, found := at[rigID]
		if !found {
			continue
		}
		rigs[i].Members = append(rigs[i].Members, m)
	}
	if err := mrows.Err(); err != nil {
		return nil, fmt.Errorf("reading rig members: %w", err)
	}
	return rigs, nil
}

func combinationByID(ctx context.Context, tx pgx.Tx, a auth.Actor, id uuid.UUID) (combinationJSON, error) {
	rigs, err := loadCombinations(ctx, tx, a, &id, false)
	if err != nil {
		return combinationJSON{}, err
	}
	if len(rigs) == 0 {
		return combinationJSON{}, pgx.ErrNoRows
	}
	return rigs[0], nil
}

func listCombinations(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		openOnly := r.URL.Query().Get("open") == "true"
		rigs := []combinationJSON{}
		ok := withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.ViewFleet); err != nil {
				return err
			}
			loaded, err := loadCombinations(ctx, tx, a, nil, openOnly)
			if err != nil {
				return err
			}
			rigs = loaded
			return nil
		})
		if !ok {
			return
		}
		writeJSON(ctx, w, rigs)
	}
}

func (b createCombinationRequest) payload() ([]map[string]any, error) {
	if b.Towed == nil {
		return nil, invalid("towed", "is required")
	}
	towed := make([]map[string]any, 0, len(b.Towed))
	for i, t := range b.Towed {
		vehicleID, err := uuidField(fmt.Sprintf("towed[%d].vehicleId", i), t.VehicleID)
		if err != nil {
			return nil, err
		}
		descriptor, err := text(fmt.Sprintf("towed[%d].descriptor", i), t.Descriptor)
		if err != nil {
			return nil, err
		}
		towed = append(towed, map[string]any{
			"vehicle_id": vehicleID.String(),
			"descriptor": descriptor,
		})
	}
	return towed, nil
}

func createCombination(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		var body createCombinationRequest
		if !decodeJSON(w, r, &body) {
			return
		}
		motive, err := uuidField("motiveVehicleId", body.MotiveVehicleID)
		if refuseInvalid(w, r, err) {
			return
		}
		towed, err := body.payload()
		if refuseInvalid(w, r, err) {
			return
		}
		effectiveOn, err := dateField("effectiveOn", body.EffectiveOn)
		if refuseInvalid(w, r, err) {
			return
		}
		raw, err := json.Marshal(towed)
		if err != nil {
			slog.ErrorContext(ctx, "marshalling rig payload", "err", err)
			writeError(ctx, w, http.StatusInternalServerError, codeInternal, msgInternal)
			return
		}

		var rig combinationJSON
		ok := withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.ManageAssignments); err != nil {
				return err
			}
			const notFound = "no such unit in this fleet"
			if a.Scope() != auth.ScopeTenant {
				if err := checkUnitInScope(ctx, tx, a, motive, notFound); err != nil {
					return err
				}
			}
			var rigID uuid.UUID
			if err := tx.QueryRow(ctx,
				`SELECT app.create_combination($1, $2::jsonb, $3::date)`,
				motive, raw, effectiveOn).Scan(&rigID); err != nil {
				return fmt.Errorf("creating rig headed by unit %s: %w", motive, err)
			}
			if a.Scope() != auth.ScopeTenant {
				if err := checkUnitInScope(ctx, tx, a, motive, notFound); err != nil {
					return err
				}
			}
			created, err := combinationByID(ctx, tx, a, rigID)
			if err != nil {
				return fmt.Errorf("reading back rig %s: %w", rigID, err)
			}
			rig = created
			return nil
		})
		if !ok {
			return
		}
		writeStatus(ctx, w, http.StatusCreated, rig)
	}
}

func endCombination(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		rigID, ok := pathID(w, r, "combinationID")
		if !ok {
			return
		}
		var body endCombinationRequest
		if !decodeJSON(w, r, &body) {
			return
		}
		endedOn, err := dateField("endedOn", body.EndedOn)
		if refuseInvalid(w, r, err) {
			return
		}

		var rig combinationJSON
		ok = withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.ManageAssignments); err != nil {
				return err
			}
			if err := scopeRigEnd(ctx, tx, a, rigID); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx,
				`SELECT app.end_combination($1, $2::date)`, rigID, endedOn); err != nil {
				return fmt.Errorf("ending rig %s: %w", rigID, err)
			}
			ended, err := combinationByID(ctx, tx, a, rigID)
			if err != nil {
				return fmt.Errorf("reading back rig %s: %w", rigID, err)
			}
			rig = ended
			return nil
		})
		if !ok {
			return
		}
		writeJSON(ctx, w, rig)
	}
}

func scopeRigEnd(ctx context.Context, tx pgx.Tx, a auth.Actor, rigID uuid.UUID) error {
	if a.Scope() == auth.ScopeTenant {
		return nil
	}
	const notFound = "no such rig in this fleet"
	var motive uuid.UUID
	var anyMember bool
	err := tx.QueryRow(ctx, `
		SELECT c.motive_vehicle_id,
		       EXISTS (SELECT 1 FROM app.combination_member cm
		                WHERE cm.combination_id = c.id
		                  AND EXISTS (SELECT 1 FROM `+unitSource(a)+` s WHERE s.id = cm.vehicle_id))
		  FROM app.combination c
		 WHERE c.id = $1`, rigID).Scan(&motive, &anyMember)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && !anyMember) {
		return refusalError{refusal{status: http.StatusNotFound, code: codeNotFound, message: notFound}}
	}
	if err != nil {
		return fmt.Errorf("resolving rig %s: %w", rigID, err)
	}
	in, err := unitInScope(ctx, tx, a, motive)
	if err != nil {
		return err
	}
	if !in {
		return errForbidden
	}
	return lockUnitInScope(ctx, tx, a, motive, notFound)
}
