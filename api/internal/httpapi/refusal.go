package httpapi

import (
	"context"
	_ "embed"
	"encoding/json"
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

const (
	codeUnauthorized        = "unauthorized"
	codeNotProvisioned      = "not_provisioned"
	codeAuthUnavailable     = "auth_unavailable"
	codeForbidden           = "forbidden"
	codeTenantInactive      = "tenant_inactive"
	codeVehicleNotVisible   = "TY007"
	codeBadRequest          = "bad_request"
	codeMalformedJSON       = "malformed_json"
	codeInvalidSubmission   = "invalid_submission"
	codeConflict            = "conflict"
	codeNotFound            = "not_found"
	codeMethodNotAllowed    = "method_not_allowed"
	codeRateLimited         = "rate_limited"
	codeInternal            = "internal"
	codeClientClosedRequest = "client_closed_request"

	codeFleetNumberTaken    = "fleet_number_taken"
	codeEmailTaken          = "email_taken"
	codeEmailInactive       = "email_inactive"
	codeNothingToReactivate = "nothing_to_reactivate"
	codeReactivateForbidden = "reactivate_forbidden"
	codeTripOverlaps        = "trip_overlaps"
	codeStaffNumberTaken    = "staff_number_taken"
	codeDisplayCodeTaken    = "display_code_taken"
	codePositionOccupied    = "position_occupied"
	codeTyreAlreadyFitted   = "tyre_already_fitted"
	codeObservationResolved = "observation_resolved"
	codeConcurrentChange    = "concurrent_change"
	codeUnitChanged         = "unit_changed"

	codePhotoTooLarge         = "photo_too_large"
	codePhotoNotJPEG          = "photo_not_jpeg"
	codePhotoStoreUnavailable = "photo_store_unavailable"
	codePhotoTaken            = "TY033"
)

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
	msgEmailTaken          = "Somebody uses this address already."
	msgEmailInactive       = "This address belongs to somebody whose access was stopped."
	msgNothingToReactivate = "no deactivated user holds that email address any more; refresh and add them as a new user if that is still the intent"
	msgReactivateForbidden = "This address belongs to somebody whose access was stopped. Ask an organisation admin to bring them back."
	msgTripOverlaps        = "that unit or driver went on another trip at the same moment; refresh and try again"
	msgStaffNumberTaken    = "another active user already has that staff number; give this one a different number"
	msgDisplayCodeTaken    = "an active tyre already carries that display code; two active tyres may never share one"
	msgPositionOccupied    = "that position already carries a tyre; remove it first"
	msgTyreAlreadyFitted   = "that tyre is already fitted elsewhere; remove it first"
	msgObservationResolved = "someone has already applied or dismissed that report; refresh the list"
	msgConcurrentChange    = "another change to the same records landed at the same moment; try again"
	msgUnitChanged         = "This unit was changed after you began, so nothing was saved. Look at it again, then save what you still want."
	msgPageBeforeUpdate    = "The app is being updated. Nothing was saved. Copy what you typed and load the page again. If you see this again, wait a few minutes."

	msgPhotoTooLarge         = "the photograph is larger than 1 MiB"
	msgPhotoNotJPEG          = "the body is not a JPEG"
	msgPhotoStoreUnavailable = "photographs cannot be stored or read right now; try again shortly"
	msgPhotoTaken            = "this photograph's id is already stored with different bytes"
)

const (
	sqlstateNotNullViolation    = "23502"
	sqlstateForeignKeyViolation = "23503"
	sqlstateUniqueViolation     = "23505"
	sqlstateCheckViolation      = "23514"
	sqlstateExclusionViolation  = "23P01"
	sqlstateDeadlockDetected    = "40P01"
	sqlstateQueryCanceled       = "57014"

	sqlstateClassDataException = "22"
)

var sqlStateStatus = map[string]int{
	sqlstateNotNullViolation:    http.StatusUnprocessableEntity,
	sqlstateForeignKeyViolation: http.StatusUnprocessableEntity,
	sqlstateCheckViolation:      http.StatusUnprocessableEntity,
	sqlstateUniqueViolation:     http.StatusConflict,
	sqlstateExclusionViolation:  http.StatusConflict,
	sqlstateDeadlockDetected:    http.StatusServiceUnavailable,
}

//go:embed refusal_codes.json
var refusalCodes []byte

var tyStatus = reachableTYStatuses(refusalCodes)

func reachableTYStatuses(registry []byte) map[string]int {
	var entries map[string]json.RawMessage
	if err := json.Unmarshal(registry, &entries); err != nil {
		panic(fmt.Sprintf("refusal_codes.json: %v", err))
	}
	statuses := map[string]int{}
	for code, raw := range entries {
		if !strings.HasPrefix(code, "TY") {
			continue
		}
		var entry struct {
			HTTPStatus *int `json:"httpStatus"`
		}
		if err := json.Unmarshal(raw, &entry); err != nil {
			panic(fmt.Sprintf("refusal_codes.json: %s: %v", code, err))
		}
		if entry.HTTPStatus != nil {
			statuses[code] = *entry.HTTPStatus
		}
	}
	return statuses
}

func statusForSQLState(code string) (int, bool) {
	if isDataException(code) {
		return http.StatusUnprocessableEntity, true
	}
	if status, found := tyStatus[code]; found {
		return status, true
	}
	status, found := sqlStateStatus[code]
	return status, found
}

type refusal struct {
	status  int
	code    string
	message string
}

var conflictCodes = map[string]string{
	"vehicle_tenant_id_fleet_number_key": codeFleetNumberTaken,
	"app_user_tenant_email_key":          codeEmailTaken,
	"trip_vehicle_no_overlap":            codeTripOverlaps,
	"trip_driver_no_overlap":             codeTripOverlaps,
	"one_active_staff_number_per_tenant": codeStaffNumberTaken,
	"one_active_display_code_per_tenant": codeDisplayCodeTaken,
	"one_open_fitment_per_position":      codePositionOccupied,
	"one_open_fitment_per_tyre":          codeTyreAlreadyFitted,
	"composition_observation_once":       codeObservationResolved,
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

func refusalForPgError(err error) (refusal, bool) {
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) {
		return refusal{}, false
	}
	status, found := statusForSQLState(pgErr.Code)
	if !found {
		return refusal{}, false
	}
	switch {
	case strings.HasPrefix(pgErr.Code, "TY"):
		return refusal{status: status, code: pgErr.Code, message: pgErr.Message}, true
	case pgErr.Code == sqlstateUniqueViolation || pgErr.Code == sqlstateExclusionViolation:
		if code, found := conflictCodes[pgErr.ConstraintName]; found {
			return refusal{status: status, code: code, message: conflictMessages[code]}, true
		}
		return refusal{status: status, code: codeConflict, message: msgConflict}, true
	case pgErr.Code == sqlstateDeadlockDetected:
		return refusal{status: status, code: codeConcurrentChange, message: msgConcurrentChange}, true
	default:
		return refusal{status: status, code: codeInvalidSubmission, message: msgInvalidSubmission}, true
	}
}

func isDataException(code string) bool {
	return strings.HasPrefix(code, sqlstateClassDataException)
}

type actorTx func(context.Context, store.ActorKey, func(pgx.Tx, auth.Actor) error) error

func withActor(w http.ResponseWriter, r *http.Request, s *store.Store, fn func(pgx.Tx, auth.Actor) error) bool {
	return runAsActor(w, r, s.InActorTx, fn)
}

func withActorSnapshot(w http.ResponseWriter, r *http.Request, s *store.Store, fn func(pgx.Tx, auth.Actor) error) bool {
	return runAsActor(w, r, s.InActorSnapshot, fn)
}

func runAsActor(w http.ResponseWriter, r *http.Request, run actorTx, fn func(pgx.Tx, auth.Actor) error) bool {
	ctx := r.Context()
	key, ok := actorKeyFrom(ctx)
	if !ok {
		writeError(ctx, w, http.StatusUnauthorized, codeUnauthorized, msgUnauthorized)
		return false
	}
	err := run(ctx, key, fn)
	if err == nil {
		return true
	}
	writeActorTxError(ctx, w, key, err)
	return false
}

func writeActorTxError(ctx context.Context, w http.ResponseWriter, key store.ActorKey, err error) {
	pgRef, isClient := refusalForPgError(err)
	var ref refusalError
	var setup *store.ActorSetupError
	switch {
	case errors.Is(err, store.ErrNoSuchActor):
		slog.WarnContext(ctx, "refusing unresolvable actor", actorAttrs(ctx, key)...)
		writeError(ctx, w, http.StatusForbidden, codeForbidden, msgForbidden)
	case errors.Is(err, store.ErrTenantInactive):
		slog.WarnContext(ctx, "refusing actor of a tenant that is not active", actorAttrs(ctx, key)...)
		writeError(ctx, w, http.StatusForbidden, codeTenantInactive, msgTenantInactive)
	case errors.As(err, &setup):
		writeFailure(ctx, w, "actor setup failed", err)
	case errors.Is(err, errForbidden):
		writeError(ctx, w, http.StatusForbidden, codeForbidden, msgForbidden)
	case errors.Is(err, errVehicleNotVisible):
		writeError(ctx, w, http.StatusUnprocessableEntity, codeVehicleNotVisible, msgVehicleNotVisible)
	case errors.As(err, &ref):
		writeError(ctx, w, ref.status, ref.code, ref.message)
	case isClient:
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && isDataException(pgErr.Code) {
			attrs := append(actorAttrs(ctx, key), "sqlstate", pgErr.Code)
			if rc := chi.RouteContext(ctx); rc != nil {
				attrs = append(attrs, "route", rc.RoutePattern())
			}
			slog.WarnContext(ctx, "refusing a data exception", attrs...)
		}
		if errors.As(err, &pgErr) && pgErr.Code == sqlstateDeadlockDetected {
			slog.WarnContext(ctx, "refusing a deadlock as a concurrent change",
				append(actorAttrs(ctx, key), "sqlstate", pgErr.Code, "err", err, "detail", pgErr.Detail)...)
		}
		writeError(ctx, w, pgRef.status, pgRef.code, pgRef.message)
	default:
		writeFailure(ctx, w, "actor transaction failed", err)
	}
}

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

func causedByCancel(err error) bool {
	var pgErr *pgconn.PgError
	return errors.Is(err, context.Canceled) || (errors.As(err, &pgErr) && pgErr.Code == sqlstateQueryCanceled)
}

var errForbidden = errors.New("capability not held")

type refusalError struct{ refusal }

func (e refusalError) Error() string { return e.code + ": " + e.message }

var errVehicleNotVisible = errors.New("vehicle not visible")

func requireCapability(a auth.Actor, c auth.Capability) error {
	if !a.Can(c) {
		return fmt.Errorf("%w: %s lacks %s", errForbidden, a.Role, c)
	}
	return nil
}

const statusClientClosedRequest = 499
