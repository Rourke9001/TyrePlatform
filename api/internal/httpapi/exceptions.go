package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/store"
)

// GET /api/exceptions: the stored exception records the pass raises from
// app.v_exception, read through app.v_exception_record (TYRE-243 D7). Every
// row is judged at the sheet it was last seen on, not at now (U18), which is
// why the body says judgedAt SUBMITTED_AT and each row carries the threshold
// it was judged against. Open is the default: a record leaves it once it
// closes (U264 item 6).
type exceptionJSON struct {
	ID            uuid.UUID  `json:"id"`
	RuleCode      string     `json:"ruleCode"`
	RuleName      string     `json:"ruleName"`
	Severity      string     `json:"severity"`
	Urgent        bool       `json:"urgent"`
	State         string     `json:"state"`
	Open          bool       `json:"open"`
	SubjectType   string     `json:"subjectType"`
	SubjectID     uuid.UUID  `json:"subjectId"`
	VehicleID     uuid.UUID  `json:"vehicleId"`
	FleetNumber   string     `json:"fleetNumber"`
	UnitLabel     *string    `json:"unitLabel"`
	DepotID       *uuid.UUID `json:"depotId"`
	AxleClass     *string    `json:"axleClass"`
	PositionCode  *string    `json:"positionCode"`
	PositionCode2 *string    `json:"positionCode2"`
	IsSpare       bool       `json:"isSpare"`
	TyreID        *uuid.UUID `json:"tyreId"`
	DisplayCode   *string    `json:"displayCode"`
	InspectionID  uuid.UUID  `json:"inspectionId"`
	ObservedAt    time.Time  `json:"observedAt"`
	// FR-TYR-017: days since ObservedAt in the tenant's calendar
	// (app.tenant_days_since, rule 6).
	ObservedAgeDays int `json:"observedAgeDays"`
	// Millimetres and percentages, not money: float64 is the house type for
	// a measurement (capture.go). Null where the rule has no such measure.
	MeasureMm    *float64 `json:"measureMm"`
	MeasurePct   *float64 `json:"measurePct"`
	ThresholdMm  *float64 `json:"thresholdMm"`
	ThresholdPct *float64 `json:"thresholdPct"`
	// Rule-specific (000045 lists the keys per rule); relayed as-is rather
	// than typed, since one struct would have to lie about every other rule.
	Detail         json.RawMessage `json:"detail"`
	RaisedAt       string          `json:"raisedAt"`
	AssigneeID     *uuid.UUID      `json:"assigneeId"`
	AssigneeName   *string         `json:"assigneeName"`
	AcknowledgedAt *string         `json:"acknowledgedAt"`
	ActionedAt     *string         `json:"actionedAt"`
	ClosedAt       *string         `json:"closedAt"`
}

// exceptionColumns is what every read of one record selects, in
// scanException's order.
const exceptionColumns = `
	e.id, e.rule_code, e.rule_name, e.severity::text, e.urgent, e.state::text, e.open,
	e.subject_type, e.subject_id, e.vehicle_id, e.fleet_number, e.unit_label,
	e.depot_id, e.axle_class::text, e.position_code, e.position_code_2, e.is_spare,
	e.tyre_id, e.display_code, e.inspection_id, e.observed_at, app.tenant_days_since(e.observed_at),
	e.measure_mm::float8, e.measure_pct::float8, e.threshold_mm::float8, e.threshold_pct::float8,
	e.detail, e.raised_at, e.assignee_id, e.assignee_name, e.acknowledged_at, e.actioned_at, e.closed_at`

func scanException(row pgx.Row, e *exceptionJSON, extra ...any) error {
	var raised time.Time
	var acknowledged, actioned, closed *time.Time
	dest := append([]any{&e.ID, &e.RuleCode, &e.RuleName, &e.Severity, &e.Urgent, &e.State, &e.Open,
		&e.SubjectType, &e.SubjectID, &e.VehicleID, &e.FleetNumber, &e.UnitLabel,
		&e.DepotID, &e.AxleClass, &e.PositionCode, &e.PositionCode2, &e.IsSpare,
		&e.TyreID, &e.DisplayCode, &e.InspectionID, &e.ObservedAt, &e.ObservedAgeDays,
		&e.MeasureMm, &e.MeasurePct, &e.ThresholdMm, &e.ThresholdPct,
		&e.Detail, &raised, &e.AssigneeID, &e.AssigneeName, &acknowledged, &actioned, &closed}, extra...)
	if err := row.Scan(dest...); err != nil {
		return err
	}
	e.RaisedAt = instant(raised)
	e.AcknowledgedAt, e.ActionedAt, e.ClosedAt = instantOrNil(acknowledged), instantOrNil(actioned), instantOrNil(closed)
	return nil
}

// instant writes a stored stamp as UTC RFC 3339; the web shows it in the
// tenant's zone (rule 6).
func instant(t time.Time) string { return t.UTC().Format(time.RFC3339) }

func instantOrNil(t *time.Time) *string {
	if t == nil {
		return nil
	}
	s := instant(*t)
	return &s
}

type exceptionFilter struct {
	depot    *uuid.UUID
	severity *string
	rule     *string
	vehicle  *uuid.UUID
	state    string
	mine     bool
}

func listExceptions(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		q := r.URL.Query()
		var f exceptionFilter
		var err error
		if f.depot, err = uuidParam(q, "depot"); refuseInvalid(w, r, err) {
			return
		}
		if f.vehicle, err = uuidParam(q, "vehicle"); refuseInvalid(w, r, err) {
			return
		}
		if raw := q.Get("severity"); raw != "" {
			f.severity = &raw
		}
		if raw := q.Get("rule"); raw != "" {
			f.rule = &raw
		}
		switch f.state = q.Get("state"); f.state {
		case "":
			f.state = "open"
		case "open", "closed", "all":
		default:
			refuseInvalid(w, r, invalid("state", "must be open, closed or all"))
			return
		}
		switch q.Get("assignee") {
		case "":
		case "me":
			f.mine = true
		default:
			refuseInvalid(w, r, invalid("assignee", "must be me"))
			return
		}

		var out []exceptionJSON
		var scope scopeJSON
		ok := withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := require(a, auth.ViewFleet); err != nil {
				return err
			}
			scope = scopeFor(a, f.depot)
			out, err = loadExceptions(ctx, tx, a, f)
			return err
		})
		if !ok {
			return
		}
		writeJSON(ctx, w, map[string]any{"scope": scope, "judgedAt": "SUBMITTED_AT", "exceptions": out})
	}
}

// loadExceptions composes the scope predicate and the filters onto the
// record view. The severity is bound as $2::app.severity so an unknown value
// is judged by the cast (22P02, the canned 422). Position code orders by
// length then text so '10' follows '9' (NFR-USE-012); a closed record and
// its successor order newest first.
func loadExceptions(ctx context.Context, tx pgx.Tx, a auth.Actor, f exceptionFilter) ([]exceptionJSON, error) {
	var assignee *uuid.UUID
	if f.mine {
		assignee = &a.UserID
	}
	rows, err := tx.Query(ctx, `
		SELECT `+exceptionColumns+`
		  FROM app.v_exception_record e
		 WHERE ($2::app.severity IS NULL OR e.severity = $2::app.severity)
		   AND ($3::text IS NULL OR e.rule_code = $3)
		   AND ($4::uuid IS NULL OR e.vehicle_id = $4)
		   AND CASE $5::text WHEN 'open' THEN e.open WHEN 'closed' THEN NOT e.open ELSE true END
		   AND ($6::uuid IS NULL OR e.assignee_id = $6)`+unitScope(a, "e.vehicle_id")+`
		 ORDER BY e.fleet_number, length(e.position_code), e.position_code, e.rule_code, e.raised_at DESC`,
		f.depot, f.severity, f.rule, f.vehicle, f.state, assignee)
	if err != nil {
		return nil, fmt.Errorf("listing exceptions: %w", err)
	}
	defer rows.Close()
	// Initialised, not nil: an empty result is [], never null.
	out := []exceptionJSON{}
	for rows.Next() {
		var e exceptionJSON
		if err := scanException(rows, &e); err != nil {
			return nil, fmt.Errorf("scanning exception: %w", err)
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

// GET /api/exceptions/{exceptionID}: one record, how it closed, its timeline
// and, for a holder of ManageExceptions, the moves its state allows and who
// it can go to (TYRE-243 D7, D8).
type exceptionRecordJSON struct {
	Exception             exceptionJSON           `json:"exception"`
	RaisedInspectionID    uuid.UUID               `json:"raisedInspectionId"`
	RaisedInspectionAt    string                  `json:"raisedInspectionAt"`
	ActionNote            *string                 `json:"actionNote"`
	ResolutionNote        *string                 `json:"resolutionNote"`
	ClosedByID            *uuid.UUID              `json:"closedById"`
	ClosedByName          *string                 `json:"closedByName"`
	ClosedBecause         *string                 `json:"closedBecause"`
	ResolvingEventID      *uuid.UUID              `json:"resolvingEventId"`
	ResolvingEventType    *string                 `json:"resolvingEventType"`
	ResolvingEventAt      *string                 `json:"resolvingEventAt"`
	ResolvingInspectionID *uuid.UUID              `json:"resolvingInspectionId"`
	ResolvingInspectionAt *string                 `json:"resolvingInspectionAt"`
	Moves                 []string                `json:"moves"`
	Assignees             []exceptionAssigneeJSON `json:"assignees"`
	Timeline              []timelineEntryJSON     `json:"timeline"`
	// The tyre's photographs from the raising inspection and the latest
	// that saw the condition (spec D5, Lead's call 3).
	Photos []exceptionPhotoJSON `json:"photos"`
	// The record's position codes whose reading in the inspection it was
	// last seen on asked for a photograph and has none (spec D2, Lead's
	// call 21). Never null.
	PhotoOwed []string `json:"photoOwed"`
}

type exceptionPhotoJSON struct {
	photoRefJSON
	InspectionID uuid.UUID `json:"inspectionId"`
	InspectionAt string    `json:"inspectionAt"`
	PositionCode string    `json:"positionCode"`
}

type exceptionAssigneeJSON struct {
	UserID      uuid.UUID `json:"userId"`
	DisplayName string    `json:"displayName"`
	Role        string    `json:"role"`
}

type timelineEntryJSON struct {
	At                 string     `json:"at"`
	ActorID            *uuid.UUID `json:"actorId"`
	ActorName          *string    `json:"actorName"`
	StateBefore        *string    `json:"stateBefore"`
	StateAfter         string     `json:"stateAfter"`
	AssigneeBeforeName *string    `json:"assigneeBeforeName"`
	AssigneeAfterID    *uuid.UUID `json:"assigneeAfterId"`
	AssigneeAfterName  *string    `json:"assigneeAfterName"`
	Note               *string    `json:"note"`
	ClosedBecause      *string    `json:"closedBecause"`
	InspectionID       *uuid.UUID `json:"inspectionId"`
	InspectionAt       *string    `json:"inspectionAt"`
}

var errNoSuchException = refusalError{refusal{status: http.StatusNotFound, code: codeNotFound,
	message: "no such exception in this fleet"}}

func getException(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		id, ok := pathID(w, r, "exceptionID")
		if !ok {
			return
		}
		var out exceptionRecordJSON
		ok = withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := require(a, auth.ViewFleet); err != nil {
				return err
			}
			var err error
			out, err = loadExceptionRecord(ctx, tx, a, id)
			return err
		})
		if !ok {
			return
		}
		writeJSON(ctx, w, out)
	}
}

// moveNames pairs each move's wire name with the state it reaches. Which
// moves a state allows is app.exception_move_allowed's answer, never Go's.
const moveNames = `(VALUES (1, 'acknowledge', 'ACKNOWLEDGED'::app.exception_state),
	(2, 'action', 'ACTIONED'::app.exception_state), (3, 'close', 'CLOSED'::app.exception_state)) m(o, name, target)`

// loadExceptionRecord reads one record within the actor's units; one
// outside them, or in no fleet the actor can see, answers 404 as one that
// does not exist (ADR-0011).
func loadExceptionRecord(ctx context.Context, tx pgx.Tx, a auth.Actor, id uuid.UUID) (exceptionRecordJSON, error) {
	var out exceptionRecordJSON
	var raisedAt time.Time
	var eventAt, resolvingAt *time.Time
	err := scanException(tx.QueryRow(ctx, `
		SELECT `+exceptionColumns+`, e.raised_inspection_id, e.raised_inspection_at, e.action_note,
		       e.resolution_note, e.closed_by, e.closed_by_name, e.closed_because::text,
		       e.resolving_event_id, e.resolving_event_type, e.resolving_event_at,
		       e.resolving_inspection_id, e.resolving_inspection_at
		  FROM app.v_exception_record e
		 WHERE e.id = $2`+unitScope(a, "e.vehicle_id"), nil, id), &out.Exception,
		&out.RaisedInspectionID, &raisedAt, &out.ActionNote, &out.ResolutionNote, &out.ClosedByID,
		&out.ClosedByName, &out.ClosedBecause, &out.ResolvingEventID, &out.ResolvingEventType, &eventAt,
		&out.ResolvingInspectionID, &resolvingAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return out, errNoSuchException
	}
	if err != nil {
		return out, fmt.Errorf("reading exception %s: %w", id, err)
	}
	out.RaisedInspectionAt = instant(raisedAt)
	out.ResolvingEventAt, out.ResolvingInspectionAt = instantOrNil(eventAt), instantOrNil(resolvingAt)

	out.Moves = []string{}
	if a.Can(auth.ManageExceptions) {
		rows, err := tx.Query(ctx, `SELECT m.name FROM `+moveNames+`
			 WHERE app.exception_move_allowed($1::app.exception_state, m.target) ORDER BY m.o`, out.Exception.State)
		if err != nil {
			return out, fmt.Errorf("reading exception %s's moves: %w", id, err)
		}
		if out.Moves, err = pgx.AppendRows(out.Moves, rows, pgx.RowTo[string]); err != nil {
			return out, fmt.Errorf("reading exception %s's moves: %w", id, err)
		}
		if out.Exception.Open {
			out.Moves = append(out.Moves, "assign")
			rows, err := tx.Query(ctx, `
				SELECT a.user_id, a.display_name, a.role::text
				  FROM app.exception_assignees($1) a ORDER BY a.display_name, a.user_id`, id)
			if err != nil {
				return out, fmt.Errorf("reading exception %s's assignees: %w", id, err)
			}
			out.Assignees, err = pgx.CollectRows(rows, pgx.RowToStructByPos[exceptionAssigneeJSON])
			if err != nil {
				return out, fmt.Errorf("reading exception %s's assignees: %w", id, err)
			}
			if out.Assignees == nil {
				out.Assignees = []exceptionAssigneeJSON{}
			}
		}
	}

	// Newest first. A transaction's entries share one at (now()), and
	// entry_id is the audit row's bigserial, so it breaks the tie in write
	// order (red team round 2 M11).
	rows, err := tx.Query(ctx, `
		SELECT t.at, t.actor_id, t.actor_name, t.state_before::text, t.state_after::text,
		       t.assignee_before_name, t.assignee_after, t.assignee_after_name, t.note,
		       t.closed_because::text, t.inspection_id, t.inspection_at
		  FROM app.v_exception_timeline t
		 WHERE t.exception_id = $1
		 ORDER BY t.at DESC, t.entry_id DESC`, id)
	if err != nil {
		return out, fmt.Errorf("reading exception %s's timeline: %w", id, err)
	}
	defer rows.Close()
	out.Timeline = []timelineEntryJSON{}
	for rows.Next() {
		var e timelineEntryJSON
		var at time.Time
		var inspectionAt *time.Time
		if err := rows.Scan(&at, &e.ActorID, &e.ActorName, &e.StateBefore, &e.StateAfter,
			&e.AssigneeBeforeName, &e.AssigneeAfterID, &e.AssigneeAfterName, &e.Note,
			&e.ClosedBecause, &e.InspectionID, &inspectionAt); err != nil {
			return out, fmt.Errorf("scanning exception %s's timeline: %w", id, err)
		}
		e.At, e.InspectionAt = instant(at), instantOrNil(inspectionAt)
		out.Timeline = append(out.Timeline, e)
	}
	if err := rows.Err(); err != nil {
		return out, err
	}
	out.Photos, err = loadExceptionPhotos(ctx, tx, out.Exception, out.RaisedInspectionID)
	if err != nil {
		return out, err
	}
	out.PhotoOwed, err = loadExceptionPhotoOwed(ctx, tx, out.Exception)
	return out, err
}

// loadExceptionPhotoOwed judges only the inspection the record was last
// seen on: the raising one is history, and a photograph is held to its own
// reading (spec, Lead's call 21). A NULL code matches nothing.
func loadExceptionPhotoOwed(ctx context.Context, tx pgx.Tx, e exceptionJSON) ([]string, error) {
	out := []string{}
	rows, err := tx.Query(ctx, `
		SELECT pos.code
		  FROM app.reading r
		  JOIN app.position pos ON pos.id = r.position_id
		 WHERE r.vehicle_id = $1 AND r.inspection_id = $2
		   AND pos.code IN ($3, $4)
		   AND `+photoAskedSQL("r.inspection_id", "r.id")+`
		   AND NOT EXISTS (SELECT 1 FROM app.photo ph WHERE ph.reading_id = r.id)
		 ORDER BY length(pos.code), pos.code`,
		e.VehicleID, e.InspectionID, e.PositionCode, e.PositionCode2)
	if err != nil {
		return nil, fmt.Errorf("listing exception %s's owed photographs: %w", e.ID, err)
	}
	defer rows.Close()
	for rows.Next() {
		var code string
		if err := rows.Scan(&code); err != nil {
			return nil, fmt.Errorf("scanning exception %s's owed photograph: %w", e.ID, err)
		}
		out = append(out, code)
	}
	return out, rows.Err()
}

// loadExceptionPhotos lists the photographs at the record's unit and
// position code or codes, from the inspection that raised it and the latest
// that saw it, nothing between (Lead's call 3). A NULL code matches nothing,
// so a record with no position lists none.
func loadExceptionPhotos(ctx context.Context, tx pgx.Tx, e exceptionJSON, raised uuid.UUID) ([]exceptionPhotoJSON, error) {
	out := []exceptionPhotoJSON{}
	rows, err := tx.Query(ctx, `
		SELECT p.photo_id, p.captured_at, p.size_bytes, p.inspection_id, p.inspection_submitted_at, p.position_code
		  FROM app.v_reading_photo p
		 WHERE p.vehicle_id = $1
		   AND p.inspection_id IN ($2, $3)
		   AND p.position_code IN ($4, $5)
		 ORDER BY p.inspection_submitted_at, p.captured_at, p.photo_id`,
		e.VehicleID, raised, e.InspectionID, e.PositionCode, e.PositionCode2)
	if err != nil {
		return nil, fmt.Errorf("listing exception %s's photographs: %w", e.ID, err)
	}
	defer rows.Close()
	for rows.Next() {
		var x exceptionPhotoJSON
		var captured, inspected time.Time
		if err := rows.Scan(&x.ID, &captured, &x.SizeBytes, &x.InspectionID, &inspected, &x.PositionCode); err != nil {
			return nil, fmt.Errorf("scanning exception %s's photograph: %w", e.ID, err)
		}
		x.CapturedAt, x.InspectionAt = instant(captured), instant(inspected)
		out = append(out, x)
	}
	return out, rows.Err()
}
