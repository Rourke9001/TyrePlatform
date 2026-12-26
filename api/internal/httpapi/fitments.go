package httpapi

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/store"
)

type fitTyreRequest struct {
	TyreID           string  `json:"tyreId"`
	PositionID       string  `json:"positionId"`
	TreadMm          string  `json:"treadMm"`
	MountOrientation string  `json:"mountOrientation"`
	Odometer         *int64  `json:"odometer"`
	OccurredAt       *string `json:"occurredAt"`
	OccurredOn       *string `json:"occurredOn"`
	Reason           *string `json:"reason"`
}

type fitTyreArgs struct {
	tyreID           uuid.UUID
	positionID       uuid.UUID
	treadMm          string
	mountOrientation string
	odometer         *int64
	occurredAt       *time.Time
	occurredOn       *string
	reason           *string
}

func (b fitTyreRequest) validate() (fitTyreArgs, error) {
	var a fitTyreArgs
	var err error
	if a.tyreID, err = uuidField("tyreId", b.TyreID); err != nil {
		return a, err
	}
	if a.positionID, err = uuidField("positionId", b.PositionID); err != nil {
		return a, err
	}
	if a.treadMm, err = requiredText("treadMm", b.TreadMm); err != nil {
		return a, err
	}
	if a.mountOrientation, err = requiredText("mountOrientation", b.MountOrientation); err != nil {
		return a, err
	}
	a.odometer = b.Odometer
	if a.occurredAt, a.occurredOn, err = occurredFields(b.OccurredAt, b.OccurredOn); err != nil {
		return a, err
	}
	if a.reason, err = text("reason", b.Reason); err != nil {
		return a, err
	}
	return a, nil
}

type fitWarningJSON struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

type fitTyreResponse struct {
	FitmentID string           `json:"fitmentId"`
	Warnings  []fitWarningJSON `json:"warnings"`
}

func decodeFitWarnings(raw []byte) ([]fitWarningJSON, error) {
	if len(raw) == 0 {
		return []fitWarningJSON{}, nil
	}
	var out []fitWarningJSON
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, fmt.Errorf("decoding fit warnings: %w", err)
	}
	if out == nil {
		return []fitWarningJSON{}, nil
	}
	return out, nil
}

func fitTyre(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		vehicleID, ok := pathID(w, r, "vehicleID")
		if !ok {
			return
		}
		var body fitTyreRequest
		if !decodeJSON(w, r, &body) {
			return
		}
		args, err := body.validate()
		if refuseInvalid(w, r, err) {
			return
		}

		var fitmentID uuid.UUID
		warnings := []fitWarningJSON{}
		ok = withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.ManageAssets); err != nil {
				return err
			}
			// FOR SHARE keeps the unit in the actor's depots until the fit
			// commits. FOR UPDATE could deadlock with another fit, because
			// app.fit_tyre locks the tyre before the unit.
			if a.Scope() != auth.ScopeTenant {
				var locked uuid.UUID
				err := tx.QueryRow(ctx,
					`SELECT v.id FROM app.vehicle v
					  WHERE v.id = $1
					    AND EXISTS (SELECT 1 FROM `+unitSource(a)+` s WHERE s.id = v.id)
					  FOR SHARE OF v`, vehicleID).Scan(&locked)
				if errors.Is(err, pgx.ErrNoRows) {
					return refusalError{refusal{
						status:  http.StatusNotFound,
						code:    codeNotFound,
						message: "no such unit in this fleet",
					}}
				}
				if err != nil {
					return fmt.Errorf("resolving unit %s: %w", vehicleID, err)
				}
			}
			var raw []byte
			if err := tx.QueryRow(ctx,
				`SELECT fitment_id, warnings
				   FROM app.fit_tyre($1, $2, $3, $4::numeric, $5::app.mount_orientation,
				                     $6, $7::timestamptz, $8, $9::date)`,
				args.tyreID, vehicleID, args.positionID, args.treadMm, args.mountOrientation,
				args.odometer, args.occurredAt, args.reason, args.occurredOn,
			).Scan(&fitmentID, &raw); err != nil {
				return fmt.Errorf("fitting tyre %s to unit %s: %w", args.tyreID, vehicleID, err)
			}
			decoded, decodeErr := decodeFitWarnings(raw)
			if decodeErr != nil {
				return decodeErr
			}
			warnings = decoded
			return nil
		})
		if !ok {
			return
		}
		writeStatus(ctx, w, http.StatusCreated,
			fitTyreResponse{FitmentID: fitmentID.String(), Warnings: warnings})
	}
}

type removeFitmentRequest struct {
	Reason         string  `json:"reason"`
	TreadMm        string  `json:"treadMm"`
	Odometer       *int64  `json:"odometer"`
	OccurredAt     *string `json:"occurredAt"`
	OccurredOn     *string `json:"occurredOn"`
	BackdateReason *string `json:"backdateReason"`
}

func removeFitment(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		fitmentID, ok := pathID(w, r, "fitmentID")
		if !ok {
			return
		}
		var body removeFitmentRequest
		if !decodeJSON(w, r, &body) {
			return
		}
		treadMm, err := requiredText("treadMm", body.TreadMm)
		if refuseInvalid(w, r, err) {
			return
		}
		occurredAt, occurredOn, err := occurredFields(body.OccurredAt, body.OccurredOn)
		if refuseInvalid(w, r, err) {
			return
		}
		if len(body.Reason) > maxTextLen {
			refuseInvalid(w, r, invalid("reason", "is too long"))
			return
		}
		backdateReason, err := text("backdateReason", body.BackdateReason)
		if refuseInvalid(w, r, err) {
			return
		}
		var tenant uuid.UUID
		ok = withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.ManageAssets); err != nil {
				return err
			}
			tenant = a.TenantID
			if _, err := tx.Exec(ctx,
				`SELECT app.remove_tyre($1, $2, $3::numeric, $4, $5::timestamptz, $6, $7::date)`,
				fitmentID, body.Reason, treadMm, body.Odometer,
				occurredAt, backdateReason, occurredOn); err != nil {
				return fmt.Errorf("removing fitment %s: %w", fitmentID, err)
			}
			return nil
		})
		if !ok {
			return
		}
		evaluateAfter(ctx, s, tenant)
		w.WriteHeader(http.StatusNoContent)
	}
}

type rotateMove struct {
	TyreID       string  `json:"tyreId"`
	ToVehicleID  *string `json:"toVehicleId"`
	ToPositionID string  `json:"toPositionId"`
	TreadMm      string  `json:"treadMm"`
}

type rotateRequest struct {
	Moves          []rotateMove     `json:"moves"`
	Odometer       *int64           `json:"odometer"`
	Odometers      map[string]int64 `json:"odometers"`
	OccurredAt     *string          `json:"occurredAt"`
	OccurredOn     *string          `json:"occurredOn"`
	BackdateReason *string          `json:"backdateReason"`
}

func (b rotateRequest) payload() ([]map[string]any, error) {
	moves := make([]map[string]any, 0, len(b.Moves))
	for i, m := range b.Moves {
		tyreID, err := uuidField(fmt.Sprintf("moves[%d].tyreId", i), m.TyreID)
		if err != nil {
			return nil, err
		}
		toPositionID, err := uuidField(fmt.Sprintf("moves[%d].toPositionId", i), m.ToPositionID)
		if err != nil {
			return nil, err
		}
		treadMm, err := requiredText(fmt.Sprintf("moves[%d].treadMm", i), m.TreadMm)
		if err != nil {
			return nil, err
		}
		move := map[string]any{
			"tyre_id":        tyreID.String(),
			"to_position_id": toPositionID.String(),
			"tread_mm":       treadMm,
		}
		if m.ToVehicleID != nil {
			toVehicleID, err := uuidField(fmt.Sprintf("moves[%d].toVehicleId", i), *m.ToVehicleID)
			if err != nil {
				return nil, err
			}
			move["to_vehicle_id"] = toVehicleID.String()
		}
		moves = append(moves, move)
	}
	return moves, nil
}

func (b rotateRequest) odometerPayload(vehicleID string) (map[string]int64, error) {
	if b.Odometer != nil && b.Odometers != nil {
		return nil, invalid("odometer", "and odometers cannot both be given; a reading belongs to one unit")
	}
	if b.Odometer != nil {
		return map[string]int64{vehicleID: *b.Odometer}, nil
	}
	if b.Odometers == nil {
		return nil, nil
	}
	byUnit := make(map[string]int64, len(b.Odometers))
	for key, reading := range b.Odometers {
		name := key
		if len(name) > maxTextLen {
			name = strings.ToValidUTF8(name[:maxTextLen], "")
		}
		field := fmt.Sprintf("odometers.%s", name)
		unitID, err := uuidField(field, key)
		if err != nil {
			return nil, err
		}
		if _, twice := byUnit[unitID.String()]; twice {
			return nil, invalid(field, "reads a unit this body already reads")
		}
		byUnit[unitID.String()] = reading
	}
	return byUnit, nil
}

type rotateMoveResult struct {
	TyreID    string `json:"tyreId"`
	FitmentID string `json:"fitmentId"`
}

type rotateResponse struct {
	Moves []rotateMoveResult `json:"moves"`
}

func rotateTyres(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		vehicleID, ok := pathID(w, r, "vehicleID")
		if !ok {
			return
		}
		var body rotateRequest
		if !decodeJSON(w, r, &body) {
			return
		}
		validated, err := body.payload()
		if refuseInvalid(w, r, err) {
			return
		}
		byUnit, err := body.odometerPayload(vehicleID.String())
		if refuseInvalid(w, r, err) {
			return
		}
		occurredAt, occurredOn, err := occurredFields(body.OccurredAt, body.OccurredOn)
		if refuseInvalid(w, r, err) {
			return
		}
		backdateReason, err := text("backdateReason", body.BackdateReason)
		if refuseInvalid(w, r, err) {
			return
		}
		raw, err := json.Marshal(validated)

		var odometers []byte
		if err == nil && byUnit != nil {
			odometers, err = json.Marshal(byUnit)
		}
		if err != nil {
			slog.ErrorContext(ctx, "marshalling rotation payload", "err", err)
			writeError(ctx, w, http.StatusInternalServerError, codeInternal, msgInternal)
			return
		}

		moves := []rotateMoveResult{}
		var tenant uuid.UUID
		ok = withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.ManageAssets); err != nil {
				return err
			}
			tenant = a.TenantID
			if a.Scope() != auth.ScopeTenant {
				var locked uuid.UUID
				err := tx.QueryRow(ctx,
					`SELECT v.id FROM app.vehicle v
					  WHERE v.id = $1
					    AND EXISTS (SELECT 1 FROM `+unitSource(a)+` s WHERE s.id = v.id)
					  FOR SHARE OF v`, vehicleID).Scan(&locked)
				if errors.Is(err, pgx.ErrNoRows) {
					return refusalError{refusal{
						status:  http.StatusNotFound,
						code:    codeNotFound,
						message: "no such unit in this fleet",
					}}
				}
				if err != nil {
					return fmt.Errorf("resolving unit %s: %w", vehicleID, err)
				}
			}
			rows, err := tx.Query(ctx,
				`SELECT tyre_id, fitment_id
				   FROM app.rotate_tyres($1, $2::jsonb, $3::jsonb, $4::timestamptz, $5, $6::date)`,
				vehicleID, raw, odometers, occurredAt, backdateReason, occurredOn)
			if err != nil {
				return fmt.Errorf("rotating tyres on unit %s: %w", vehicleID, err)
			}
			defer rows.Close()
			for rows.Next() {
				var tyreID, fitmentID uuid.UUID
				if err := rows.Scan(&tyreID, &fitmentID); err != nil {
					return fmt.Errorf("scanning rotated fitment: %w", err)
				}
				moves = append(moves, rotateMoveResult{
					TyreID: tyreID.String(), FitmentID: fitmentID.String()})
			}
			return rows.Err()
		})
		if !ok {
			return
		}
		evaluateAfter(ctx, s, tenant)
		writeStatus(ctx, w, http.StatusCreated, rotateResponse{Moves: moves})
	}
}
