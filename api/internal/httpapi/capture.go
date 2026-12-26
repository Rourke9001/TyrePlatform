package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/store"
)

type capturePosition struct {
	ID         uuid.UUID  `json:"id"`
	VehicleID  uuid.UUID  `json:"vehicleId"`
	Code       string     `json:"code"`
	Sequence   int        `json:"sequence"`
	AxleClass  string     `json:"axleClass"`
	AxleType   string     `json:"axleType"`
	Side       *string    `json:"side"`
	Slot       *string    `json:"slot"`
	AxleNumber *int       `json:"axleNumber"`
	IsSpare    bool       `json:"isSpare"`
	UnitLabel  *string    `json:"unitLabel"`
	TyreID     *uuid.UUID `json:"tyreId"`
	TyreCode   *string    `json:"tyreCode"`

	PreviousMm           *float64   `json:"previousGoverningMm"`
	PreviousAt           *time.Time `json:"previousReadingAt"`
	FitmentSincePrevious bool       `json:"fitmentSincePrevious"`
	PreviousAgeDays      *int       `json:"previousReadingAgeDays"`

	TargetKpa        *int     `json:"targetKpa"`
	WarnUnderPct     *float64 `json:"warnUnderPct"`
	CriticalUnderPct *float64 `json:"criticalUnderPct"`
	WarnOverPct      *float64 `json:"warnOverPct"`
	CriticalOverPct  *float64 `json:"criticalOverPct"`
}

type captureMember struct {
	VehicleID   uuid.UUID `json:"vehicleId"`
	FleetNumber string    `json:"fleetNumber"`
	Sequence    int       `json:"sequence"`
	Descriptor  *string   `json:"descriptor"`
}

type captureCombination struct {
	ID      uuid.UUID       `json:"id"`
	Members []captureMember `json:"members"`
}

type captureContextBody struct {
	VehicleID           uuid.UUID           `json:"vehicleId"`
	FleetNumber         string              `json:"fleetNumber"`
	Registration        *string             `json:"registration"`
	UnitKind            string              `json:"unitKind"`
	LastOdometerKm      *int64              `json:"lastOdometerKm"`
	LastOdometerAt      *time.Time          `json:"lastOdometerAt"`
	LastOdometerAgeDays *int                `json:"lastOdometerAgeDays"`
	OdometerBaseKm      *int64              `json:"odometerBaseKm"`
	OdometerBaseAgeDays *int                `json:"odometerBaseAgeDays"`
	OdometerCeilingKm   *int64              `json:"odometerCeilingKm"`
	OdometerProjectedKm *int64              `json:"odometerProjectedKm"`
	Positions           []capturePosition   `json:"positions"`
	Combination         *captureCombination `json:"combination"`
	Config              map[string]any      `json:"config"`

	CohortWearRateMmPerMonth map[string]float64 `json:"cohortWearRateMmPerMonth"`
}

func captureContext(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		vehicleID, ok := pathID(w, r, "vehicleID")
		if !ok {
			return
		}
		var raw *string
		if v := r.URL.Query().Get("startedAt"); v != "" {
			raw = &v
		}
		startedAt, err := instantField("startedAt", raw)
		if refuseInvalid(w, r, err) {
			return
		}
		var body captureContextBody
		ok = withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.CaptureInspection); err != nil {
				return err
			}
			return loadCaptureContext(r.Context(), tx, a, vehicleID, startedAt, &body)
		})
		if !ok {
			return
		}
		writeJSON(r.Context(), w, body)
	}
}

const captureAsAt = `CROSS JOIN LATERAL (
		       SELECT x.at, app.tenant_today(tn.timezone, x.at) AS day
		         FROM (SELECT least(COALESCE($2::timestamptz, now()), now()) AS at) x) d`

func loadCaptureContext(ctx context.Context, tx pgx.Tx, a auth.Actor, vehicleID uuid.UUID, startedAt *time.Time, out *captureContextBody) error {
	if err := loadCaptureVehicle(ctx, tx, a, vehicleID, startedAt, out); err != nil {
		return err
	}
	var err error
	if out.Positions, err = loadCapturePositions(ctx, tx, vehicleID, startedAt); err != nil {
		return err
	}
	if out.CohortWearRateMmPerMonth, err = loadCohortWearRates(ctx, tx); err != nil {
		return err
	}
	if out.Combination, err = loadCaptureRig(ctx, tx, vehicleID, startedAt); err != nil {
		return err
	}
	out.Config, err = loadCaptureConfig(ctx, tx, a.TenantID)
	return err
}

func loadCaptureVehicle(ctx context.Context, tx pgx.Tx, a auth.Actor, vehicleID uuid.UUID, startedAt *time.Time, out *captureContextBody) error {
	from, where, args := `app.vehicle v`, "", []any{vehicleID, startedAt}
	if a.Scope() != auth.ScopeTenant {
		from = `app.v_capture_vehicle cv JOIN app.vehicle v ON v.id = cv.vehicle_id`
		if startedAt != nil {
			from = `app.vehicle v`
			where = ` AND app.user_could_capture(app.current_actor_id(), v.id,
			              lower(app.capture_window_between($2::timestamptz, now())),
			              upper(app.capture_window_between($2::timestamptz, now())))`
		}
	}
	err := tx.QueryRow(ctx, `
		SELECT v.id, v.fleet_number, v.registration, v.unit_kind::text,
		       co.last_km, co.last_day, co.last_age_days,
		       co.base_km, co.base_age_days, co.max_km, co.projected_km
		  FROM `+from+`
		  JOIN app.tenant tn ON tn.id = v.tenant_id
		  `+captureAsAt+`
		  LEFT JOIN LATERAL app.capture_odometer(v.id, d.day, $2::timestamptz IS NULL) co ON true
		 WHERE v.id = $1`+where, args...).
		Scan(&out.VehicleID, &out.FleetNumber, &out.Registration, &out.UnitKind,
			&out.LastOdometerKm, &out.LastOdometerAt, &out.LastOdometerAgeDays,
			&out.OdometerBaseKm, &out.OdometerBaseAgeDays, &out.OdometerCeilingKm,
			&out.OdometerProjectedKm)
	if errors.Is(err, pgx.ErrNoRows) {
		return errForbidden
	}
	if err != nil {
		return fmt.Errorf("loading capture vehicle: %w", err)
	}
	return nil
}

func loadCapturePositions(ctx context.Context, tx pgx.Tx, vehicleID uuid.UUID, startedAt *time.Time) ([]capturePosition, error) {
	// OFFSET 0 stops Postgres flattening the target subquery, which would call
	// app.target_pressure_for once for every column read.
	rows, err := tx.Query(ctx, `
		SELECT p.id, v.id, p.code, p.sequence, p.axle_class::text, p.axle_type::text,
		       p.side::text, p.slot::text, p.axle_number, p.is_spare, p.unit_label, f.tyre_id, t.display_code,
		       prev.governing_tread_mm, prev.submitted_at,
		       d.day - app.tenant_today(tn.timezone, prev.submitted_at),
		       EXISTS (SELECT 1 FROM app.fitment fx
		                WHERE fx.position_id = p.id AND fx.vehicle_id = v.id
		                  AND prev.submitted_at IS NOT NULL
		                  AND (fx.fitted_at > prev.submitted_at
		                       OR (fx.removed_at IS NOT NULL AND fx.removed_at > prev.submitted_at))),
		       tgt.target_kpa, tgt.warn_under_pct, tgt.critical_under_pct,
		       tgt.warn_over_pct, tgt.critical_over_pct
		  FROM app.vehicle v
		  JOIN app.tenant tn ON tn.id = v.tenant_id
		  `+captureAsAt+`
		  JOIN app.position p ON p.configuration_id = v.configuration_id
		  LEFT JOIN app.fitment f
		         ON f.position_id = p.id AND f.vehicle_id = v.id AND f.removed_at IS NULL
		  LEFT JOIN app.tyre t ON t.id = f.tyre_id
		  LEFT JOIN LATERAL (
		       SELECT r.governing_tread_mm, i.submitted_at
		         FROM app.reading r
		         JOIN app.inspection i ON i.id = r.inspection_id
		        WHERE r.position_id = p.id AND r.vehicle_id = v.id AND i.state <> 'VOIDED'
		          AND ($2::timestamptz IS NULL OR i.submitted_at <= d.at)
		        ORDER BY i.submitted_at DESC, i.received_at DESC, i.id LIMIT 1) prev ON true
		  LEFT JOIN LATERAL (
		       SELECT tgt.target_kpa, tgt.warn_under_pct, tgt.critical_under_pct,
		              tgt.warn_over_pct, tgt.critical_over_pct
		         FROM app.target_pressure_for(v.tenant_id, t.size_id, p.axle_class, now()) tgt
		       OFFSET 0) tgt ON true
		 WHERE v.id = $1
		 ORDER BY p.sequence`, vehicleID, startedAt)
	if err != nil {
		return nil, fmt.Errorf("loading capture positions: %w", err)
	}
	defer rows.Close()
	var positions []capturePosition
	for rows.Next() {
		var p capturePosition
		if err := rows.Scan(&p.ID, &p.VehicleID, &p.Code, &p.Sequence, &p.AxleClass,
			&p.AxleType, &p.Side, &p.Slot, &p.AxleNumber, &p.IsSpare, &p.UnitLabel, &p.TyreID, &p.TyreCode,
			&p.PreviousMm, &p.PreviousAt, &p.PreviousAgeDays, &p.FitmentSincePrevious,
			&p.TargetKpa, &p.WarnUnderPct, &p.CriticalUnderPct,
			&p.WarnOverPct, &p.CriticalOverPct); err != nil {
			return nil, fmt.Errorf("scanning capture position: %w", err)
		}
		positions = append(positions, p)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("reading capture positions: %w", err)
	}
	return positions, nil
}

func loadCohortWearRates(ctx context.Context, tx pgx.Tx) (map[string]float64, error) {
	rows, err := tx.Query(ctx, `
		SELECT c.axle_class::text || ':' || c.axle_type::text, c.rate_mm_per_month
		  FROM app.v_cohort_wear_rate c`)
	if err != nil {
		return nil, fmt.Errorf("loading cohort wear rates: %w", err)
	}
	defer rows.Close()
	rates := map[string]float64{}
	for rows.Next() {
		var key string
		var rate float64
		if err := rows.Scan(&key, &rate); err != nil {
			return nil, fmt.Errorf("scanning cohort wear rate: %w", err)
		}
		rates[key] = rate
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("reading cohort wear rates: %w", err)
	}
	return rates, nil
}

func loadCaptureRig(ctx context.Context, tx pgx.Tx, vehicleID uuid.UUID, startedAt *time.Time) (*captureCombination, error) {
	rows, err := tx.Query(ctx, `
		SELECT c.id, cm.vehicle_id, mv.fleet_number, cm.sequence, cm.descriptor
		  FROM app.combination c
		  JOIN app.tenant tn ON tn.id = c.tenant_id
		  `+captureAsAt+`
		  JOIN app.combination_member cm ON cm.combination_id = c.id
		  JOIN app.vehicle mv ON mv.id = cm.vehicle_id
		 WHERE c.motive_vehicle_id = $1
		   AND CASE WHEN $2::timestamptz IS NULL THEN c.effective_to IS NULL
		            ELSE tstzrange(c.effective_from, c.effective_to, '[)') @> d.at END
		 ORDER BY cm.sequence`, vehicleID, startedAt)
	if err != nil {
		return nil, fmt.Errorf("loading combination: %w", err)
	}
	defer rows.Close()
	var rig captureCombination
	for rows.Next() {
		var m captureMember
		if err := rows.Scan(&rig.ID, &m.VehicleID, &m.FleetNumber, &m.Sequence, &m.Descriptor); err != nil {
			return nil, fmt.Errorf("scanning combination member: %w", err)
		}
		rig.Members = append(rig.Members, m)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("reading combination: %w", err)
	}
	if len(rig.Members) == 0 {
		return nil, nil
	}
	return &rig, nil
}

func loadCaptureConfig(ctx context.Context, tx pgx.Tx, tenantID uuid.UUID) (map[string]any, error) {
	var config map[string]any
	err := tx.QueryRow(ctx, `
		SELECT jsonb_build_object(
		         'treadReadingCount',     app.config_for($1, 'tread_reading_count',      now()),
		         'treadGranularityMm',    app.config_for($1, 'tread_capture_granularity_mm', now()),
		         'widthSpreadWarnMm',     app.config_for($1, 'width_spread_warn_mm',     now()),
		         'odometerMaxDailyKm',    app.config_for($1, 'odometer_max_daily_km',    now()),
		         'wearRateAlertMultiple', app.config_for($1, 'wear_rate_alert_multiple', now()),
		         'removalThresholdMm',    app.removal_threshold_mm_for($1, now()),
		         'captureSpares',         app.required_setting($1, 'capture_spares', now()),
		         'photoRequirement',      ps -> 'requirement',
		         'photoMaxPerPosition',   ps -> 'maxPerPosition',
		         'photoMaxDimensionPx',   ps -> 'maxDimensionPx',
		         'photoJpegQualityPct',   ps -> 'jpegQualityPct',
		         'damageTypes',           COALESCE(app.config_for($1, 'damage_types', now()), '[]'::jsonb))
		  FROM app.photo_settings($1, now()) ps`,
		tenantID).Scan(&config)
	return config, err
}

// Validates only. With repeated keys, Go matches names in any case and Postgres
// only the exact name, so the two can read different ids.
func checkVehicleIDCasts(submission []byte) error {
	var body struct {
		VehicleID castableUUID `json:"vehicle_id"`
	}
	return json.Unmarshal(submission, &body)
}

const maxSubmitBytes = 1 << 20

func submitInspection(s *store.Store, pass exceptionPass) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxSubmitBytes))
		if err != nil {
			writeError(r.Context(), w, http.StatusBadRequest, codeBadRequest, "body too large or unreadable")
			return
		}
		if !json.Valid(raw) {
			writeError(r.Context(), w, http.StatusBadRequest, codeMalformedJSON, "malformed json")
			return
		}

		if err := checkVehicleIDCasts(raw); err != nil {
			writeError(r.Context(), w, http.StatusBadRequest, codeMalformedJSON, "malformed json")
			return
		}

		var id, tenant uuid.UUID
		var created bool
		ok := withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.CaptureInspection); err != nil {
				return err
			}
			tenant = a.TenantID
			if a.Scope() != auth.ScopeTenant {
				var authorized bool
				if err := tx.QueryRow(r.Context(),
					`SELECT app.actor_could_capture($1::jsonb)`, string(raw)).Scan(&authorized); err != nil {
					return fmt.Errorf("checking capture scope: %w", err)
				}
				if !authorized {
					return errVehicleNotVisible
				}
				if _, err := tx.Exec(r.Context(),
					`SELECT app.submit_cites_task($1::jsonb)`, string(raw)); err != nil {
					return fmt.Errorf("checking the cited task: %w", err)
				}
			}
			return tx.QueryRow(r.Context(),
				`SELECT inspection_id, created FROM app.submit_inspection($1::jsonb)`, string(raw)).
				Scan(&id, &created)
		})
		if !ok {
			return
		}
		status := http.StatusOK
		if created {
			pass.runLoggingFailure(r.Context(), tenant)
			status = http.StatusCreated
		}
		writeStatus(r.Context(), w, status, map[string]string{"inspectionId": id.String()})
	}
}
