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

// The four moves on an exception record (TYRE-243 D8, FR-EXC-007 to 009).
// Which move a state allows, the note a close needs and who a record can go
// to are the database's rules (000068); a handler decodes, checks the
// capability and the actor's depots, calls the function and answers the
// record as GET reads it. A refused move arrives through refusalForPgError
// with the function's message.

type exceptionNoteRequest struct {
	Note *string `json:"note"`
}

// userId is raw so an absent key, which is not a clear, can be told from
// null, which is (red team round 2 M9); a *string cannot.
type exceptionAssigneeRequest struct {
	UserID json.RawMessage `json:"userId"`
}

// exceptionMove is one move's SQL and its arguments after the record id,
// or false once the refusal has been written.
type exceptionMove func(w http.ResponseWriter, r *http.Request) (string, []any, bool)

func acknowledgeException(s *store.Store) http.HandlerFunc {
	return moveException(s, func(http.ResponseWriter, *http.Request) (string, []any, bool) {
		return `SELECT app.acknowledge_exception($1)`, nil, true
	})
}

// The note is optional, and one of white space is none (U264 item 2).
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

// FR-EXC-009: a close by hand needs a note. Its bound counts characters, as
// text() does for the action note.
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

// D5: null clears the assignee; who may be given the record is the guard's
// to judge (TY031).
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

// moveException is the void handler's shape (inspections.go): the body is
// judged before a transaction opens (ADR-0013), then the capability, the
// record within the actor's depots, the move, and the record as it now
// reads, all in one transaction.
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
			if err := require(a, auth.ManageExceptions); err != nil {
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

// lockExceptionInScope holds the record for the move, and only if its unit
// is one the actor may act on (FR-AUT-008, U264 item 5); any other answers
// 404 as one that does not exist (ADR-0011).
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
