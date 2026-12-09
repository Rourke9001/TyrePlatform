// One tyre's history (TYRE-287, spec section 2): app.v_tyre_history relayed
// newest first in the view's own order, beside the tyre's identity. The read
// computes nothing (api/CLAUDE.md, Analytics reads). Its gate and its
// tenant-wide scope are the register's (listTyres, tyres.go).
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

// tyreHistoryJSON is the wire shape; web/src/api/tyres.ts's
// TyreHistoryRecord mirrors it.
type tyreHistoryJSON struct {
	Tyre                tyreHistoryTyreJSON    `json:"tyre"`
	MoneyVisible        bool                   `json:"moneyVisible"`
	RemovalReasonLabels map[string]string      `json:"removalReasonLabels"`
	Entries             []tyreHistoryEntryJSON `json:"entries"`
}

type tyreHistoryTyreJSON struct {
	ID           string  `json:"id"`
	DisplayCode  string  `json:"displayCode"`
	SizeName     *string `json:"sizeName"`
	BrandName    *string `json:"brandName"`
	PatternName  *string `json:"patternName"`
	State        string  `json:"state"`
	Status       string  `json:"status"`
	RetreadCount int     `json:"retreadCount"`
}

// tyreHistoryEntryJSON is one flat entry: a fact the kind does not carry is
// null, a list is [] and a flag false. Money is a string (api/CLAUDE.md).
type tyreHistoryEntryJSON struct {
	EntryID             string    `json:"entryId"`
	Kind                string    `json:"kind"`
	OccurredAt          string    `json:"occurredAt"`
	RecordedAt          string    `json:"recordedAt"`
	RecordedBy          *string   `json:"recordedBy"`
	DepotName           *string   `json:"depotName"`
	FromDepotName       *string   `json:"fromDepotName"`
	InvoiceNumber       *string   `json:"invoiceNumber"`
	DisplayCode         *string   `json:"displayCode"`
	Marked              bool      `json:"marked"`
	FleetNumber         *string   `json:"fleetNumber"`
	PositionCode        *string   `json:"positionCode"`
	FromFleetNumber     *string   `json:"fromFleetNumber"`
	FromPositionCode    *string   `json:"fromPositionCode"`
	TreadMm             *float64  `json:"treadMm"`
	OdometerKm          *int64    `json:"odometerKm"`
	DistanceKm          *int64    `json:"distanceKm"`
	DistanceSource      *string   `json:"distanceSource"`
	MountOrientation    *string   `json:"mountOrientation"`
	RemovalReason       *string   `json:"removalReason"`
	Reason              *string   `json:"reason"`
	BackdateReason      *string   `json:"backdateReason"`
	ReportReference     *string   `json:"reportReference"`
	RetreadCost         *string   `json:"retreadCost"`
	CasingValue         *string   `json:"casingValue"`
	TurnaroundDays      *int      `json:"turnaroundDays"`
	PreviousPatternName *string   `json:"previousPatternName"`
	PatternName         *string   `json:"patternName"`
	RetreadCount        *int      `json:"retreadCount"`
	CasingRejected      bool      `json:"casingRejected"`
	Proceeds            *string   `json:"proceeds"`
	InspectionID        *string   `json:"inspectionId"`
	InspectionState     *string   `json:"inspectionState"`
	TreadsMm            []float64 `json:"treadsMm"`
	TreadAnatomy        []string  `json:"treadAnatomy"`
	OrientationKnown    *bool     `json:"orientationKnown"`
	PressureKpa         *int      `json:"pressureKpa"`
	PressureBasis       *string   `json:"pressureBasis"`
	DamageFlag          bool      `json:"damageFlag"`
	DamageType          *string   `json:"damageType"`
	WearPattern         *string   `json:"wearPattern"`
	Note                *string   `json:"note"`
	VoidReason          *string   `json:"voidReason"`
	VoidedBy            *string   `json:"voidedBy"`
	VoidedAt            *string   `json:"voidedAt"`
	FitmentDiffers      bool      `json:"fitmentDiffers"`
}

var errNoSuchTyre = refusalError{refusal{status: http.StatusNotFound, code: codeNotFound,
	message: "no such tyre in this fleet"}}

// tyreHistoryResponseFor builds the whole response. Money leaves the server
// only for a holder of ViewValuation (FR-AUT-005a, NFR-SEC-006): without it
// each entry's three money fields go as null, and moneyVisible tells hidden
// from not recorded.
func tyreHistoryResponseFor(tyre tyreHistoryTyreJSON, labels map[string]string,
	entries []tyreHistoryEntryJSON, canSeeMoney bool) tyreHistoryJSON {
	out := tyreHistoryJSON{Tyre: tyre, MoneyVisible: canSeeMoney, RemovalReasonLabels: labels,
		Entries: make([]tyreHistoryEntryJSON, 0, len(entries))}
	if out.RemovalReasonLabels == nil {
		out.RemovalReasonLabels = map[string]string{}
	}
	for _, e := range entries {
		if !canSeeMoney {
			e.RetreadCost, e.CasingValue, e.Proceeds = nil, nil, nil
		}
		out.Entries = append(out.Entries, e)
	}
	return out
}

// tyreHistory answers 404 for a tyre the fleet does not hold before it reads
// the view, so an unknown tyre and one with nothing recorded differ
// (ADR-0011).
func tyreHistory(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		id, ok := pathID(w, r, "tyreID")
		if !ok {
			return
		}
		var out tyreHistoryJSON
		ok = withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := require(a, auth.ManageAssets); err != nil {
				return err
			}
			tyre, err := loadHistoryTyre(ctx, tx, id)
			if err != nil {
				return err
			}
			labels, err := loadRemovalReasonLabels(ctx, tx)
			if err != nil {
				return err
			}
			entries, err := loadTyreHistory(ctx, tx, id)
			if err != nil {
				return err
			}
			out = tyreHistoryResponseFor(tyre, labels, entries, a.Can(auth.ViewValuation))
			return nil
		})
		if !ok {
			return
		}
		writeJSON(ctx, w, out)
	}
}

func loadHistoryTyre(ctx context.Context, tx pgx.Tx, id uuid.UUID) (tyreHistoryTyreJSON, error) {
	var t tyreHistoryTyreJSON
	var tid uuid.UUID
	err := tx.QueryRow(ctx, `
		SELECT t.id, t.display_code, s.name, b.name, p.name, t.state::text, t.status::text, t.retread_count
		  FROM app.tyre t
		  LEFT JOIN app.tyre_size    s ON s.id = t.size_id
		  LEFT JOIN app.tyre_brand   b ON b.id = t.brand_id
		  LEFT JOIN app.tyre_pattern p ON p.id = t.pattern_id
		 WHERE t.id = $1`, id).Scan(&tid, &t.DisplayCode, &t.SizeName, &t.BrandName, &t.PatternName,
		&t.State, &t.Status, &t.RetreadCount)
	if errors.Is(err, pgx.ErrNoRows) {
		return t, errNoSuchTyre
	}
	if err != nil {
		return t, fmt.Errorf("reading tyre %s: %w", id, err)
	}
	t.ID = tid.String()
	return t, nil
}

func loadTyreHistory(ctx context.Context, tx pgx.Tx, id uuid.UUID) ([]tyreHistoryEntryJSON, error) {
	rows, err := tx.Query(ctx, `
		SELECT h.entry_id, h.kind, h.occurred_at, h.recorded_at, h.recorded_by_name, h.depot_name,
		       h.invoice_number, h.display_code, COALESCE(h.marked, false), h.fleet_number, h.position_code,
		       h.from_fleet_number, h.from_position_code, h.tread_mm::float8, h.odometer_km, h.distance_km,
		       h.distance_source::text, h.mount_orientation::text, h.removal_reason, h.reason,
		       h.backdate_reason, h.report_reference, h.retread_cost::text, h.casing_value::text,
		       h.turnaround_days, h.previous_pattern_name, h.pattern_name, h.retread_count,
		       COALESCE(h.casing_rejected, false), h.proceeds::text, h.inspection_id::text,
		       h.inspection_state::text, COALESCE(h.measurements::float8[], '{}'),
		       COALESCE(h.anatomy::text[], '{}'), h.orientation_known, h.pressure_kpa,
		       h.pressure_temperature::text, COALESCE(h.damage_flag, false), h.damage_type,
		       h.wear_pattern, h.note, h.void_reason, h.voided_by_name, h.voided_at,
		       COALESCE(h.fitment_differs, false), h.from_depot_name
		  FROM app.v_tyre_history h
		 WHERE h.tyre_id = $1
		 ORDER BY h.occurred_at DESC, h.recorded_at DESC, h.kind_rank DESC, h.entry_id DESC`, id)
	if err != nil {
		return nil, fmt.Errorf("reading tyre %s's history: %w", id, err)
	}
	defer rows.Close()
	entries := []tyreHistoryEntryJSON{}
	for rows.Next() {
		var e tyreHistoryEntryJSON
		var occurred, recorded time.Time
		var voided *time.Time
		if err := rows.Scan(&e.EntryID, &e.Kind, &occurred, &recorded, &e.RecordedBy, &e.DepotName,
			&e.InvoiceNumber, &e.DisplayCode, &e.Marked, &e.FleetNumber, &e.PositionCode,
			&e.FromFleetNumber, &e.FromPositionCode, &e.TreadMm, &e.OdometerKm, &e.DistanceKm,
			&e.DistanceSource, &e.MountOrientation, &e.RemovalReason, &e.Reason,
			&e.BackdateReason, &e.ReportReference, &e.RetreadCost, &e.CasingValue,
			&e.TurnaroundDays, &e.PreviousPatternName, &e.PatternName, &e.RetreadCount,
			&e.CasingRejected, &e.Proceeds, &e.InspectionID,
			&e.InspectionState, &e.TreadsMm,
			&e.TreadAnatomy, &e.OrientationKnown, &e.PressureKpa,
			&e.PressureBasis, &e.DamageFlag, &e.DamageType,
			&e.WearPattern, &e.Note, &e.VoidReason, &e.VoidedBy, &voided,
			&e.FitmentDiffers, &e.FromDepotName); err != nil {
			return nil, fmt.Errorf("scanning tyre %s's history: %w", id, err)
		}
		e.OccurredAt, e.RecordedAt, e.VoidedAt = instant(occurred), instant(recorded), instantOrNil(voided)
		entries = append(entries, e)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("reading tyre %s's history: %w", id, err)
	}
	return entries, nil
}
