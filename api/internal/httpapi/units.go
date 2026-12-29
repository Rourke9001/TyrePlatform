package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/store"
)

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
	// READING, or AUDIT for a tread measured outside an inspection, such as at
	// fitting.
	LastTreadSource  *string          `json:"lastTreadSource"`
	LastTreadAgeDays *int             `json:"lastTreadAgeDays"`
	LastReading      *lastReadingJSON `json:"lastReading"`
}

type lastReadingJSON struct {
	InspectionID     uuid.UUID       `json:"inspectionId"`
	ReadingID        uuid.UUID       `json:"readingId"`
	SubmittedAt      string          `json:"submittedAt"`
	Severity         *string         `json:"severity"`
	Findings         json.RawMessage `json:"findings"`
	TreadsMm         []float64       `json:"treadsMm"`
	TreadAnatomy     []string        `json:"treadAnatomy"`
	OrientationKnown *bool           `json:"orientationKnown"`
	GoverningIndex   *int            `json:"governingIndex"`
}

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

type unitJSON struct {
	ID                  string               `json:"id"`
	FleetNumber         string               `json:"fleetNumber"`
	Registration        *string              `json:"registration"`
	Description         *string              `json:"description"`
	BodyType            *string              `json:"bodyType"`
	UnitDescriptor      *string              `json:"unitDescriptor"`
	UnitKind            string               `json:"unitKind"`
	Status              string               `json:"status"`
	ConfigurationID     string               `json:"configurationId"`
	ConfigurationName   string               `json:"configurationName"`
	HomeDepotID         *string              `json:"homeDepotId"`
	HomeDepotName       *string              `json:"homeDepotName"`
	OperatingGroupID    *string              `json:"operatingGroupId"`
	OperatingGroupName  *string              `json:"operatingGroupName"`
	TyresFitted         *int64               `json:"tyresFitted"`
	PositionsExpected   *int64               `json:"positionsExpected"`
	Tags                []string             `json:"tags"`
	HasHistory          bool                 `json:"hasHistory"`
	RemovalReasons      []string             `json:"removalReasons"`
	RemovalReasonLabels map[string]string    `json:"removalReasonLabels"`
	HasOdometer         bool                 `json:"hasOdometer"`
	LatestOdometer      *odometerReadingJSON `json:"latestOdometer"`
	Positions           []unitPositionJSON   `json:"positions"`
}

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
	FittedAgeDays    int     `json:"fittedAgeDays"`
	RemovedAgeDays   *int    `json:"removedAgeDays"`
}

type fleetFitmentJSON struct {
	FitmentID    string `json:"fitmentId"`
	VehicleID    string `json:"vehicleId"`
	FleetNumber  string `json:"fleetNumber"`
	PositionCode string `json:"positionCode"`
	TyreID       string `json:"tyreId"`
	DisplayCode  string `json:"displayCode"`
	FittedAt     string `json:"fittedAt"`
	DaysFitted   int    `json:"daysFitted"`
	Sequence     int    `json:"sequence"`
}

func unitByID(ctx context.Context, tx pgx.Tx, source string, id uuid.UUID) (unitJSON, error) {
	var u unitJSON
	var vehID, configID uuid.UUID
	var homeDepotID, operatingGroupID *uuid.UUID
	var odoDay, odoSource *string
	var odoKm *int64

	err := tx.QueryRow(ctx, `
		SELECT v.id, v.fleet_number, v.registration, v.description, v.body_type, v.unit_descriptor,
		       v.unit_kind::text, v.status::text, v.configuration_id, ac.name,
		       v.home_depot_id, d.name, v.operating_group_id, og.name, t.tyres_fitted, t.positions_expected,
		       app.unit_has_history(v.id), app.unit_has_odometer(v.unit_kind),
		       o.reading_date::text, o.odometer_km, o.source::text
		  FROM `+source+` v
		  JOIN app.axle_configuration ac ON ac.id = v.configuration_id
		  LEFT JOIN app.depot d ON d.id = v.home_depot_id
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
			&homeDepotID, &u.HomeDepotName, &operatingGroupID, &u.OperatingGroupName, &u.TyresFitted, &u.PositionsExpected, &u.HasHistory, &u.HasOdometer,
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
	default:
		return unitJSON{}, fmt.Errorf("loading removal reasons: %w", err)
	}
	u.RemovalReasonLabels, err = loadRemovalReasonLabels(ctx, tx)
	if err != nil {
		return unitJSON{}, err
	}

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
		       lr.inspection_id, lr.reading_id, lr.submitted_at, lr.severity::text, lr.findings,
		       COALESCE(ir.measurements::float8[], '{}'), COALESCE(ir.anatomy::text[], '{}'),
		       ir.orientation_known, ir.governing_ordinal - 1
		  FROM app.vehicle v
		  JOIN app.position p ON p.configuration_id = v.configuration_id
		  LEFT JOIN app.fitment f ON f.position_id = p.id AND f.vehicle_id = v.id AND f.removed_at IS NULL
		  LEFT JOIN app.tyre t ON t.id = f.tyre_id
		  LEFT JOIN app.tyre_size s ON s.id = t.size_id
		  -- Without OFFSET 0, Postgres can judge the whole fleet again for each wheel.
		  LEFT JOIN LATERAL (SELECT * FROM app.v_wheel_now w WHERE w.fitment_id = f.id OFFSET 0) lr ON true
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
			submittedAt                               *time.Time
			severity                                  *string
			findings                                  json.RawMessage
			treadsMm                                  []float64
			treadAnatomy                              []string
			orientationKnown                          *bool
			governingIndex                            *int
		)
		if err := prows.Scan(&posID, &code, &sequence, &axleNumber, &axleClass, &side, &slot, &isSpare,
			&fitmentID, &tyreID, &displayCode, &fittedAt, &fittedOdometer, &fittedTreadMm,
			&mountOrientation, &tyreStatus, &retreadCount, &sizeName, &lastTreadMm, &lastTreadSource,
			&lastTreadAgeDays, &inspectionID, &readingID, &submittedAt, &severity, &findings, &treadsMm,
			&treadAnatomy, &orientationKnown, &governingIndex); err != nil {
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
					SubmittedAt:      instant(*submittedAt),
					Severity:         severity,
					Findings:         findings,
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
	default:
		return nil, fmt.Errorf("loading removal reason labels: %w", err)
	}
	return labels, nil
}

func getUnit(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		vehicleID, ok := pathID(w, r, "vehicleID")
		if !ok {
			return
		}
		var body unitJSON
		ok = withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.ViewFleet); err != nil {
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

func listUnitFitments(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		vehicleID, ok := pathID(w, r, "vehicleID")
		if !ok {
			return
		}
		out := []fitmentHistoryJSON{}
		ok = withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.ViewFleet); err != nil {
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
			if err := requireCapability(a, auth.ViewFleet); err != nil {
				return err
			}
			rows, err := tx.Query(ctx, `
				SELECT f.id, f.vehicle_id, v.fleet_number, p.code, f.tyre_id, t.display_code, f.fitted_at,
				       app.tenant_days_since(f.fitted_at), p.sequence
				  FROM app.fitment f
				  JOIN app.vehicle v  ON v.id = f.vehicle_id
				  JOIN app.position p ON p.id = f.position_id
				  JOIN app.tyre t     ON t.id = f.tyre_id
				 WHERE f.removed_at IS NULL
				 ORDER BY `+byFleetNumber("v.fleet_number")+`, p.sequence`)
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

type unitDetails struct {
	FleetNumber      *string   `json:"fleetNumber"`
	Registration     *string   `json:"registration"`
	Description      *string   `json:"description"`
	BodyType         *string   `json:"bodyType"`
	UnitDescriptor   *string   `json:"unitDescriptor"`
	HomeDepotID      *string   `json:"homeDepotId"`
	OperatingGroupID *string   `json:"operatingGroupId"`
	Tags             *[]string `json:"tags"`
}

type unitText struct {
	field string
	value *string
}

func (d unitDetails) texts() [maxUnitTexts]unitText {
	return [maxUnitTexts]unitText{
		{"fleetNumber", d.FleetNumber},
		{"registration", d.Registration},
		{"description", d.Description},
		{"bodyType", d.BodyType},
		{"unitDescriptor", d.UnitDescriptor},
		{"homeDepotId", d.HomeDepotID},
		{"operatingGroupId", d.OperatingGroupID},
	}
}

type patchUnitRequest struct {
	unitDetails
	Seen unitDetails `json:"seen"`
}

func (b patchUnitRequest) saysWhatItReplaces() bool {
	seen := b.Seen.texts()
	for i, sent := range b.texts() {
		if sent.value != nil && seen[i].value == nil {
			return false
		}
	}
	return b.Tags == nil || b.Seen.Tags != nil
}

func (b patchUnitRequest) validate() (unitDetails, error) {
	var d unitDetails

	if b.FleetNumber != nil {
		fleetNumber := strings.TrimSpace(*b.FleetNumber)
		if fleetNumber == "" {
			return d, invalid("fleetNumber", "may not be blank")
		}
		if tooLong(fleetNumber) {
			return d, invalid("fleetNumber", "is too long")
		}
		d.FleetNumber = &fleetNumber
	}

	var err error
	if d.Registration, err = textOrClear("registration", b.Registration); err != nil {
		return d, err
	}
	if d.Description, err = textOrClear("description", b.Description); err != nil {
		return d, err
	}
	if d.BodyType, err = textOrClear("bodyType", b.BodyType); err != nil {
		return d, err
	}
	if d.UnitDescriptor, err = textOrClear("unitDescriptor", b.UnitDescriptor); err != nil {
		return d, err
	}
	if d.HomeDepotID, err = idOrClear("homeDepotId", b.HomeDepotID); err != nil {
		return d, err
	}
	if d.OperatingGroupID, err = idOrClear("operatingGroupId", b.OperatingGroupID); err != nil {
		return d, err
	}
	if b.Tags != nil {
		tags, err := cleanTags(*b.Tags)
		if err != nil {
			return d, err
		}
		d.Tags = &tags
	}
	return d, nil
}

func changedSince(seen, now, sent unitDetails) []string {
	var changed []string
	was, is := seen.texts(), now.texts()
	for i, edit := range sent.texts() {
		if edit.value == nil {
			continue
		}
		held := strings.TrimSpace(*is[i].value)
		if held != *edit.value && held != strings.TrimSpace(*was[i].value) {
			changed = append(changed, edit.field)
		}
	}
	return changed
}

func mergeTags(seen, now, sent []string) []string {
	merged := slices.DeleteFunc(slices.Clone(now), func(tag string) bool {
		return slices.Contains(seen, tag) && !slices.Contains(sent, tag)
	})
	for _, tag := range sent {
		if !slices.Contains(seen, tag) && !slices.Contains(merged, tag) {
			merged = append(merged, tag)
		}
	}
	return merged
}

// The lock comes first and alone, so that the read after it sees what a change
// that held the unit has written.
func lockUnitDetails(ctx context.Context, tx pgx.Tx, a auth.Actor, vehicleID uuid.UUID) (unitDetails, error) {
	var now unitDetails
	if err := lockReachableUnit(ctx, tx, a, vehicleID, lockForUpdate, "no such unit in this fleet"); err != nil {
		return now, err
	}
	err := tx.QueryRow(ctx, `
		SELECT v.fleet_number, COALESCE(v.registration, ''), COALESCE(v.description, ''),
		       COALESCE(v.body_type, ''), COALESCE(v.unit_descriptor, ''),
		       COALESCE(v.home_depot_id::text, ''), COALESCE(v.operating_group_id::text, ''),
		       ARRAY(SELECT vt.name FROM app.vehicle_tag_map vtm
		               JOIN app.vehicle_tag vt ON vt.id = vtm.tag_id
		              WHERE vtm.vehicle_id = v.id)
		  FROM app.vehicle v
		 WHERE v.id = $1`, vehicleID).
		Scan(&now.FleetNumber, &now.Registration, &now.Description, &now.BodyType, &now.UnitDescriptor,
			&now.HomeDepotID, &now.OperatingGroupID, &now.Tags)
	if err != nil {
		return now, fmt.Errorf("reading what unit %s holds: %w", vehicleID, err)
	}
	return now, nil
}

type unitChangedJSON struct {
	Changed []string `json:"changed"`
	Unit    unitJSON `json:"unit"`
}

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
		if !body.saysWhatItReplaces() {
			writeError(ctx, w, http.StatusUnprocessableEntity, codeInvalidSubmission, msgPageBeforeUpdate)
			return
		}
		sent, err := body.validate()
		if refuseInvalid(w, r, err) {
			return
		}

		var out unitJSON
		var changed []string
		ok = withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.ManageAssets); err != nil {
				return err
			}
			if a.Scope() != auth.ScopeTenant && sent.HomeDepotID != nil {
				return refusalError{refusal{
					status:  http.StatusForbidden,
					code:    codeForbidden,
					message: "a unit's home depot is changed by someone who manages the whole fleet",
				}}
			}
			now, err := lockUnitDetails(ctx, tx, a, vehicleID)
			if err != nil {
				return err
			}
			changed = changedSince(body.Seen, now, sent)
			if len(changed) > 0 {
				out, err = unitByID(ctx, tx, "app.vehicle", vehicleID)
				return err
			}
			if sent.HomeDepotID != nil && *sent.HomeDepotID != *now.HomeDepotID {
				if err := refuseUnlessDepotOrStore(ctx, tx, *sent.HomeDepotID); err != nil {
					return err
				}
			}
			if sent.OperatingGroupID != nil && *sent.OperatingGroupID != *now.OperatingGroupID {
				if err := refuseClosedGroup(ctx, tx, *sent.OperatingGroupID); err != nil {
					return err
				}
			}
			if _, err := tx.Exec(ctx, `
				UPDATE app.vehicle SET
				       fleet_number       = COALESCE($2::text, fleet_number),
				       registration       = CASE WHEN $3::text IS NULL THEN registration
				                                 ELSE NULLIF($3::text, '') END,
				       description        = CASE WHEN $4::text IS NULL THEN description
				                                 ELSE NULLIF($4::text, '') END,
				       body_type          = CASE WHEN $5::text IS NULL THEN body_type
				                                 ELSE NULLIF($5::text, '') END,
				       unit_descriptor    = CASE WHEN $6::text IS NULL THEN unit_descriptor
				                                 ELSE NULLIF($6::text, '') END,
				       home_depot_id      = CASE WHEN $7::text IS NULL THEN home_depot_id
				                                 ELSE NULLIF($7::text, '')::uuid END,
				       operating_group_id = CASE WHEN $8::text IS NULL THEN operating_group_id
				                                 ELSE NULLIF($8::text, '')::uuid END
				 WHERE id = $1`,
				vehicleID, sent.FleetNumber, sent.Registration, sent.Description, sent.BodyType,
				sent.UnitDescriptor, sent.HomeDepotID, sent.OperatingGroupID); err != nil {
				return fmt.Errorf("editing unit %s: %w", vehicleID, err)
			}
			if sent.Tags != nil {
				tags := mergeTags(*body.Seen.Tags, *now.Tags, *sent.Tags)
				if len(tags) > maxUnitTags {
					return refusalError{refusal{
						status:  http.StatusUnprocessableEntity,
						code:    codeInvalidSubmission,
						message: errTooManyTags.Error(),
					}}
				}
				if err := replaceUnitTags(ctx, tx, vehicleID, tags); err != nil {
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
		if len(changed) > 0 {
			writeErrorDetail(ctx, w, http.StatusConflict, codeUnitChanged, msgUnitChanged,
				unitChangedJSON{Changed: changed, Unit: out})
			return
		}
		writeJSON(ctx, w, out)
	}
}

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

type setUnitStatusRequest struct {
	Status string  `json:"status"`
	Reason *string `json:"reason"`
}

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
		reason, err := text("reason", body.Reason)
		if refuseInvalid(w, r, err) {
			return
		}

		ok = withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.ManageAssets); err != nil {
				return err
			}
			// FOR UPDATE, because app.set_vehicle_status takes that lock on this
			// row next. Two requests that both upgraded a shared lock would
			// deadlock.
			if a.Scope() != auth.ScopeTenant {
				if err := lockReachableUnit(ctx, tx, a, vehicleID, lockForUpdate, "no such unit in this fleet"); err != nil {
					return err
				}
			}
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

type fleetUnitJSON struct {
	vehicleJSON
	UnitKind string `json:"unitKind"`
	Status   string `json:"status"`
}

type unitListRowJSON struct {
	fleetUnitJSON
	TyresFitted       *int64 `json:"tyresFitted"`
	PositionsExpected *int64 `json:"positionsExpected"`
}

func listVehicles(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		units := []unitListRowJSON{}
		ok := withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.ViewFleet); err != nil {
				return err
			}
			source := unitSource(a)
			rows, err := tx.Query(ctx,
				`SELECT v.id, v.fleet_number, v.registration, v.unit_kind::text, v.status::text,
				        t.tyres_fitted, t.positions_expected
				   FROM `+source+` v
				   LEFT JOIN app.v_unit_tyres_fitted t ON t.vehicle_id = v.id
				  ORDER BY `+byFleetNumber("v.fleet_number"))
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

func listMyVehicles(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		vehicles := []vehicleJSON{}
		ok := withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.CaptureInspection); err != nil {
				return err
			}
			var err error
			vehicles, err = scanVehicles(ctx, tx,
				`SELECT vehicle_id, fleet_number, registration
				   FROM app.v_driver_vehicle ORDER BY `+byFleetNumber("fleet_number"))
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
