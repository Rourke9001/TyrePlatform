package httpapi

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/store"
)

// submitInspection's SQLSTATEs sort into five groups: TY-prefixed (ADR-0012's
// own vocabulary, never canned), the standard integrity violations below and
// the whole data-exception class 22 (canned as 422/409 so a client mistake
// never reads as a 500 the outbox retries forever, ADR-0009), a deadlock
// (40P01, canned as a 503 the same request lands on a retry), and everything
// else (defaults to 500, the honest answer for an invariant breach).
// TY001/TY002 (DR-020 odometer plausibility) and TY010 never reach here by
// construction; see docs/architecture.md's refusal-vocabulary section for the
// full account.

// The refusal vocabulary (ADR-0012). A code names the reason, never the layer
// that found it, which is why codeVehicleNotVisible is TY007's own: the Go
// scope check in submitInspection and app.submit_inspection's TY007 guard
// answer the same condition, and ADR-0011 denies letting two roles learn
// different things about the same vehicle.
const (
	codeUnauthorized      = "unauthorized"
	codeNotProvisioned    = "not_provisioned"
	codeAuthUnavailable   = "auth_unavailable"
	codeForbidden         = "forbidden"
	codeTenantInactive    = "tenant_inactive"
	codeVehicleNotVisible = "TY007"
	codeBadRequest        = "bad_request"
	codeMalformedJSON     = "malformed_json"
	codeInvalidSubmission = "invalid_submission"
	codeConflict          = "conflict"
	codeNotFound          = "not_found"
	codeMethodNotAllowed  = "method_not_allowed"
	codeRateLimited       = "rate_limited"
	codeInternal          = "internal"
	// Read by no client: the one who asked has gone (writeFailure).
	codeClientClosedRequest = "client_closed_request"

	codeFleetNumberTaken    = "fleet_number_taken"
	codeEmailTaken          = "email_taken"
	codeEmailInactive       = "email_inactive"
	codeNothingToReactivate = "nothing_to_reactivate"
	codeTripOverlaps        = "trip_overlaps"
	codeStaffNumberTaken    = "staff_number_taken"
	codeDisplayCodeTaken    = "display_code_taken"
	codePositionOccupied    = "position_occupied"
	codeTyreAlreadyFitted   = "tyre_already_fitted"
	codeObservationResolved = "observation_resolved"
	codeConcurrentChange    = "concurrent_change"

	codePhotoTooLarge         = "photo_too_large"
	codePhotoNotJPEG          = "photo_not_jpeg"
	codePhotoStoreUnavailable = "photo_store_unavailable"
	// The upload's own use of TY033, so the phone learns the same thing
	// about an id whether SQL or the store found it taken.
	codePhotoTaken = "TY033"
)

// Canned replacements for messages Postgres wrote. A driver's recovery action
// is the same for all of them, because the payload is wrong in a way the
// database declined to name and it fails identically on every retry, so one
// code covers the class (ADR-0012). msgConflict is separate only because it is a
// 409 and must be distinguishable from TY003's duplicate window (FR-INS-038).
const (
	msgInvalidSubmission = "the submission was refused as invalid"
	msgConflict          = "the submission conflicts with data already recorded"
	msgUnauthorized      = "the request does not identify a user"
	msgAuthUnavailable   = "sign-in is unavailable right now; try again shortly"
	msgNotProvisioned    = "this account is not set up for a company yet; contact your fleet office"
	msgForbidden         = "this action is not permitted for this role"
	msgTenantInactive    = "this company's account is not active; contact your fleet office"
	msgVehicleNotVisible = "vehicle not visible"
	msgInternal          = "internal error"

	msgClientClosedRequest = "the client closed the request before it was answered"

	msgFleetNumberTaken    = "a unit with that fleet number already exists"
	msgEmailTaken          = "a user with that email address already exists in this tenant"
	msgEmailInactive       = "a user with this email address was deactivated; reactivate them instead of adding a new one"
	msgNothingToReactivate = "no deactivated user holds that email address any more; refresh and add them as a new user if that is still the intent"
	msgTripOverlaps        = "that unit or driver went on another trip at the same moment; refresh and try again"
	msgStaffNumberTaken    = "another active user already has that staff number; give this one a different number"
	msgDisplayCodeTaken    = "an active tyre already carries that display code; two active tyres may never share one (FR-TYR-004/DR-002)"
	msgPositionOccupied    = "that position already carries a tyre; remove it first (FR-FIT-004)"
	msgTyreAlreadyFitted   = "that tyre is already fitted elsewhere; remove it first (D14)"
	msgObservationResolved = "someone has already applied or dismissed that report; refresh the list"
	msgConcurrentChange    = "another change to the same records landed at the same moment; try again"

	msgPhotoTooLarge         = "the photograph is larger than 1 MiB"
	msgPhotoNotJPEG          = "the body is not a JPEG"
	msgPhotoStoreUnavailable = "photographs cannot be stored or read right now; try again shortly"
	msgPhotoTaken            = "this photograph's id is already stored with different bytes (FR-OFF-011)"
)

var submitStatus = map[string]int{
	"TY003": http.StatusConflict,
	"TY004": http.StatusUnprocessableEntity,
	"TY005": http.StatusUnprocessableEntity,
	"TY006": http.StatusUnprocessableEntity,
	// TY007: an unrecognised or cross-tenant vehicle_id (migration 000023).
	// Reachable in practice only by a ScopeTenant actor, who skips the
	// submit route's own-units check (app.actor_could_capture, 000060).
	"TY007": http.StatusUnprocessableEntity,

	// TY009/011-019: fitment (TYRE-92), tyre-lifecycle, unit-status, rig and
	// task refusals. TY008, TY020 and TY023 have no entry; no route can
	// reach any of them. See docs/architecture.md's refusal-vocabulary table
	// for the migration each one came from.
	"TY009": http.StatusUnprocessableEntity,
	"TY011": http.StatusUnprocessableEntity,
	"TY012": http.StatusUnprocessableEntity,
	"TY013": http.StatusUnprocessableEntity,
	"TY014": http.StatusUnprocessableEntity,
	"TY015": http.StatusUnprocessableEntity,
	"TY016": http.StatusUnprocessableEntity,
	"TY017": http.StatusUnprocessableEntity,
	"TY018": http.StatusUnprocessableEntity,
	"TY019": http.StatusUnprocessableEntity,

	// TY021 is the future-skew refusal (000041); 422 like TY005 on the wire, but
	// its own code so the outbox can tell it apart and retry (TYRE-215).
	"TY021": http.StatusUnprocessableEntity,

	// TY022 is a composition observation or a tyre report refused (000044,
	// 000076): a report already resolved, stale, on a voided capture, not the
	// report listed, or naming a composition the register cannot be moved to. 422 like its neighbours. The request is
	// well formed and the answer is permanent, so a client shows the message
	// and stops (ADR-0012).
	"TY022": http.StatusUnprocessableEntity,

	// TY026 is a receipt refused (000059): a move its state does not allow,
	// or a tyre's receipt changed. 422 like its neighbours.
	"TY026": http.StatusUnprocessableEntity,

	// TY028 is a trip write refused (000060): a start or end its rules do
	// not allow. 422 like its neighbours.
	"TY028": http.StatusUnprocessableEntity,

	// TY029 is a scoped submit that cites no task it covers (000064, TYRE-319).
	// Permanent, so the outbox hands it to the office (ADR-0012).
	"TY029": http.StatusUnprocessableEntity,

	// TY030 is an exception move refused, TY031 an assignee who cannot take
	// the record (000068, TYRE-243). 422 like their neighbours.
	"TY030": http.StatusUnprocessableEntity,
	"TY031": http.StatusUnprocessableEntity,

	// TY032 is a photograph with no reading the uploader captured; 404 so
	// another fleet's or another user's inspection reads as unknown (000070,
	// ADR-0026).
	"TY032": http.StatusNotFound,
	// TY033 is a photograph id already on another reading, a conflict the
	// phone cannot retry past (FR-OFF-011).
	"TY033": http.StatusConflict,
	// TY034 is a photograph past the per-position limit (NFR-CST-006).
	"TY034": http.StatusUnprocessableEntity,
	// TY037 is a manual odometer reading refused (000079). 422 like its
	// neighbours.
	"TY037": http.StatusUnprocessableEntity,

	// TY008 has no entry and never will unless configuration editing is
	// reopened: the unit PATCH is what keeps it unreachable from the API
	// (units.go's patchUnitRequest). An entry could carry no test able to
	// fail (ADR-0012).

	"23502": http.StatusUnprocessableEntity, // not-null violation
	"23503": http.StatusUnprocessableEntity, // foreign key: an id this tenant cannot see
	"23514": http.StatusUnprocessableEntity, // check: FR-INS-030/031's hard ranges
	// Class 22 has no entries here: refusalForPgError answers the whole
	// class (isDataException).
	// A duplicate client_uuid is FR-OFF-011's replay and app.submit_inspection
	// answers it as one, including when two concurrent drains race for the
	// same unique index. This entry catches any OTHER unique violation, which
	// is a conflict rather than a fault and, like the classes above, must
	// not become a 500 the outbox retries to no end.
	"23505": http.StatusConflict,

	// 23P01 is a trip EXCLUDE, trip_vehicle_no_overlap or
	// trip_driver_no_overlap (000060). Unmapped it would answer
	// 500, which for a form is a spinner that never resolves and for the
	// capture outbox is a retry that never stops (ADR-0009).
	"23P01": http.StatusConflict,

	// 40P01: two writes met each other's row locks in opposite orders and
	// Postgres rolled this one back. The same request lands on a retry, so
	// a 503, never a 409: the capture outbox parks a 409 for good (ADR-0009).
	// READ COMMITTED (store.InActorTx) never raises 40001, so it has no entry.
	"40P01": http.StatusServiceUnavailable,
}

// refusal is what the wire carries for a client mistake (ADR-0012).
type refusal struct {
	status  int
	code    string
	message string
}

// The conflicts a client acts on differently, keyed by the constraint that
// detects them (ADR-0013): DR-003 (fleet number), D10 (email), the trip
// EXCLUDEs. Translated, never forwarded (ADR-0012); an
// unrecognised constraint keeps the generic conflict.
// TestConflictCodesNameLiveSchemaObjects asserts every key names a live
// constraint (TYRE-95).
var conflictCodes = map[string]string{
	"vehicle_tenant_id_fleet_number_key": codeFleetNumberTaken,
	"app_user_tenant_email_key":          codeEmailTaken,
	// A race app.start_trip's locks did not cover reaches the EXCLUDE that
	// backs them (000060), and the controller's recovery is a refresh.
	"trip_vehicle_no_overlap": codeTripOverlaps,
	"trip_driver_no_overlap":  codeTripOverlaps,
	// A rehire preserves the returning employee's staff_number rather than
	// blanking it (admin.go's COALESCE, FR-AUT-022), and 000019's partial
	// index permits another active user to hold that same number once the
	// original left (D2), so the two legitimate rules collide on
	// reactivation. That is a state an admin must be told how to resolve,
	// not a bare conflict.
	"one_active_staff_number_per_tenant": codeStaffNumberTaken,
	// one_active_display_code_per_tenant is a unique index, not a table
	// constraint (000011), scoped to ACTIVE tyres only. Historical reuse
	// across a scrapped/sold/lost tyre is valid and does not collide
	// (FR-TYR-004/DR-002).
	"one_active_display_code_per_tenant": codeDisplayCodeTaken,
	// one_open_fitment_per_position and one_open_fitment_per_tyre are partial
	// unique indexes, not table constraints, scoped to an open fitment
	// (removed_at IS NULL), so a tyre's fitment history does not collide with
	// itself once removed.
	"one_open_fitment_per_position": codePositionOccupied,
	"one_open_fitment_per_tyre":     codeTyreAlreadyFitted,
	// composition_observation_once is the UNIQUE both resolution functions
	// take a FOR UPDATE on the offered rig to stay off (000044). It answers
	// only the race two controllers acting on one report can still lose, and
	// a bare 409 there reads to a form as a failure it should retry.
	"composition_observation_once": codeObservationResolved,
}

var conflictMessages = map[string]string{
	codeFleetNumberTaken:    msgFleetNumberTaken,
	codeEmailTaken:          msgEmailTaken,
	codeTripOverlaps:        msgTripOverlaps,
	codeStaffNumberTaken:    msgStaffNumberTaken,
	codeDisplayCodeTaken:    msgDisplayCodeTaken,
	codePositionOccupied:    msgPositionOccupied,
	codeTyreAlreadyFitted:   msgTyreAlreadyFitted,
	codeObservationResolved: msgObservationResolved,
}

// Forwarding is decided by the TY class, not a list of safe codes: a TY
// message is ours (app.submit_inspection wrote it, names no schema object).
// Everything else is Postgres's, can name a constraint or table, and is
// canned by default (the safe direction). No standard SQLSTATE class begins
// with T.
func refusalForPgError(err error) (refusal, bool) {
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) {
		return refusal{}, false
	}
	status, found := submitStatus[pgErr.Code]
	if !found && isDataException(pgErr.Code) {
		status, found = http.StatusUnprocessableEntity, true
	}
	if !found {
		return refusal{}, false
	}
	switch {
	case strings.HasPrefix(pgErr.Code, "TY"):
		return refusal{status: status, code: pgErr.Code, message: pgErr.Message}, true
	case pgErr.Code == "23505" || pgErr.Code == "23P01":
		if code, found := conflictCodes[pgErr.ConstraintName]; found {
			return refusal{status: status, code: code, message: conflictMessages[code]}, true
		}
		return refusal{status: status, code: codeConflict, message: msgConflict}, true
	case pgErr.Code == "40P01":
		return refusal{status: status, code: codeConcurrentChange, message: msgConcurrentChange}, true
	default:
		return refusal{status: status, code: codeInvalidSubmission, message: msgInvalidSubmission}, true
	}
}

// isDataException is Postgres's class 22, which answers 422 as a class: one
// code can come from a caller's value or from arithmetic on stored data, so
// no list of the class's codes stays complete (ADR-0012 as amended, U189).
func isDataException(code string) bool {
	return strings.HasPrefix(code, "22")
}

// withActor is the one place a handler turns an identity into an actor. It
// owns the refusal vocabulary so no handler invents its own: 401 means we do
// not know who you are, 403 means we do and you may not.
func withActor(w http.ResponseWriter, r *http.Request, s *store.Store, fn func(pgx.Tx, auth.Actor) error) bool {
	ctx := r.Context()
	id, ok := identityFrom(ctx)
	if !ok {
		writeError(ctx, w, http.StatusUnauthorized, codeUnauthorized, msgUnauthorized)
		return false
	}
	// A conversion, not a field copy: a field added to Identity and not to
	// store.ActorKey then fails to compile instead of being dropped (TYRE-317).
	err := s.InActorTx(ctx, store.ActorKey(id), fn)
	if err == nil {
		return true
	}
	writeActorTxError(ctx, w, id, err)
	return false
}

// writeActorTxError answers for a failed InActorTx. It is the half of
// withActor that needs no database, so the classification is tested with a
// constructed error.
func writeActorTxError(ctx context.Context, w http.ResponseWriter, id Identity, err error) {
	pgRef, isClient := refusalForPgError(err)
	var ref refusalError
	var setup *store.ActorSetupError
	switch {
	case errors.Is(err, store.ErrNoSuchActor):
		// Deliberately indistinguishable to the client: whether the user is
		// deactivated, unlinked or simply not in this tenant is not theirs to learn.
		slog.WarnContext(ctx, "refusing unresolvable actor", actorAttrs(ctx, id)...)
		writeError(ctx, w, http.StatusForbidden, codeForbidden, msgForbidden)
	case errors.Is(err, store.ErrTenantInactive):
		slog.WarnContext(ctx, "refusing actor of a tenant that is not active", actorAttrs(ctx, id)...)
		writeError(ctx, w, http.StatusForbidden, codeTenantInactive, msgTenantInactive)
	case errors.As(err, &setup):
		// Ahead of isClient, which a wrapped 22P02 also satisfies;
		// store.ActorSetupError says why this is a 500 (TYRE-383).
		writeFailure(ctx, w, "actor setup failed", err)
	case errors.Is(err, errForbidden):
		writeError(ctx, w, http.StatusForbidden, codeForbidden, msgForbidden)
	case errors.Is(err, errVehicleNotVisible):
		writeError(ctx, w, http.StatusUnprocessableEntity, codeVehicleNotVisible, msgVehicleNotVisible)
	case errors.As(err, &ref):
		writeError(ctx, w, ref.status, ref.code, ref.message)
	case isClient:
		// TYRE-421: a data exception can come from a figure the server
		// computed, not one the client sent, so it leaves the trace the other
		// canned refusals do not: its SQLSTATE and route. Not the error text,
		// which can echo the caller's value (NFR-PRV-007).
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && isDataException(pgErr.Code) {
			attrs := append(actorAttrs(ctx, id), "sqlstate", pgErr.Code)
			if rc := chi.RouteContext(ctx); rc != nil {
				attrs = append(attrs, "route", rc.RoutePattern())
			}
			slog.WarnContext(ctx, "refusing a data exception", attrs...)
		}
		// The client is told only to retry, so the lock cycle is traced here.
		if errors.As(err, &pgErr) && pgErr.Code == "40P01" {
			slog.WarnContext(ctx, "refusing a deadlock as a concurrent change",
				append(actorAttrs(ctx, id), "sqlstate", pgErr.Code, "err", err)...)
		}
		writeError(ctx, w, pgRef.status, pgRef.code, pgRef.message)
	default:
		writeFailure(ctx, w, "actor transaction failed", err)
	}
}

// writeFailure answers a failure that is not the client's, and names it by
// store.FailureAttrs and the route, never the error's text (NFR-PRV-007).
// When the client left (a dropped connection, or the phone's own deadline)
// and its leaving is what failed the request, it is not a fault of this
// service: the line is a WARN and the answer a 499, so neither reaches the
// alert (NFR-OBS-003). Canceled only, so a stall that boundRequests or
// photoTxBound ended still alerts.
func writeFailure(ctx context.Context, w http.ResponseWriter, msg string, err error) {
	attrs := append(store.FailureAttrs(err), "route", routePattern(ctx))
	if errors.Is(ctx.Err(), context.Canceled) && causedByCancel(err) {
		slog.WarnContext(ctx, msg, append(attrs, "client_left", true)...)
		writeError(ctx, w, statusClientClosedRequest, codeClientClosedRequest, msgClientClosedRequest)
		return
	}
	slog.ErrorContext(ctx, msg, attrs...)
	writeError(ctx, w, http.StatusInternalServerError, codeInternal, msgInternal)
}

// causedByCancel is an error a cancelled context produces: pgx's own, which
// wraps context.Canceled, or Postgres's query_canceled when a cancel reached
// the server first. Any other error was ours before the client left.
func causedByCancel(err error) bool {
	var pgErr *pgconn.PgError
	return errors.Is(err, context.Canceled) || (errors.As(err, &pgErr) && pgErr.Code == "57014")
}

// errForbidden lets a handler refuse from inside the transaction and have
// withActor shape the response, so the capability check reads inline with the
// query it guards rather than as a separate pre-flight.
var errForbidden = errors.New("capability not held")

// refusalError lets a handler refuse from inside its transaction with a
// refusal it composes, the way errForbidden does for a fixed 403. ADR-0012 is
// unchanged by it: the message is written in Go, names a request field and no
// schema object, and is never one Postgres wrote.
type refusalError struct{ refusal }

func (e refusalError) Error() string { return e.code + ": " + e.message }

// errVehicleNotVisible is FR-AUT-005's write-path narrowing, answered 422
// (TY007's own status), not 403: a ScopeTenant actor meets the identical
// condition at app.submit_inspection's TY007 guard, and the two roles must
// learn the same thing about the same vehicle (ADR-0011).
var errVehicleNotVisible = errors.New("vehicle not visible")

// require refuses unless the actor's role carries the capability. Handlers
// assert capabilities, never role names (auth.Capability).
func require(a auth.Actor, c auth.Capability) error {
	if !a.Can(c) {
		return fmt.Errorf("%w: %s lacks %s", errForbidden, a.Role, c)
	}
	return nil
}

// statusClientClosedRequest is nginx's 499, client closed request. No client
// reads it; it is the request line's record that the one who asked had gone.
const statusClientClosedRequest = 499
