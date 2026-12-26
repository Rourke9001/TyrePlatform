package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/store"
)

type exceptionNoteRequest struct {
	Note *string `json:"note"`
}

type exceptionAssigneeRequest struct {
	UserID json.RawMessage `json:"userId"`
}

type exceptionMove func(w http.ResponseWriter, r *http.Request) (string, []any, bool)

func acknowledgeException(s *store.Store) http.HandlerFunc {
	return moveException(s, func(http.ResponseWriter, *http.Request) (string, []any, bool) {
		return `SELECT app.acknowledge_exception($1)`, nil, true
	})
}

func markExceptionActioned(s *store.Store) http.HandlerFunc {
	return moveException(s, func(w http.ResponseWriter, r *http.Request) (string, []any, bool) {
		var body exceptionNoteRequest
		if !decodeJSON(w, r, &body) {
			return "", nil, false
		}
		note, err := text("note", body.Note)
		if refuseInvalid(w, r, err) {
			return "", nil, false
		}
		return `SELECT app.mark_exception_actioned($1, $2)`, []any{note}, true
	})
}

func closeException(s *store.Store) http.HandlerFunc {
	return moveException(s, func(w http.ResponseWriter, r *http.Request) (string, []any, bool) {
		var body exceptionNoteRequest
		if !decodeJSON(w, r, &body) {
			return "", nil, false
		}
		raw := ""
		if body.Note != nil {
			raw = *body.Note
		}
		note, err := requiredText("note", raw)
		if refuseInvalid(w, r, err) {
			return "", nil, false
		}
		if utf8.RuneCountInString(note) > maxTextLen {
			refuseInvalid(w, r, invalid("note", "is too long"))
			return "", nil, false
		}
		return `SELECT app.close_exception($1, $2)`, []any{note}, true
	})
}

func assignException(s *store.Store) http.HandlerFunc {
	return moveException(s, func(w http.ResponseWriter, r *http.Request) (string, []any, bool) {
		var body exceptionAssigneeRequest
		if !decodeJSON(w, r, &body) {
			return "", nil, false
		}
		if body.UserID == nil {
			refuseInvalid(w, r, invalid("userId", "is required"))
			return "", nil, false
		}
		var user *uuid.UUID
		if string(body.UserID) != "null" {
			var raw string
			if err := json.Unmarshal(body.UserID, &raw); err != nil {
				refuseInvalid(w, r, invalid("userId", "must be a uuid"))
				return "", nil, false
			}
			id, err := uuidField("userId", raw)
			if refuseInvalid(w, r, err) {
				return "", nil, false
			}
			user = &id
		}
		return `SELECT app.assign_exception($1, $2)`, []any{user}, true
	})
}

func moveException(s *store.Store, parse exceptionMove) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		id, ok := pathID(w, r, "exceptionID")
		if !ok {
			return
		}
		sql, args, ok := parse(w, r)
		if !ok {
			return
		}
		var out exceptionRecordJSON
		ok = withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.ManageExceptions); err != nil {
				return err
			}
			if err := lockExceptionInScope(ctx, tx, a, id); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, sql, append([]any{id}, args...)...); err != nil {
				return fmt.Errorf("moving exception %s: %w", id, err)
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

func lockExceptionInScope(ctx context.Context, tx pgx.Tx, a auth.Actor, id uuid.UUID) error {
	var locked uuid.UUID
	err := tx.QueryRow(ctx, `
		SELECT e.id FROM app.exception e
		 WHERE e.id = $1 AND EXISTS (SELECT 1 FROM `+unitSource(a)+` s WHERE s.id = e.vehicle_id)
		 FOR UPDATE OF e`, id).Scan(&locked)
	if errors.Is(err, pgx.ErrNoRows) {
		return errNoSuchException
	}
	if err != nil {
		return fmt.Errorf("locking exception %s: %w", id, err)
	}
	return nil
}
