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

// The capture context is everything FR-OFF-002 requires on the device before
// FR-OFF-001 takes connectivity away. It is one round trip on purpose: a
// driver on a depot forecourt gets one good moment of signal.
type capturePosition struct {
	ID        uuid.UUID `json:"id"`
	VehicleID uuid.UUID `json:"vehicleId"`
	Code      string    `json:"code"`
	Sequence  int       `json:"sequence"`
	AxleClass string    `json:"axleClass"`
	AxleType  string    `json:"axleType"`
	// FR-INS-029a / FR-CFG-024: the server maps entry order to OUTER/CENTRE/
	// INNER by this side on save, so the sheet has to show the driver the
	// same frame (TYRE-147). Null on a spare, which has no side.
	Side *string `json:"side"`
	// TYRE-458: a dual's two positions on one side share an axle and a side,
	// so the sheet names which is OUTER or INNER from this. SINGLE on a
	// single tyre, null on a spare, as Side is.
	Slot *string `json:"slot"`
	// The diagram groups running positions by (vehicle, axle) to draw one row
	// per axle. Position codes are flat in the fixture, so there is nothing to
	// parse out of them. Null on a spare, which has no axle geometry.
	AxleNumber *int       `json:"axleNumber"`
	IsSpare    bool       `json:"isSpare"`
	UnitLabel  *string    `json:"unitLabel"`
	TyreID     *uuid.UUID `json:"tyreId"`
	TyreCode   *string    `json:"tyreCode"`

	// FR-INS-034 evaluates offline against this position's own history, so
	// both halves of the rule travel: the previous governing value and
	// whether a fitment since then explains an increase (BR-INS-001).
	PreviousMm           *float64   `json:"previousGoverningMm"`
	PreviousAt           *time.Time `json:"previousReadingAt"`
	FitmentSincePrevious bool       `json:"fitmentSincePrevious"`
	// FR-TYR-017: tenant calendar days from PreviousAt to the read's day
	// (captureAsAt, rule 6); nil when PreviousAt is.
	PreviousAgeDays *int `json:"previousReadingAgeDays"`

	// FR-INS-037 and FR-INS-031a both need the position's own resolved
	// target, not a tenant scalar. Null for a spare: FR-CFG-013 as amended
	// gives SPARE no target, and a recorded-but-unclassified spare pressure
	// is deliberate (BR-RPT-001, NFR-PRO-003), never a zero.
	TargetKpa        *int     `json:"targetKpa"`
	WarnUnderPct     *float64 `json:"warnUnderPct"`
	CriticalUnderPct *float64 `json:"criticalUnderPct"`
	WarnOverPct      *float64 `json:"warnOverPct"`
	CriticalOverPct  *float64 `json:"criticalOverPct"`
}

// FR-INS-062: the composition a CONTROLLER set, for the driver to confirm.
// Managing it is a controller surface and not part of this phase. The
// driver confirms or reports a difference, never edits the fleet's record
// of what is coupled to what.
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
	VehicleID    uuid.UUID `json:"vehicleId"`
	FleetNumber  string    `json:"fleetNumber"`
	Registration *string   `json:"registration"`
	// FR-INS-020: a trailer-only inspection has no odometer field at all, and
	// the client cannot infer that from an absent reading, because no unit
	// has one until the first inspection writes it.
	UnitKind       string     `json:"unitKind"`
	LastOdometerKm *int64     `json:"lastOdometerKm"`
	LastOdometerAt *time.Time `json:"lastOdometerAt"`
	// Tenant calendar days from LastOdometerAt to the read's day (captureAsAt;
	// rule 6, TYRE-342), counted here rather than on the phone; nil when
	// LastOdometerAt is.
	LastOdometerAgeDays *int `json:"lastOdometerAgeDays"`
	// FR-INS-033's base, the last reading on a day before the read's day,
	// the day DR-020's trigger takes its prev from for a reading dated that
	// day (000021), and its age. Nil when no reading predates that day.
	OdometerBaseKm      *int64 `json:"odometerBaseKm"`
	OdometerBaseAgeDays *int   `json:"odometerBaseAgeDays"`
	// FR-INS-020's pre-fill is a PROJECTION: the last known reading carried
	// forward by this unit's average daily distance over LastOdometerAgeDays.
	// It is not the last reading itself, which is what stops one tap
	// recording last inspection's number as this one's.
	AverageDailyKm *float64          `json:"averageDailyKm"`
	Positions      []capturePosition `json:"positions"`
	// Null unless this vehicle heads the rig loadCaptureContext serves, the
	// one with no end or, on a read with startedAt, the one open at
	// captureAsAt's instant. A trailer asked for its own context gets null
	// and is captured as a solo unit, which is correct: the rig is entered
	// through its motive unit.
	Combination *captureCombination `json:"combination"`
	Config      map[string]any      `json:"config"`

	// FR-INS-035's denominator, cohorted per BR-ANL-006 (position class) and
	// BR-ANL-009 (never blend axle types). Keyed "AXLE_CLASS:AXLE_TYPE" so
	// the client looks up by the two fields each position already carries.
	// A map rather than a field per position: at most a dozen entries for a
	// whole tenant, against 26 repetitions of the same number on a rig
	// (NFR-CST-010, the driver's own airtime).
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
			if err := require(a, auth.CaptureInspection); err != nil {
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

// captureAsAt joins d, the instant a capture read counts its day figures to
// and that instant's tenant day, the read's day (rule 6). It reads tn, and
// $2 for startedAt.
//
// U187: a resumed draft's startedAt sets the instant, so a cold reload counts
// to the tenant day of the draft's startedAt, or of now if startedAt is later
// (U183). A read with no startedAt counts to now.
//
// The instant is never later than now, since a phone clock set ahead can
// send a startedAt after it.
const captureAsAt = `CROSS JOIN LATERAL (
		       SELECT x.at, app.tenant_today(tn.timezone, x.at) AS day
		         FROM (SELECT least(COALESCE($2::timestamptz, now()), now()) AS at) x) d`

// loadCaptureContext runs five queries on the transaction: the vehicle
// header, the positions, the cohort wear rates, the rig, and the tenant
// configuration. It composes the matching scope view so a driver reads only
// the units they hold, exactly as listVehicles and listMyVehicles already do
// (ADR-0006).
func loadCaptureContext(ctx context.Context, tx pgx.Tx, a auth.Actor, vehicleID uuid.UUID, startedAt *time.Time, out *captureContextBody) error {
	// ADR-0006: the scope predicate lives in SQL and the handler composes the
	// matching view. A DRIVER reaches only the units their trip or
	// nomination covers now (FR-AUT-005 as amended); a tenant-scoped role
	// reads the register. Refusing through
	// an empty result is what keeps "you may not see this" and "this does not
	// exist" indistinguishable (ADR-0011).
	from, where, args := `app.vehicle v`, "", []any{vehicleID, startedAt}
	if a.Scope() != auth.ScopeTenant {
		// v_capture_vehicle, the capture set at now (000060): the trip's units
		// and a nominee's, the trailers of a rig among them, or a superlink
		// could not be inspected at all. It carries no fleet columns, which
		// this read joins for itself.
		from = `app.v_capture_vehicle cv JOIN app.vehicle v ON v.id = cv.vehicle_id`
		if startedAt != nil {
			// A resumed draft reads through the window its submit will be
			// judged over (U148; spec, Capture), so a trip that ended while
			// the draft sat in the phone does not strand it: judged at now,
			// the draft could be submitted but never reopened (rule 7).
			from = `app.vehicle v`
			where = ` AND app.user_could_capture(app.current_actor_id(), v.id,
			              lower(app.capture_window_between($2::timestamptz, now())),
			              upper(app.capture_window_between($2::timestamptz, now())))`
		}
	}
	// The average is derived from the odometer timeline (v_removal_forecast's
	// mean_daily_km is anchored on a tyre's own later reading and is the
	// wrong window for "how far has this unit gone"). Ninety days matches the
	// forecast's convention; a unit with one reading, or two on the same day,
	// correctly yields no rate (FR-INS-020 then starts empty).
	//
	// reading_date is a date, not an instant, so its age is the read's day
	// minus it (captureAsAt, rule 6).
	err := tx.QueryRow(ctx, `
		SELECT v.id, v.fleet_number, v.registration, v.unit_kind::text,
		       o.odometer_km, o.reading_date, d.day - o.reading_date,
		       b.odometer_km, d.day - b.reading_date,
		       avg_km.km
		  FROM `+from+`
		  JOIN app.tenant tn ON tn.id = v.tenant_id
		  `+captureAsAt+`
		  LEFT JOIN LATERAL (
		       -- One reading per source per day is allowed, and an odometer only
		       -- rises, so on a shared last day the higher reading is the later.
		       SELECT vo.odometer_km, vo.reading_date
		         FROM app.vehicle_odometer_reading vo
		        WHERE vo.vehicle_id = v.id
		          -- A read with no startedAt keeps a reading dated after today
		          -- for FR-INS-032, which refuses below it. Until TYRE-244, UTC
		          -- dating writes one for a tenant west of UTC.
		          AND ($2::timestamptz IS NULL OR vo.reading_date <= d.day)
		        ORDER BY vo.reading_date DESC, vo.odometer_km DESC LIMIT 1) o ON true
		  LEFT JOIN LATERAL (
		       -- From the day the trigger takes its prev from for a reading
		       -- dated d.day (000021). On a day two sources share, this takes
		       -- the higher, while the trigger, with no tiebreak, may take
		       -- either. Until TYRE-244 the write is dated on UTC's day.
		       SELECT vo.odometer_km, vo.reading_date
		         FROM app.vehicle_odometer_reading vo
		        WHERE vo.vehicle_id = v.id AND vo.reading_date < d.day
		        ORDER BY vo.reading_date DESC, vo.odometer_km DESC LIMIT 1) b ON true
		  LEFT JOIN LATERAL (
		       SELECT round((max(vo.odometer_km) - min(vo.odometer_km))::numeric
		                  / NULLIF(max(vo.reading_date) - min(vo.reading_date), 0), 2) AS km
		         FROM app.vehicle_odometer_reading vo
		        WHERE vo.vehicle_id = v.id
		          AND vo.reading_date > (d.at AT TIME ZONE 'UTC')::date - 90
		          AND ($2::timestamptz IS NULL OR vo.reading_date <= d.day)) avg_km ON true
		 WHERE v.id = $1`+where, args...).
		Scan(&out.VehicleID, &out.FleetNumber, &out.Registration, &out.UnitKind,
			&out.LastOdometerKm, &out.LastOdometerAt, &out.LastOdometerAgeDays,
			&out.OdometerBaseKm, &out.OdometerBaseAgeDays, &out.AverageDailyKm)
	if errors.Is(err, pgx.ErrNoRows) {
		return errForbidden
	}
	if err != nil {
		return fmt.Errorf("loading capture vehicle: %w", err)
	}

	// One row per position, carrying everything the phone needs to identify
	// the tyre (FR-INS-026) and to evaluate FR-INS-034, FR-INS-037 and
	// FR-INS-031a with no signal. The target is app.target_pressure_for's
	// answer (000045, spec U10), the one resolution app.inflation_compliance
	// and v_exception also read, so the phone and the dashboard cannot
	// disagree about a target. OFFSET 0 fences the LATERAL: five fields come
	// from one resolved row, and without it the planner re-evaluates the
	// resolver per reference (000045 header).
	//
	// The previous reading's age is app.tenant_days_since's count (000059),
	// taken to the read's day (captureAsAt), which that function cannot do.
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
		          -- A read with no startedAt keeps the latest sheet, one
		          -- submitted_at inside TYRE-166's skew after now included.
		          AND ($2::timestamptz IS NULL OR i.submitted_at <= d.at)
		        ORDER BY i.submitted_at DESC LIMIT 1) prev ON true
		  LEFT JOIN LATERAL (
		       SELECT tgt.target_kpa, tgt.warn_under_pct, tgt.critical_under_pct,
		              tgt.warn_over_pct, tgt.critical_over_pct
		         FROM app.target_pressure_for(v.tenant_id, t.size_id, p.axle_class, now()) tgt
		       OFFSET 0) tgt ON true
		 WHERE v.id = $1
		 ORDER BY p.sequence`, vehicleID, startedAt)
	if err != nil {
		return fmt.Errorf("loading capture positions: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var p capturePosition
		if err := rows.Scan(&p.ID, &p.VehicleID, &p.Code, &p.Sequence, &p.AxleClass,
			&p.AxleType, &p.Side, &p.Slot, &p.AxleNumber, &p.IsSpare, &p.UnitLabel, &p.TyreID, &p.TyreCode,
			&p.PreviousMm, &p.PreviousAt, &p.PreviousAgeDays, &p.FitmentSincePrevious,
			&p.TargetKpa, &p.WarnUnderPct, &p.CriticalUnderPct,
			&p.WarnOverPct, &p.CriticalOverPct); err != nil {
			return fmt.Errorf("scanning capture position: %w", err)
		}
		out.Positions = append(out.Positions, p)
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("reading capture positions: %w", err)
	}

	// FR-INS-035's fleet average, over app.wear_rate_mm_per_month so the
	// regression rule (BR-ANL-001) keeps exactly one implementation. Spares
	// are excluded (BR-RPT-007 judges them on age, not wear) and LIFTING
	// axles assert no rate at all (BR-ANL-009) rather than a flatteringly low
	// one. A raised axle is not touching the road.
	out.CohortWearRateMmPerMonth = map[string]float64{}
	crows, err := tx.Query(ctx, `
		SELECT p.axle_class::text || ':' || p.axle_type::text, avg(w.rate_mm_per_month)
		  FROM app.fitment f
		  JOIN app.position p ON p.id = f.position_id
		  CROSS JOIN LATERAL app.wear_rate_mm_per_month(f.tyre_id) w
		 WHERE f.removed_at IS NULL
		   AND NOT p.is_spare
		   AND p.axle_type <> 'LIFTING'
		   AND w.rate_mm_per_month IS NOT NULL
		 GROUP BY p.axle_class, p.axle_type`)
	if err != nil {
		return fmt.Errorf("loading cohort wear rates: %w", err)
	}
	defer crows.Close()
	for crows.Next() {
		var key string
		var rate float64
		if err := crows.Scan(&key, &rate); err != nil {
			return fmt.Errorf("scanning cohort wear rate: %w", err)
		}
		out.CohortWearRateMmPerMonth[key] = rate
	}
	if err := crows.Err(); err != nil {
		return fmt.Errorf("reading cohort wear rates: %w", err)
	}

	// FR-INS-062's composition, for the driver to confirm before starting.
	// Ordered by member sequence, which with each unit's own position
	// sequence is all FR-VEH-034 needs to compute the rig's 1..n at render
	// time. Nothing about that numbering is stored here or anywhere.
	//
	// A read with startedAt serves the rig open at captureAsAt's instant, so a
	// cold reload is still served a rig whose recorded end falls after that
	// instant (U186). A read with no startedAt serves the rig that has no end.
	var combo captureCombination
	mrows, err := tx.Query(ctx, `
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
		return fmt.Errorf("loading combination: %w", err)
	}
	defer mrows.Close()
	for mrows.Next() {
		var m captureMember
		if err := mrows.Scan(&combo.ID, &m.VehicleID, &m.FleetNumber, &m.Sequence, &m.Descriptor); err != nil {
			return fmt.Errorf("scanning combination member: %w", err)
		}
		combo.Members = append(combo.Members, m)
	}
	if err := mrows.Err(); err != nil {
		return fmt.Errorf("reading combination: %w", err)
	}
	if len(combo.Members) > 0 {
		out.Combination = &combo
	}

	// Every threshold the client evaluates against, read through the same
	// tenant-configuration accessor the database uses. Rule 5: none of these
	// may become a literal on the device. captureSpares (TYRE-155) is
	// COALESCEd so a tenant seeded before the key existed still gets the
	// owner's default of true rather than a null the client cannot use.
	return tx.QueryRow(ctx, `
		SELECT jsonb_build_object(
		         'treadReadingCount',     app.config_for($1, 'tread_reading_count',      now()),
		         'treadGranularityMm',    app.config_for($1, 'tread_capture_granularity_mm', now()),
		         'widthSpreadWarnMm',     app.config_for($1, 'width_spread_warn_mm',     now()),
		         'odometerMaxDailyKm',    app.config_for($1, 'odometer_max_daily_km',    now()),
		         'wearRateAlertMultiple', app.config_for($1, 'wear_rate_alert_multiple', now()),
		         'removalThresholdMm',    app.removal_threshold_mm_for($1, now()),
		         'captureSpares',         COALESCE(app.config_for($1, 'capture_spares', now()), 'true'::jsonb),
		         -- FR-CFG-020, NFR-CST-006, FR-OFF-017: the one reader, with
		         -- its defaults for a tenant that lacks a key (TYRE-152).
		         'photoRequirement',      ps -> 'requirement',
		         'photoMaxPerPosition',   ps -> 'maxPerPosition',
		         'photoMaxDimensionPx',   ps -> 'maxDimensionPx',
		         'photoJpegQualityPct',   ps -> 'jpegQualityPct',
		         -- FR-INS-024 as revised by E-57: the words the driver picks
		         -- from (rule 5). A tenant with no row gets an empty list,
		         -- which the sheet reads as no Damage button.
		         'damageTypes',           COALESCE(app.config_for($1, 'damage_types', now()), '[]'::jsonb))
		  FROM app.photo_settings($1, now()) ps`,
		a.TenantID).Scan(&out.Config)
}

// The submit body is passed through to app.submit_inspection as jsonb rather
// than modelled field by field in Go: the payload's shape is a database
// contract (DR-015..021), and a second Go-side model of it would be a second
// place for it to drift.
const maxSubmitBytes = 1 << 20 // 1 MiB: a 26-position rig with 78 measurements is ~30 KB

func submitInspection(s *store.Store) http.HandlerFunc {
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

		// Decoded so a top-level vehicle_id that is not null, and not a uuid
		// string both uuid.Parse and the ::uuid cast read, is a 400 before any
		// transaction opens (ADR-0013 decision 5). The scope check below and
		// app.submit_inspection still read the raw payload (maxSubmitBytes
		// above).
		var body struct {
			VehicleID castableUUID `json:"vehicle_id"`
		}
		if err := json.Unmarshal(raw, &body); err != nil {
			message := "malformed json"
			if errors.Is(err, errUUIDForm) {
				message = "vehicle_id holds a uuid in a form this field does not accept"
			}
			writeError(r.Context(), w, http.StatusBadRequest, codeMalformedJSON, message)
			return
		}

		var id, tenant uuid.UUID
		var created bool
		ok := withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := require(a, auth.CaptureInspection); err != nil {
				return err
			}
			tenant = a.TenantID
			// FR-AUT-005 on the write path, judged over the capture
			// (FR-OFF-015 as amended; the owner's 20 Oct answer): a driver may
			// submit a unit they held at some instant of the capture window,
			// app.capture_window's span ending at submitted_at, not one they
			// hold when the outbox delivers it. Every unit the payload
			// attributes is checked: its own vehicle_id, every
			// readings[].vehicle_id and every absent_spares[].vehicle_id,
			// because app.submit_inspection's own TY004 confirms a position
			// belongs to its vehicle's configuration but never that the actor
			// may write to that vehicle; and a combination_id must name a rig
			// of the payload's unit. The rule is app.actor_could_capture's;
			// only the ScopeTenant exemption is Go's, since the Scope table
			// lives in auth. Answered 422 (errVehicleNotVisible), not 403;
			// refusal.go's sentinel says why. See docs/architecture.md's
			// capture-write section for the superlink example.
			if a.Scope() != auth.ScopeTenant {
				var authorized bool
				if err := tx.QueryRow(r.Context(),
					`SELECT app.actor_could_capture($1::jsonb)`, string(raw)).Scan(&authorized); err != nil {
					return fmt.Errorf("checking capture scope: %w", err)
				}
				if !authorized {
					return errVehicleNotVisible
				}
				// TYRE-319 (FR-AUT-005 as amended): the submit must also cite a
				// task it covers, asked after the own-units check so a unit
				// never held answers TY007 first. The rule is
				// app.submit_cites_task's (000064).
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
			// A replay created nothing, so there is nothing new to evaluate.
			evaluateAfter(r.Context(), s, tenant)
			status = http.StatusCreated
		}
		writeStatus(r.Context(), w, status, map[string]string{"inspectionId": id.String()})
	}
}
