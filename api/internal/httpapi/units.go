// The unit surface (TYRE-92/TYRE-94): a manager-facing view of one unit's
// positions and current fitments, its fitment history, the fleet-wide
// open-fitments list the Fitments screen drives from, and the two writes that
// edit a unit: its descriptive fields and tags, and its status. The split
// between those two writes is the point: the descriptive edit is a plain
// UPDATE because no rule governs it, and the status change is a call into
// app.set_vehicle_status because rules do (D5).
package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/store"
)

// openFitmentJSON is what a position's current occupant looks like. It
// carries no money: nothing here is a monetary field, so unlike tyreJSONFor
// there is no ViewValuation branch to gate. The place one would go, if a
// money field is ever added, is a canSeeMoney parameter on unitByID mirroring
// tyres.go's projection.
type openFitmentJSON struct {
	FitmentID        string  `json:"fitmentId"`
	TyreID           string  `json:"tyreId"`
	DisplayCode      string  `json:"displayCode"`
	FittedAt         string  `json:"fittedAt"`
	FittedOdometer   *int64  `json:"fittedOdometer"`
	FittedTreadMm    *string `json:"fittedTreadMm"`
	MountOrientation string  `json:"mountOrientation"`
	TyreStatus       string  `json:"tyreStatus"`
	RetreadCount     int     `json:"retreadCount"`
	SizeName         *string `json:"sizeName"`
	LastTreadMm      *string `json:"lastTreadMm"`
	// READING or AUDIT, the register's tread_source vocabulary (000005, U29);
	// nil exactly when LastTreadMm is.
	LastTreadSource *string `json:"lastTreadSource"`
	// FR-TYR-017: days since the measurement behind LastTreadMm, the
	// reading's or else the fit's, in the tenant's calendar
	// (app.tenant_days_since, rule 6); nil exactly when LastTreadMm is.
	LastTreadAgeDays *int `json:"lastTreadAgeDays"`
	// The width-wise set behind a READING last tread, nil for any other
	// source: a governing figure is shown with the readings it is the
	// minimum of (FR-RPT-015, CR-011).
	LastReading *lastReadingJSON `json:"lastReading"`
}

// lastReadingJSON is inspectionReadingJSON's set and nothing else, so the
// web draws it with the same cells. GoverningIndex is zero-based and found
// in SQL: it locates the stored minimum and computes none (rule 4).
type lastReadingJSON struct {
	InspectionID     uuid.UUID `json:"inspectionId"`
	ReadingID        uuid.UUID `json:"readingId"`
	TreadsMm         []float64 `json:"treadsMm"`
	TreadAnatomy     []string  `json:"treadAnatomy"`
	OrientationKnown *bool     `json:"orientationKnown"`
	GoverningIndex   *int      `json:"governingIndex"`
}

// unitPositionJSON is one row of the unit's configuration, carrying its
// current occupant if any. Side and Slot are NULL for a spare, mirroring
// app.position's own spare_has_no_geometry constraint (000001).
type unitPositionJSON struct {
	ID         string           `json:"id"`
	Code       string           `json:"code"`
	Sequence   int              `json:"sequence"`
	AxleNumber *int             `json:"axleNumber"`
	AxleClass  string           `json:"axleClass"`
	Side       *string          `json:"side"`
	Slot       *string          `json:"slot"`
	IsSpare    bool             `json:"isSpare"`
	Fitment    *openFitmentJSON `json:"fitment"`
}

// unitJSON is the GET /api/vehicles/{id} body, and the unit PATCH's response.
// Registration is *string rather than a bare string: app.vehicle.registration
// is a nullable column (000001), and tyres.go's own idiom is to scan a
// nullable column into a pointer rather than coerce it (lesson 2026-08-26).
type unitJSON struct {
	ID                string  `json:"id"`
	FleetNumber       string  `json:"fleetNumber"`
	Registration      *string `json:"registration"`
	Description       *string `json:"description"`
	BodyType          *string `json:"bodyType"`
	UnitDescriptor    *string `json:"unitDescriptor"`
	UnitKind          *string `json:"unitKind"`
	Status            string  `json:"status"`
	ConfigurationID   string  `json:"configurationId"`
	ConfigurationName string  `json:"configurationName"`
	HomeDepotID       *string `json:"homeDepotId"`
	OperatingGroupID  *string `json:"operatingGroupId"`
	// The held group's name, active or not, so a retired group still shows
	// (TYRE-109 D2).
	OperatingGroupName *string `json:"operatingGroupName"`
	// Tyres fitted against positions expected, from app.v_unit_tyres_fitted;
	// both nil for a unit that view does not count (FR-TYR-034, U277).
	TyresFitted       *int64   `json:"tyresFitted"`
	PositionsExpected *int64   `json:"positionsExpected"`
	Tags              []string `json:"tags"`
	HasHistory        bool     `json:"hasHistory"`
	RemovalReasons    []string `json:"removalReasons"`
	// The words for each reason code, tenant configuration beside the codes
	// (FR-FIT-008, 000067); {} when the tenant has none.
	RemovalReasonLabels map[string]string `json:"removalReasonLabels"`
	HasOdometer         bool              `json:"hasOdometer"`
	// The unit's latest odometer reading, nil when it has none (FR-IMP-015).
	LatestOdometer *odometerReadingJSON `json:"latestOdometer"`
	Positions      []unitPositionJSON   `json:"positions"`
}

// fitmentHistoryJSON is one row of GET /api/vehicles/{id}/fitments: every
// fitment the unit has ever carried, open or closed. DistanceSource is never
// null (distance_source carries NOT NULL DEFAULT 'UNAVAILABLE', 000011);
// DistanceKm is nil when the source is UNAVAILABLE, which is CR-012's
// pairing: a distance is never shown without the provenance it was derived
// under. INFERRED is written by nothing until OI-31 (000033).
type fitmentHistoryJSON struct {
	FitmentID        string  `json:"fitmentId"`
	TyreID           string  `json:"tyreId"`
	DisplayCode      string  `json:"displayCode"`
	PositionCode     string  `json:"positionCode"`
	FittedAt         string  `json:"fittedAt"`
	RemovedAt        *string `json:"removedAt"`
	FittedOdometer   *int64  `json:"fittedOdometer"`
	RemovedOdometer  *int64  `json:"removedOdometer"`
	FittedTreadMm    *string `json:"fittedTreadMm"`
	RemovedTreadMm   *string `json:"removedTreadMm"`
	RemovalReason    *string `json:"removalReason"`
	DistanceKm       *int64  `json:"distanceKm"`
	DistanceSource   string  `json:"distanceSource"`
	MountOrientation string  `json:"mountOrientation"`
	// FR-TYR-017: days since the tread on and the tread off were measured,
	// at the fit and the removal, in the tenant's calendar
	// (app.tenant_days_since, rule 6).
	FittedAgeDays  int  `json:"fittedAgeDays"`
	RemovedAgeDays *int `json:"removedAgeDays"`
}

// fleetFitmentJSON is one row of GET /api/fitments?open=true, the Fitments
// screen. DaysFitted is computed in SQL, in the tenant's own civil calendar
// (rule 6), never in Go from time.Now(), which would answer in the runner's
// zone instead of the fleet's.
type fleetFitmentJSON struct {
	FitmentID    string `json:"fitmentId"`
	VehicleID    string `json:"vehicleId"`
	FleetNumber  string `json:"fleetNumber"`
	PositionCode string `json:"positionCode"`
	TyreID       string `json:"tyreId"`
	DisplayCode  string `json:"displayCode"`
	FittedAt     string `json:"fittedAt"`
	DaysFitted   int    `json:"daysFitted"`
	// The position's place in its configuration, so the web can order a
	// unit's rows as the unit is laid out (NFR-USE-012).
	Sequence int `json:"sequence"`
}

type depotJSON struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Type string `json:"type"`
}

type operatingGroupJSON struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// unitByID is the one query shape for a manager-facing unit read. The unit
// PATCH answers with this same body (D6), so it stays free of HTTP concerns
// and returns pgx.ErrNoRows, the same value a genuinely missing id produces,
// when RLS hides the unit, rather than a distinguishable error: whether the
// unit is another tenant's or does not exist at all is not the caller's to
// learn (ADR-0011). source is unitSource's choice; an out-of-scope id is
// ErrNoRows exactly like a cross-tenant one.
func unitByID(ctx context.Context, tx pgx.Tx, source string, id uuid.UUID) (unitJSON, error) {
	var u unitJSON
	var vehID, configID uuid.UUID
	var homeDepotID, operatingGroupID *uuid.UUID
	var odoDay, odoSource *string
	var odoKm *int64

	// hasHistory mirrors TY008's own predicate (000028's
	// reject_configuration_change_with_history) so a unit the screen shows
	// as "has history" is exactly one the trigger would refuse to
	// reconfigure (D4). hasOdometer is app.unit_has_odometer, which moves
	// with app.require_odometer_where_unit_has_one's exemption (000025).
	// The latest odometer is capture's choice: the latest day, and on a day
	// two sources share, the higher km (capture.go's odometer read).
	err := tx.QueryRow(ctx, `
		SELECT v.id, v.fleet_number, v.registration, v.description, v.body_type, v.unit_descriptor,
		       v.unit_kind::text, v.status::text, v.configuration_id, ac.name,
		       v.home_depot_id, v.operating_group_id, og.name, t.tyres_fitted, t.positions_expected,
		       EXISTS (SELECT 1 FROM app.fitment f WHERE f.vehicle_id = v.id)
		         OR EXISTS (SELECT 1 FROM app.inspection i WHERE i.vehicle_id = v.id)
		         OR EXISTS (SELECT 1 FROM app.reading r WHERE r.vehicle_id = v.id),
		       app.unit_has_odometer(v.unit_kind),
		       o.reading_date::text, o.odometer_km, o.source::text
		  FROM `+source+` v
		  JOIN app.axle_configuration ac ON ac.id = v.configuration_id
		  LEFT JOIN app.operating_group og ON og.id = v.operating_group_id
		  LEFT JOIN app.v_unit_tyres_fitted t ON t.vehicle_id = v.id
		  LEFT JOIN LATERAL (
		       SELECT vo.reading_date, vo.odometer_km, vo.source
		         FROM app.vehicle_odometer_reading vo
		        WHERE vo.vehicle_id = v.id
		        ORDER BY vo.reading_date DESC, vo.odometer_km DESC, vo.source LIMIT 1) o ON true
		 WHERE v.id = $1`, id).
		Scan(&vehID, &u.FleetNumber, &u.Registration, &u.Description, &u.BodyType, &u.UnitDescriptor,
			&u.UnitKind, &u.Status, &configID, &u.ConfigurationName,
			&homeDepotID, &operatingGroupID, &u.OperatingGroupName, &u.TyresFitted, &u.PositionsExpected, &u.HasHistory, &u.HasOdometer,
			&odoDay, &odoKm, &odoSource)
	if err != nil {
		return unitJSON{}, err
	}
	if odoDay != nil {
		u.LatestOdometer = &odometerReadingJSON{ReadingDate: *odoDay, OdometerKm: *odoKm, Source: *odoSource}
	}
	u.ID = vehID.String()
	u.ConfigurationID = configID.String()
	if homeDepotID != nil {
		s := homeDepotID.String()
		u.HomeDepotID = &s
	}
	if operatingGroupID != nil {
		s := operatingGroupID.String()
		u.OperatingGroupID = &s
	}

	// FR-VEH-041: the unit's current tag set, alphabetical for a stable render.
	u.Tags = []string{}
	trows, err := tx.Query(ctx, `
		SELECT vt.name FROM app.vehicle_tag_map vtm
		  JOIN app.vehicle_tag vt ON vt.id = vtm.tag_id
		 WHERE vtm.vehicle_id = $1
		 ORDER BY vt.name`, id)
	if err != nil {
		return unitJSON{}, fmt.Errorf("loading unit tags: %w", err)
	}
	for trows.Next() {
		var tag string
		if err := trows.Scan(&tag); err != nil {
			trows.Close()
			return unitJSON{}, fmt.Errorf("scanning unit tag: %w", err)
		}
		u.Tags = append(u.Tags, tag)
	}
	trows.Close()
	if err := trows.Err(); err != nil {
		return unitJSON{}, fmt.Errorf("reading unit tags: %w", err)
	}

	// Rule 5's removal-reason vocabulary: the newest row not in the future
	// (FR-CFG-051), the identical lookup app.remove_tyre's own SELECT performs
	// (000033), read here so the screen can render the picker before a
	// removal is ever opened. An absent key is absence, not a fault: the
	// tenant simply has not configured reasons yet.
	u.RemovalReasons = []string{}
	var raw []byte
	err = tx.QueryRow(ctx, `
		SELECT value FROM app.configuration
		 WHERE key = 'removal_reasons' AND effective_from <= now()
		 ORDER BY effective_from DESC LIMIT 1`).Scan(&raw)
	switch {
	case err == nil:
		if err := json.Unmarshal(raw, &u.RemovalReasons); err != nil {
			return unitJSON{}, fmt.Errorf("decoding removal reasons: %w", err)
		}
	case errors.Is(err, pgx.ErrNoRows):
		// configured nowhere yet, so leave the empty slice above.
	default:
		return unitJSON{}, fmt.Errorf("loading removal reasons: %w", err)
	}
	u.RemovalReasonLabels, err = loadRemovalReasonLabels(ctx, tx)
	if err != nil {
		return unitJSON{}, err
	}

	// One row per position with its open fitment if any, the same LEFT JOIN
	// chain capture.go's loadCaptureContext already establishes for the
	// driver's context, reused here for the manager's read (D4).
	//
	// Last tread is the fitted tyre's latest reading since this fit, else the
	// tread it was fitted at. app.tyre.last_tread_mm holds the last tread
	// measured outside an inspection (U29) and no reading ever writes it, so
	// current tread derives from a reading (SRS 5.1 errata E1, TYRE-324). The
	// source travels with the figure (NFR-PRO-001).
	u.Positions = []unitPositionJSON{}
	prows, err := tx.Query(ctx, `
		SELECT p.id, p.code, p.sequence, p.axle_number, p.axle_class::text, p.side::text, p.slot::text, p.is_spare,
		       f.id, f.tyre_id, t.display_code, f.fitted_at, f.fitted_odometer, f.fitted_tread_mm::text,
		       f.mount_orientation::text, t.status::text, t.retread_count, s.name,
		       COALESCE(lr.governing_tread_mm, f.fitted_tread_mm)::text,
		       CASE WHEN lr.governing_tread_mm IS NOT NULL THEN 'READING'
		            WHEN f.fitted_tread_mm IS NOT NULL THEN 'AUDIT' END,
		       CASE WHEN lr.governing_tread_mm IS NOT NULL THEN app.tenant_days_since(lr.submitted_at)
		            WHEN f.fitted_tread_mm IS NOT NULL THEN app.tenant_days_since(f.fitted_at) END,
		       lr.inspection_id, lr.reading_id,
		       COALESCE(ir.measurements::float8[], '{}'), COALESCE(ir.anatomy::text[], '{}'),
		       ir.orientation_known, ir.governing_ordinal - 1
		  FROM app.vehicle v
		  JOIN app.position p ON p.configuration_id = v.configuration_id
		  LEFT JOIN app.fitment f ON f.position_id = p.id AND f.vehicle_id = v.id AND f.removed_at IS NULL
		  LEFT JOIN app.tyre t ON t.id = f.tyre_id
		  LEFT JOIN app.tyre_size s ON s.id = t.size_id
		  LEFT JOIN LATERAL (
		    SELECT d.governing_tread_mm, d.submitted_at, d.inspection_id, d.reading_id
		      FROM app.v_reading_detail d
		      JOIN app.inspection i ON i.id = d.inspection_id
		     WHERE d.tyre_id = f.tyre_id AND d.vehicle_id = v.id
		       AND d.submitted_at >= f.fitted_at
		       AND d.governing_tread_mm IS NOT NULL
		     -- Ties break as app.v_latest_unit_inspection does (000045).
		     ORDER BY d.submitted_at DESC, i.received_at DESC, d.inspection_id, d.reading_id
		     LIMIT 1) lr ON true
		  -- FR-RPT-015, CR-011: the set behind that reading, from the view the
		  -- inspection read draws from (000065), which locates the stored
		  -- minimum and computes none.
		  LEFT JOIN app.v_inspection_reading ir ON ir.reading_id = lr.reading_id
		 WHERE v.id = $1
		 ORDER BY p.sequence`, id)
	if err != nil {
		return unitJSON{}, fmt.Errorf("loading unit positions: %w", err)
	}
	defer prows.Close()
	for prows.Next() {
		var (
			posID                                     uuid.UUID
			code, axleClass                           string
			sequence                                  int
			axleNumber                                *int
			side, slot                                *string
			isSpare                                   bool
			fitmentID, tyreID                         *uuid.UUID
			displayCode, mountOrientation, tyreStatus *string
			fittedAt                                  *time.Time
			fittedOdometer                            *int64
			fittedTreadMm, sizeName, lastTreadMm      *string
			lastTreadSource                           *string
			lastTreadAgeDays                          *int
			retreadCount                              *int
			inspectionID, readingID                   *uuid.UUID
			treadsMm                                  []float64
			treadAnatomy                              []string
			orientationKnown                          *bool
			governingIndex                            *int
		)
		if err := prows.Scan(&posID, &code, &sequence, &axleNumber, &axleClass, &side, &slot, &isSpare,
			&fitmentID, &tyreID, &displayCode, &fittedAt, &fittedOdometer, &fittedTreadMm,
			&mountOrientation, &tyreStatus, &retreadCount, &sizeName, &lastTreadMm, &lastTreadSource,
			&lastTreadAgeDays, &inspectionID, &readingID, &treadsMm, &treadAnatomy,
			&orientationKnown, &governingIndex); err != nil {
			return unitJSON{}, fmt.Errorf("scanning unit position: %w", err)
		}
		pos := unitPositionJSON{
			ID: posID.String(), Code: code, Sequence: sequence, AxleNumber: axleNumber,
			AxleClass: axleClass, Side: side, Slot: slot, IsSpare: isSpare,
		}
		if fitmentID != nil {
			pos.Fitment = &openFitmentJSON{
				FitmentID:        fitmentID.String(),
				TyreID:           tyreID.String(),
				DisplayCode:      *displayCode,
				FittedAt:         fittedAt.UTC().Format(time.RFC3339),
				FittedOdometer:   fittedOdometer,
				FittedTreadMm:    fittedTreadMm,
				MountOrientation: *mountOrientation,
				TyreStatus:       *tyreStatus,
				RetreadCount:     *retreadCount,
				SizeName:         sizeName,
				LastTreadMm:      lastTreadMm,
				LastTreadSource:  lastTreadSource,
				LastTreadAgeDays: lastTreadAgeDays,
			}
			if readingID != nil && inspectionID != nil {
				pos.Fitment.LastReading = &lastReadingJSON{
					InspectionID:     *inspectionID,
					ReadingID:        *readingID,
					TreadsMm:         treadsMm,
					TreadAnatomy:     treadAnatomy,
					OrientationKnown: orientationKnown,
					GoverningIndex:   governingIndex,
				}
			}
		}
		u.Positions = append(u.Positions, pos)
	}
	if err := prows.Err(); err != nil {
		return unitJSON{}, fmt.Errorf("reading unit positions: %w", err)
	}

	return u, nil
}

// loadRemovalReasonLabels reads the tenant's words for removal reason codes,
// by the removal reasons' own lookup (FR-FIT-008, 000067). Absent is {}: a
// screen shows a code with no words as the code.
func loadRemovalReasonLabels(ctx context.Context, tx pgx.Tx) (map[string]string, error) {
	labels := map[string]string{}
	var raw []byte
	err := tx.QueryRow(ctx, `
		SELECT value FROM app.configuration
		 WHERE key = 'removal_reason_labels' AND effective_from <= now()
		 ORDER BY effective_from DESC LIMIT 1`).Scan(&raw)
	switch {
	case err == nil:
		if err := json.Unmarshal(raw, &labels); err != nil {
			return nil, fmt.Errorf("decoding removal reason labels: %w", err)
		}
		if labels == nil {
			labels = map[string]string{}
		}
	case errors.Is(err, pgx.ErrNoRows):
		// configured nowhere yet, so the empty map stands.
	default:
		return nil, fmt.Errorf("loading removal reason labels: %w", err)
	}
	return labels, nil
}

// getUnit is the manager-facing unit read (D4, D6). A read answers a missing
// or RLS-hidden unit as 404 not_found, never TY012, which is the write
// path's own vocabulary for the identical condition (000033's fit_tyre and
// friends); this handler writes nothing, so it composes its own refusal
// rather than reaching for a write-surface code.
func getUnit(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		vehicleID, ok := pathID(w, r, "vehicleID")
		if !ok {
			return
		}
		var body unitJSON
		ok = withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := require(a, auth.ViewFleet); err != nil {
				return err
			}
			u, err := unitByID(ctx, tx, unitSource(a), vehicleID)
			if errors.Is(err, pgx.ErrNoRows) {
				return refusalError{refusal{
					status:  http.StatusNotFound,
					code:    codeNotFound,
					message: "no such unit in this fleet",
				}}
			}
			if err != nil {
				return fmt.Errorf("loading unit %s: %w", vehicleID, err)
			}
			body = u
			return nil
		})
		if !ok {
			return
		}
		writeJSON(ctx, w, body)
	}
}

// listUnitFitments is FR-FIT's history read (D6): every fitment the unit has
// ever carried, most recent first, open and closed alike. No existence check
// on the unit beyond its scope relation, because app.fitment carries its own
// tenant_id, and an id outside the actor's depots (unitSource) or tenant
// matches no rows: an empty list, not a 404. Only the single-unit read
// composes that refusal.
func listUnitFitments(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		vehicleID, ok := pathID(w, r, "vehicleID")
		if !ok {
			return
		}
		out := []fitmentHistoryJSON{}
		ok = withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := require(a, auth.ViewFleet); err != nil {
				return err
			}
			rows, err := tx.Query(ctx, `
				SELECT f.id, f.tyre_id, t.display_code, p.code, f.fitted_at, f.removed_at,
				       f.fitted_odometer, f.removed_odometer, f.fitted_tread_mm, f.removed_tread_mm,
				       f.removal_reason, f.distance_km, f.distance_source::text, f.mount_orientation::text,
				       app.tenant_days_since(f.fitted_at), app.tenant_days_since(f.removed_at)
				  FROM app.fitment f
				  JOIN app.position p ON p.id = f.position_id
				  JOIN app.tyre t     ON t.id = f.tyre_id
				 WHERE f.vehicle_id = $1
				   AND EXISTS (SELECT 1 FROM `+unitSource(a)+` s WHERE s.id = $1)
				 ORDER BY f.fitted_at DESC`, vehicleID)
			if err != nil {
				return fmt.Errorf("listing fitment history for %s: %w", vehicleID, err)
			}
			defer rows.Close()
			for rows.Next() {
				var (
					fitmentID, tyreID                uuid.UUID
					displayCode, positionCode        string
					fittedAt                         time.Time
					removedAt                        *time.Time
					fittedOdometer, removedOdometer  *int64
					fittedTreadMm, removedTreadMm    *string
					removalReason                    *string
					distanceKm                       *int64
					distanceSource, mountOrientation string
					fittedAgeDays                    int
					removedAgeDays                   *int
				)
				if err := rows.Scan(&fitmentID, &tyreID, &displayCode, &positionCode, &fittedAt, &removedAt,
					&fittedOdometer, &removedOdometer, &fittedTreadMm, &removedTreadMm,
					&removalReason, &distanceKm, &distanceSource, &mountOrientation,
					&fittedAgeDays, &removedAgeDays); err != nil {
					return fmt.Errorf("scanning fitment history row: %w", err)
				}
				row := fitmentHistoryJSON{
					FitmentID: fitmentID.String(), TyreID: tyreID.String(), DisplayCode: displayCode,
					PositionCode: positionCode, FittedAt: fittedAt.UTC().Format(time.RFC3339),
					FittedOdometer: fittedOdometer, RemovedOdometer: removedOdometer,
					FittedTreadMm: fittedTreadMm, RemovedTreadMm: removedTreadMm,
					RemovalReason: removalReason, DistanceKm: distanceKm, DistanceSource: distanceSource,
					MountOrientation: mountOrientation,
					FittedAgeDays:    fittedAgeDays, RemovedAgeDays: removedAgeDays,
				}
				if removedAt != nil {
					ts := removedAt.UTC().Format(time.RFC3339)
					row.RemovedAt = &ts
				}
				out = append(out, row)
			}
			return rows.Err()
		})
		if !ok {
			return
		}
		writeJSON(ctx, w, out)
	}
}

// listOpenFitments is the Fitments screen's fleet-wide read (D6). open=true
// is required for now: an unfiltered "every fitment ever" read is not a
// screen this slice builds, so the query parameter is refused rather than
// silently ignored.
//
// Depot scope is deliberately not applied here, mirroring listTyres. TYRE-76
// owns widening or narrowing this read, not this slice (D6).
func listOpenFitments(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		if r.URL.Query().Get("open") != "true" {
			writeError(ctx, w, http.StatusBadRequest, codeBadRequest,
				"only ?open=true is supported for now")
			return
		}
		out := []fleetFitmentJSON{}
		ok := withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := require(a, auth.ViewFleet); err != nil {
				return err
			}
			// daysFitted is (today - fitted_at's day) in the tenant's own civil
			// calendar (rule 6), both resolved through app.tenant_today so the
			// timezone conversion happens exactly once (000015). A unit's rows
			// run in its configuration's order; fleet numbers are sorted in
			// natural order by the web, which holds the one comparator
			// (TYRE-327, NFR-USE-012).
			rows, err := tx.Query(ctx, `
				SELECT f.id, f.vehicle_id, v.fleet_number, p.code, f.tyre_id, t.display_code, f.fitted_at,
				       (app.tenant_today(tn.timezone) - app.tenant_today(tn.timezone, f.fitted_at))::int,
				       p.sequence
				  FROM app.fitment f
				  JOIN app.vehicle v  ON v.id = f.vehicle_id
				  JOIN app.position p ON p.id = f.position_id
				  JOIN app.tyre t     ON t.id = f.tyre_id
				  JOIN app.tenant tn  ON tn.id = f.tenant_id
				 WHERE f.removed_at IS NULL
				 ORDER BY v.fleet_number, p.sequence`)
			if err != nil {
				return fmt.Errorf("listing open fitments: %w", err)
			}
			defer rows.Close()
			for rows.Next() {
				var (
					fitmentID, vehicleID, tyreID           uuid.UUID
					fleetNumber, positionCode, displayCode string
					fittedAt                               time.Time
					daysFitted, sequence                   int
				)
				if err := rows.Scan(&fitmentID, &vehicleID, &fleetNumber, &positionCode, &tyreID, &displayCode,
					&fittedAt, &daysFitted, &sequence); err != nil {
					return fmt.Errorf("scanning open fitment row: %w", err)
				}
				out = append(out, fleetFitmentJSON{
					FitmentID: fitmentID.String(), VehicleID: vehicleID.String(), FleetNumber: fleetNumber,
					PositionCode: positionCode, TyreID: tyreID.String(), DisplayCode: displayCode,
					FittedAt: fittedAt.UTC().Format(time.RFC3339), DaysFitted: daysFitted,
					Sequence: sequence,
				})
			}
			return rows.Err()
		})
		if !ok {
			return
		}
		writeJSON(ctx, w, out)
	}
}

// listDepots is the picker the dispatch, return, transfer, receive and unit
// forms read (D6) and the dashboard's depot filter (FR-DSH-011). Only active
// depots are returned. A retired depot is not a valid destination for a new
// dispatch. An
// unrecognised ?type= reaches the cast and is refused as 22P02, canned by
// refusalForPgError (TYRE-128 decision 7): the enum lives in the database and
// Go holds no copy of it.
func listDepots(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		depotType := r.URL.Query().Get("type")
		out := []depotJSON{}
		ok := withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			// FR-DSH-011, U42: the dashboard's filter is a read surface, and a
			// TECHNICIAN holds ViewFleet and nothing else.
			if err := require(a, auth.ViewFleet); err != nil {
				return err
			}
			sql := `SELECT id, name, type::text FROM app.depot WHERE active = true`
			// FR-AUT-023 (U90): an actor without ManageAssets is offered a read
			// filter and reads only their own depots, so a technician never
			// learns another depot's name; a ManageAssets holder names
			// destinations for writes and reads every active depot.
			if !a.Can(auth.ManageAssets) {
				sql += ` AND id IN (SELECT depot_id FROM app.v_actor_depot)`
			}
			var args []any
			if depotType != "" {
				sql += ` AND type = $1::app.depot_type`
				args = append(args, depotType)
			}
			sql += ` ORDER BY name`
			rows, err := tx.Query(ctx, sql, args...)
			if err != nil {
				return fmt.Errorf("listing depots: %w", err)
			}
			defer rows.Close()
			for rows.Next() {
				var id uuid.UUID
				var name, typeText string
				if err := rows.Scan(&id, &name, &typeText); err != nil {
					return fmt.Errorf("scanning depot: %w", err)
				}
				out = append(out, depotJSON{ID: id.String(), Name: name, Type: typeText})
			}
			return rows.Err()
		})
		if !ok {
			return
		}
		writeJSON(ctx, w, out)
	}
}

// listOperatingGroups is the unit form's group picker (FR-VEH-040,
// TYRE-109). Active groups only, since a group is retired by its flag
// (DR-014). A group is tenant-wide, as a depot is, so there is no depot
// narrowing.
func listOperatingGroups(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		out := []operatingGroupJSON{}
		ok := withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := require(a, auth.ViewFleet); err != nil {
				return err
			}
			rows, err := tx.Query(ctx, `SELECT id, name FROM app.operating_group WHERE active ORDER BY name`)
			if err != nil {
				return fmt.Errorf("listing operating groups: %w", err)
			}
			defer rows.Close()
			for rows.Next() {
				var id uuid.UUID
				var name string
				if err := rows.Scan(&id, &name); err != nil {
					return fmt.Errorf("scanning operating group: %w", err)
				}
				out = append(out, operatingGroupJSON{ID: id.String(), Name: name})
			}
			return rows.Err()
		})
		if !ok {
			return
		}
		writeJSON(ctx, w, out)
	}
}

// patchUnitRequest is the descriptive edit (D5). Every field is a pointer:
// absence means "leave the column alone", which is what lets a form submit
// only what changed. The two nullable ids also take "" to clear.
// configuration_id and unit_kind are deliberately not fields here;
// decodeJSONStrict refuses any spelling of either, which is what keeps TY008
// unreachable from the API (D5).
type patchUnitRequest struct {
	FleetNumber      *string `json:"fleetNumber"`
	Registration     *string `json:"registration"`
	Description      *string `json:"description"`
	BodyType         *string `json:"bodyType"`
	UnitDescriptor   *string `json:"unitDescriptor"`
	HomeDepotID      *string `json:"homeDepotId"`
	OperatingGroupID *string `json:"operatingGroupId"`
	// FR-VEH-041, U6: nil leaves the unit's tags alone, an empty array clears
	// them. A plain []string could not tell those two apart.
	Tags *[]string `json:"tags"`
}

// patchUnitArgs is the validated request. The two ids are carried as text
// rather than *uuid.UUID because one parameter has to express three states,
// unchanged, cleared and set, and NULL is already taken by "unchanged".
type patchUnitArgs struct {
	fleetNumber, registration, description, bodyType, unitDescriptor *string
	homeDepotID, operatingGroupID                                    *string
	tags                                                             *[]string
}

func (b patchUnitRequest) validate() (patchUnitArgs, error) {
	var a patchUnitArgs

	// fleet_number is NOT NULL (000001), so a blank one is asking for
	// something the column cannot hold; answering "unchanged" would hide that
	// from whoever typed it. The other four text fields take text()'s
	// reading, where blank is absence. D5 gives them no clear.
	if b.FleetNumber != nil {
		fleetNumber := strings.TrimSpace(*b.FleetNumber)
		if fleetNumber == "" {
			return a, invalid("fleetNumber", "may not be blank")
		}
		if len(fleetNumber) > maxTextLen {
			return a, invalid("fleetNumber", "is too long")
		}
		a.fleetNumber = &fleetNumber
	}

	var err error
	if a.registration, err = text("registration", b.Registration); err != nil {
		return a, err
	}
	if a.description, err = text("description", b.Description); err != nil {
		return a, err
	}
	if a.bodyType, err = text("bodyType", b.BodyType); err != nil {
		return a, err
	}
	if a.unitDescriptor, err = text("unitDescriptor", b.UnitDescriptor); err != nil {
		return a, err
	}
	if a.homeDepotID, err = optionalIDOrClear("homeDepotId", b.HomeDepotID); err != nil {
		return a, err
	}
	if a.operatingGroupID, err = optionalIDOrClear("operatingGroupId", b.OperatingGroupID); err != nil {
		return a, err
	}
	if b.Tags != nil {
		tags, err := cleanTags(*b.Tags)
		if err != nil {
			return a, err
		}
		a.tags = &tags
	}
	return a, nil
}

// patchUnit is FR-VEH-041's descriptive edit (D5, ADR-0013 decision 1): a
// plain UPDATE, because no rule governs these columns. The UPDATE always
// runs, even naming no column, because it doubles as the existence check
// (RLS makes "no such unit" and "another tenant's" the same 404, ADR-0011)
// and its row lock serialises a concurrent tag replacement. See
// docs/architecture.md's unit-write section for the audit-log interaction
// and the scope-vs-read-back asymmetry.
func patchUnit(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		vehicleID, ok := pathID(w, r, "vehicleID")
		if !ok {
			return
		}
		var body patchUnitRequest
		if !decodeJSONStrict(w, r, &body) {
			return
		}
		args, err := body.validate()
		if refuseInvalid(w, r, err) {
			return
		}

		var out unitJSON
		ok = withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := require(a, auth.ManageAssets); err != nil {
				return err
			}
			// TYRE-222 rule 1: moving a unit between depots is a tenant-scope
			// act. Composed rather than raised through require(), since
			// msgForbidden's fixed sentence would name the wrong thing
			// (admin.go's createVehicle carries the full reasoning).
			if a.Scope() != auth.ScopeTenant && body.HomeDepotID != nil {
				return refusalError{refusal{
					status:  http.StatusForbidden,
					code:    codeForbidden,
					message: "a unit's home depot is changed by someone who manages the whole fleet",
				}}
			}
			// COALESCE for the text columns: a nil parameter leaves the column
			// alone. The two ids cannot use it, because NULL is a value they
			// may legitimately be set to and COALESCE would read that as
			// "unchanged", hence the three-way CASE.
			tag, err := tx.Exec(ctx, `
				UPDATE app.vehicle SET
				       fleet_number       = COALESCE($2::text, fleet_number),
				       registration       = COALESCE($3::text, registration),
				       description        = COALESCE($4::text, description),
				       body_type          = COALESCE($5::text, body_type),
				       unit_descriptor    = COALESCE($6::text, unit_descriptor),
				       home_depot_id      = CASE WHEN $7::text IS NULL THEN home_depot_id
				                                 WHEN $7::text = ''     THEN NULL
				                                 ELSE $7::uuid END,
				       operating_group_id = CASE WHEN $8::text IS NULL THEN operating_group_id
				                                 WHEN $8::text = ''     THEN NULL
				                                 ELSE $8::uuid END
				 WHERE id = $1
				   AND EXISTS (SELECT 1 FROM `+unitSource(a)+` s WHERE s.id = app.vehicle.id)`,
				vehicleID, args.fleetNumber, args.registration, args.description, args.bodyType,
				args.unitDescriptor, args.homeDepotID, args.operatingGroupID)
			if err != nil {
				return fmt.Errorf("editing unit %s: %w", vehicleID, err)
			}
			if tag.RowsAffected() == 0 {
				return refusalError{refusal{
					status:  http.StatusNotFound,
					code:    codeNotFound,
					message: "no such unit in this fleet",
				}}
			}
			if args.tags != nil {
				if err := replaceUnitTags(ctx, tx, vehicleID, *args.tags); err != nil {
					return err
				}
			}
			out, err = unitByID(ctx, tx, "app.vehicle", vehicleID)
			if err != nil {
				return fmt.Errorf("reading back unit %s: %w", vehicleID, err)
			}
			return nil
		})
		if !ok {
			return
		}
		writeJSON(ctx, w, out)
	}
}

// replaceUnitTags writes only the difference, so each link added or removed
// is one audit entry under the unit (ADR-0014). It may delete a link but
// never a tag name, because 000035 grants the map's DELETE alone (FR-VEH-041,
// U6).
func replaceUnitTags(ctx context.Context, tx pgx.Tx, vehicleID uuid.UUID, tags []string) error {
	if _, err := tx.Exec(ctx,
		`INSERT INTO app.vehicle_tag (tenant_id, name)
		 SELECT app.current_tenant_id(), n FROM unnest($1::text[]) n ORDER BY n
		 ON CONFLICT (tenant_id, name) DO NOTHING`, tags); err != nil {
		return fmt.Errorf("creating tag names for unit %s: %w", vehicleID, err)
	}
	rows, err := tx.Query(ctx, `SELECT id FROM app.vehicle_tag WHERE name = ANY($1)`, tags)
	if err != nil {
		return fmt.Errorf("resolving tag names for unit %s: %w", vehicleID, err)
	}
	// Never nil: pgx sends a nil slice as NULL, and tag_id <> ALL (NULL) is
	// NULL for every row, so clearing the set would delete nothing.
	tagIDs, err := pgx.AppendRows(make([]uuid.UUID, 0, len(tags)), rows, pgx.RowTo[uuid.UUID])
	if err != nil {
		return fmt.Errorf("reading tag ids for unit %s: %w", vehicleID, err)
	}
	if _, err := tx.Exec(ctx,
		`DELETE FROM app.vehicle_tag_map
		  WHERE vehicle_id = $1 AND tag_id <> ALL ($2::uuid[])`, vehicleID, tagIDs); err != nil {
		return fmt.Errorf("removing tags from unit %s: %w", vehicleID, err)
	}
	if _, err := tx.Exec(ctx,
		`INSERT INTO app.vehicle_tag_map (tenant_id, vehicle_id, tag_id)
		 SELECT app.current_tenant_id(), $1, t.id FROM unnest($2::uuid[]) AS t(id)
		 ON CONFLICT DO NOTHING`, vehicleID, tagIDs); err != nil {
		return fmt.Errorf("tagging unit %s: %w", vehicleID, err)
	}
	return nil
}

// setUnitStatusRequest is app.set_vehicle_status's body. Reason is *string so
// an absent one reaches the function's own DEFAULT NULL: a disposal is the
// transition that requires it, and which transitions require what is
// FR-VEH-005's rule, held in the function and not restated here.
type setUnitStatusRequest struct {
	Status string  `json:"status"`
	Reason *string `json:"reason"`
}

// setUnitStatus is FR-VEH-005/FR-VEH-006's write. Status is not a PATCH
// column because rules govern the move: DISPOSED is terminal, a disposal
// needs an empty unit (INV-2) and a stated reason, and a no-op must write no
// audit row claiming a change that did not happen. All of that is
// app.set_vehicle_status's (000035).
func setUnitStatus(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		vehicleID, ok := pathID(w, r, "vehicleID")
		if !ok {
			return
		}
		var body setUnitStatusRequest
		if !decodeJSON(w, r, &body) {
			return
		}
		status, err := requiredText("status", body.Status)
		if refuseInvalid(w, r, err) {
			return
		}
		// Capped (maxTextLen) although app.set_vehicle_status stores no
		// reason today: the bound is on the request, not on what the function
		// keeps.
		reason, err := text("reason", body.Reason)
		if refuseInvalid(w, r, err) {
			return
		}

		ok = withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := require(a, auth.ManageAssets); err != nil {
				return err
			}
			// Depot scope for the write (FR-AUT-008, TYRE-162); fitments.go's
			// fitTyre carries why it locks. FOR UPDATE here, not FOR SHARE,
			// because the transition runs inside app.set_vehicle_status as
			// its own statement.
			if a.Scope() != auth.ScopeTenant {
				var locked uuid.UUID
				err := tx.QueryRow(ctx,
					`SELECT v.id FROM app.vehicle v
					  WHERE v.id = $1
					    AND EXISTS (SELECT 1 FROM `+unitSource(a)+` s WHERE s.id = v.id)
					  FOR UPDATE OF v`, vehicleID).Scan(&locked)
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
			// TY012 and TY016 arrive via refusalForPgError with their messages
			// intact; each names the rule that refused the transition, which
			// is the whole reason those messages are written in SQL.
			if _, err := tx.Exec(ctx,
				`SELECT app.set_vehicle_status($1, $2::app.vehicle_status, $3)`,
				vehicleID, status, reason); err != nil {
				return fmt.Errorf("setting the status of unit %s: %w", vehicleID, err)
			}
			return nil
		})
		if !ok {
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}

type vehicleJSON struct {
	ID           string  `json:"id"`
	FleetNumber  string  `json:"fleetNumber"`
	Registration *string `json:"registration"`
}

// fleetUnitJSON is the create's answer and the base of the management
// list's row: the shared three fields plus the two the Rigs form filters on
// (unit kind, status). The driver's list keeps vehicleJSON, because its
// source view projects neither and a driver picking a unit to inspect needs
// neither.
type fleetUnitJSON struct {
	vehicleJSON
	UnitKind *string `json:"unitKind"`
	Status   string  `json:"status"`
}

// unitListRowJSON is GET /api/vehicles' row: fleetUnitJSON with the unit's
// tyres fitted, both nil for a unit app.v_unit_tyres_fitted does not count
// (FR-TYR-034, TYRE-286).
type unitListRowJSON struct {
	fleetUnitJSON
	TyresFitted       *int64 `json:"tyresFitted"`
	PositionsExpected *int64 `json:"positionsExpected"`
}

// unitSource is the one place a fleet handler chooses its relation for a
// unit, by auth.Actor.Scope and never by role name (ADR-0006):
// app.v_depot_vehicle is the default, app.vehicle the ScopeTenant exception.
// A role added later without a scope entry lands on the narrow default
// (FR-AUT-006, FR-AUT-007, FR-AUT-008, TYRE-162, TYRE-226). See
// docs/architecture.md for the full list of callers.
func unitSource(a auth.Actor) string {
	if a.Scope() == auth.ScopeTenant {
		return `app.vehicle`
	}
	return `app.v_depot_vehicle`
}

// lockUnitInScope is depot scope for a write on one unit (FR-AUT-008,
// TYRE-226): a unit outside the actor's depots answers 404 notFound, never
// 403 (ADR-0011), and an in-scope unit is held FOR SHARE so the scope
// authorised is the scope the write lands in; fitTyre (fitments.go) carries
// why it is a share lock. A ScopeTenant actor reaches every unit, so it
// takes no lock and meets the write's own refusal for an invisible id.
func lockUnitInScope(ctx context.Context, tx pgx.Tx, a auth.Actor, vehicleID uuid.UUID, notFound string) error {
	if a.Scope() == auth.ScopeTenant {
		return nil
	}
	var locked uuid.UUID
	err := tx.QueryRow(ctx,
		`SELECT v.id FROM app.vehicle v
		  WHERE v.id = $1
		    AND EXISTS (SELECT 1 FROM `+unitSource(a)+` s WHERE s.id = v.id)
		  FOR SHARE OF v`, vehicleID).Scan(&locked)
	if errors.Is(err, pgx.ErrNoRows) {
		return refusalError{refusal{status: http.StatusNotFound, code: codeNotFound, message: notFound}}
	}
	if err != nil {
		return fmt.Errorf("resolving unit %s: %w", vehicleID, err)
	}
	return nil
}

// The rig lock order: a route that writes a rig locks its unit rows in id
// order, as app.create_combination_at takes them (000044), and only then
// the rig row, so two rig writes never take the same rows in opposite
// orders (40P01). Three known departures: app.rotate_tyres (000039) takes its
// anchor unit, then the rig, then its other units; a capture's foreign keys
// take the addressed unit, then the rig, then each reading's unit; and a
// capture with an odometer takes its readings' tyres, then the unit row
// (000080), where a rotation or fitment takes the unit, then its tyres. The
// races they leave answer concurrent_change, 503 (refusal.go).

// checkUnitInScope is lockUnitInScope's predicate with no lock, for a write
// whose function takes its own unit locks in id order (the rig lock order,
// above), where a lock taken here first would invert that order and risk
// 40P01. Such a write checks before it runs and again after, under its own
// locks.
func checkUnitInScope(ctx context.Context, tx pgx.Tx, a auth.Actor, vehicleID uuid.UUID, notFound string) error {
	in, err := unitInScope(ctx, tx, a, vehicleID)
	if err != nil {
		return err
	}
	if !in {
		return refusalError{refusal{status: http.StatusNotFound, code: codeNotFound, message: notFound}}
	}
	return nil
}

func unitInScope(ctx context.Context, tx pgx.Tx, a auth.Actor, vehicleID uuid.UUID) (bool, error) {
	var in bool
	if err := tx.QueryRow(ctx,
		`SELECT EXISTS (SELECT 1 FROM `+unitSource(a)+` s WHERE s.id = $1)`, vehicleID).Scan(&in); err != nil {
		return false, fmt.Errorf("resolving unit %s: %w", vehicleID, err)
	}
	return in, nil
}

// listVehicles is the management fleet list. A DRIVER does not hold ViewFleet
// and is refused here rather than filtered. FR-AUT-005 is about what they
// may ask for, not only about what comes back. Their route is /api/my/vehicles.
//
// The source relation is unitSource's choice.
func listVehicles(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		// Initialised, not nil. See listAxleConfigurations (admin.go).
		units := []unitListRowJSON{}
		ok := withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := require(a, auth.ViewFleet); err != nil {
				return err
			}
			source := unitSource(a)
			rows, err := tx.Query(ctx,
				`SELECT v.id, v.fleet_number, v.registration, v.unit_kind::text, v.status::text,
				        t.tyres_fitted, t.positions_expected
				   FROM `+source+` v
				   LEFT JOIN app.v_unit_tyres_fitted t ON t.vehicle_id = v.id
				  ORDER BY v.fleet_number`)
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
				var u unitListRowJSON
				if err := rows.Scan(&u.ID, &u.FleetNumber, &u.Registration, &u.UnitKind, &u.Status,
					&u.TyresFitted, &u.PositionsExpected); err != nil {
					return err
				}
				units = append(units, u)
			}
			return rows.Err()
		})
		if !ok {
			return
		}
		writeJSON(ctx, w, units)
	}
}

// listMyVehicles is the driver's own list, through the single predicate that
// defines the units they hold now, their trip's and their nominations'
// (FR-AUT-005 as amended, app.v_driver_vehicle). A driver on no trip and
// nominated for nothing gets an empty list: asking is legitimate, and the
// answer is legitimately nothing.
func listMyVehicles(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		vehicles := []vehicleJSON{}
		ok := withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := require(a, auth.CaptureInspection); err != nil {
				return err
			}
			var err error
			vehicles, err = scanVehicles(ctx, tx,
				`SELECT DISTINCT vehicle_id, fleet_number, registration
				   FROM app.v_driver_vehicle ORDER BY fleet_number`)
			return err
		})
		if !ok {
			return
		}
		writeJSON(ctx, w, vehicles)
	}
}

func scanVehicles(ctx context.Context, tx pgx.Tx, query string) ([]vehicleJSON, error) {
	rows, err := tx.Query(ctx, query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	vehicles := []vehicleJSON{}
	for rows.Next() {
		var v vehicleJSON
		if err := rows.Scan(&v.ID, &v.FleetNumber, &v.Registration); err != nil {
			return nil, err
		}
		vehicles = append(vehicles, v)
	}
	return vehicles, rows.Err()
}
