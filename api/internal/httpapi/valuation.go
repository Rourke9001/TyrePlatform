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

// EstimatedOrAuditCount already includes AuditCount.
type atRiskClassJSON struct {
	TyreCount             int64   `json:"tyreCount"`
	ActualCount           int64   `json:"actualCount"`
	EstimatedOrAuditCount int64   `json:"estimatedOrAuditCount"`
	AuditCount            int64   `json:"auditCount"`
	UnvaluedCount         int64   `json:"unvaluedCount"`
	CasingValueAtRisk     *string `json:"casingValueAtRisk"`
}

type valueAtRiskJSON struct {
	JudgedAt string          `json:"judgedAt"`
	Running  atRiskClassJSON `json:"running"`
	Spare    atRiskClassJSON `json:"spare"`
}

func loadValueAtRisk(ctx context.Context, tx pgx.Tx, a auth.Actor, depot *uuid.UUID, moneyVisible bool) (valueAtRiskJSON, error) {
	out := valueAtRiskJSON{JudgedAt: "TODAY"}
	rows, err := tx.Query(ctx, `
		SELECT v.position_class,
		       COALESCE(sum(v.tyre_count), 0)::bigint,
		       COALESCE(sum(v.actual_count), 0)::bigint,
		       COALESCE(sum(v.estimated_or_audit_count), 0)::bigint,
		       COALESCE(sum(v.audit_count), 0)::bigint,
		       COALESCE(sum(v.unvalued_count), 0)::bigint,
		       sum(v.casing_value_at_risk)::text
		  FROM app.v_casing_value_at_risk v
		 WHERE true`+aggregateScope(a)+`
		 GROUP BY v.position_class`, depot)
	if err != nil {
		return out, fmt.Errorf("loading value at risk: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var class string
		var c atRiskClassJSON
		if err := rows.Scan(&class, &c.TyreCount, &c.ActualCount, &c.EstimatedOrAuditCount,
			&c.AuditCount, &c.UnvaluedCount, &c.CasingValueAtRisk); err != nil {
			return out, fmt.Errorf("scanning value at risk: %w", err)
		}
		if !moneyVisible {
			c.CasingValueAtRisk = nil
		}
		switch class {
		case "RUNNING":
			out.Running = c
		case "SPARE":
			out.Spare = c
		}
	}
	return out, rows.Err()
}

type tyreAtRiskJSON struct {
	TyreID             uuid.UUID  `json:"tyreId"`
	DisplayCode        string     `json:"displayCode"`
	VehicleID          uuid.UUID  `json:"vehicleId"`
	FleetNumber        string     `json:"fleetNumber"`
	DepotID            *uuid.UUID `json:"depotId"`
	PositionCode       string     `json:"positionCode"`
	IsSpare            bool       `json:"isSpare"`
	CurrentTreadMm     float64    `json:"currentTreadMm"`
	RemovalThresholdMm float64    `json:"removalThresholdMm"`
	TreadSource        string     `json:"treadSource"`
	ReadAt             *time.Time `json:"readAt"`
	TreadAgeDays       *int       `json:"treadAgeDays"`
	CasingValue        *string    `json:"casingValue"`
	CasingBasis        string     `json:"casingBasis"`
}

func loadTyresAtRisk(ctx context.Context, tx pgx.Tx, a auth.Actor, depot *uuid.UUID) ([]tyreAtRiskJSON, error) {
	rows, err := tx.Query(ctx, `
		SELECT r.tyre_id, r.display_code, r.vehicle_id, r.fleet_number, r.depot_id, r.position_code, r.is_spare,
		       r.current_tread_mm::float8, r.removal_threshold_mm::float8, r.tread_source, r.read_at,
		       app.tenant_days_since(r.read_at), r.casing_value::text, r.casing_basis
		  FROM app.v_tyre_at_risk r
		 WHERE true`+unitScope(a, "r.vehicle_id")+`
		 ORDER BY r.removal_threshold_mm - r.current_tread_mm DESC, `+byFleetNumber("r.fleet_number")+`, `+byPosition("r"), depot)
	if err != nil {
		return nil, fmt.Errorf("listing tyres at risk: %w", err)
	}
	defer rows.Close()
	out := []tyreAtRiskJSON{}
	for rows.Next() {
		var t tyreAtRiskJSON
		if err := rows.Scan(&t.TyreID, &t.DisplayCode, &t.VehicleID, &t.FleetNumber, &t.DepotID, &t.PositionCode, &t.IsSpare,
			&t.CurrentTreadMm, &t.RemovalThresholdMm, &t.TreadSource, &t.ReadAt, &t.TreadAgeDays,
			&t.CasingValue, &t.CasingBasis); err != nil {
			return nil, fmt.Errorf("scanning tyre at risk: %w", err)
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

func valueAtRisk(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		depot, err := uuidParam(r.URL.Query(), "depot")
		if refuseInvalid(w, r, err) {
			return
		}
		var body struct {
			Scope    scopeJSON        `json:"scope"`
			JudgedAt string           `json:"judgedAt"`
			Running  atRiskClassJSON  `json:"running"`
			Spare    atRiskClassJSON  `json:"spare"`
			Tyres    []tyreAtRiskJSON `json:"tyres"`
		}
		ok := withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.ViewValuation); err != nil {
				return err
			}
			body.Scope = scopeFor(a, depot)
			v, err := loadValueAtRisk(ctx, tx, a, depot, true)
			if err != nil {
				return err
			}
			body.JudgedAt, body.Running, body.Spare = v.JudgedAt, v.Running, v.Spare
			body.Tyres, err = loadTyresAtRisk(ctx, tx, a, depot)
			return err
		})
		if !ok {
			return
		}
		writeJSON(ctx, w, body)
	}
}

type estateRowJSON struct {
	Level                string  `json:"level"`
	KeyName              *string `json:"keyName"`
	LocationClass        string  `json:"locationClass"`
	TyreCount            int64   `json:"tyreCount"`
	ActualCount          int64   `json:"actualCount"`
	EstimatedCount       int64   `json:"estimatedCount"`
	UnvaluedCount        int64   `json:"unvaluedCount"`
	CasingUnvaluedCount  int64   `json:"casingUnvaluedCount"`
	CasingActualCount    int64   `json:"casingActualCount"`
	CasingEstimatedCount int64   `json:"casingEstimatedCount"`
	CasingAuditCount     int64   `json:"casingAuditCount"`
	TreadValue           *string `json:"treadValue"`
	CasingValue          *string `json:"casingValue"`
	TotalValue           *string `json:"totalValue"`
}

var estateLevels = []string{"TENANT", "VEHICLE", "DEPOT", "SIZE", "BRAND", "PATTERN"}

func loadEstate(ctx context.Context, tx pgx.Tx, a auth.Actor, depot *uuid.UUID, level string, asAt *string, moneyVisible bool) ([]estateRowJSON, error) {
	rows, err := tx.Query(ctx, `
		SELECT level, key_name, location_class, tyre_count, actual_count, estimated_count,
		       unvalued_count, casing_unvalued_count, casing_actual_count, casing_estimated_count,
		       casing_audit_count, tread_value::text, casing_value::text, total_value::text
		  FROM app.estate_valuation(COALESCE($1::date, (now() AT TIME ZONE 'UTC')::date), $2, $3, $4)
		 ORDER BY key_name IS NOT NULL, `+byFleetNumber("key_name")+`, location_class`,
		asAt, level, depot, a.Scope() != auth.ScopeTenant)
	if err != nil {
		return nil, fmt.Errorf("aggregating the estate: %w", err)
	}
	defer rows.Close()
	out := []estateRowJSON{}
	for rows.Next() {
		var e estateRowJSON
		if err := rows.Scan(&e.Level, &e.KeyName, &e.LocationClass, &e.TyreCount, &e.ActualCount, &e.EstimatedCount,
			&e.UnvaluedCount, &e.CasingUnvaluedCount, &e.CasingActualCount, &e.CasingEstimatedCount, &e.CasingAuditCount,
			&e.TreadValue, &e.CasingValue, &e.TotalValue); err != nil {
			return nil, fmt.Errorf("scanning estate row: %w", err)
		}
		if !moneyVisible {
			e.TreadValue, e.CasingValue, e.TotalValue = nil, nil, nil
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

func estateTotal(rows []estateRowJSON) (estateRowJSON, error) {
	for _, row := range rows {
		if row.LocationClass == "ALL" {
			return row, nil
		}
	}
	return estateRowJSON{}, errors.New("the estate query returned no total row")
}

func estateValuation(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		q := r.URL.Query()
		level, err := oneOfParam(q, "level", estateLevels...)
		if refuseInvalid(w, r, err) {
			return
		}
		if level == nil {
			level = &estateLevels[0]
		}
		asAt, err := dateParam(q, "asAt")
		if refuseInvalid(w, r, err) {
			return
		}
		depot, err := uuidParam(q, "depot")
		if refuseInvalid(w, r, err) {
			return
		}
		var body struct {
			Scope    scopeJSON       `json:"scope"`
			AsAt     string          `json:"asAt"`
			JudgedAt string          `json:"judgedAt"`
			Rows     []estateRowJSON `json:"rows"`
		}
		ok := withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.ViewValuation); err != nil {
				return err
			}
			body.Scope = scopeFor(a, depot)
			if err := tx.QueryRow(ctx,
				`SELECT COALESCE($1::date, (now() AT TIME ZONE 'UTC')::date)::text`, asAt).Scan(&body.AsAt); err != nil {
				return fmt.Errorf("resolving the as-at date: %w", err)
			}
			body.JudgedAt = "TODAY"
			if asAt != nil {
				body.JudgedAt = "AS_AT"
			}
			body.Rows, err = loadEstate(ctx, tx, a, depot, *level, asAt, true)
			return err
		})
		if !ok {
			return
		}
		writeJSON(ctx, w, body)
	}
}
