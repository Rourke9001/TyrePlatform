package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"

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

type moveCall struct {
	sql  string
	args []any
}

type exceptionMove func(w http.ResponseWriter, r *http.Request) (moveCall, bool)

func moveFromBody[B any](parse func(B) (moveCall, error)) exceptionMove {
	return func(w http.ResponseWriter, r *http.Request) (moveCall, bool) {
		var body B
		if !decodeJSON(w, r, &body) {
			return moveCall{}, false
		}
		call, err := parse(body)
		return call, !refuseInvalid(w, r, err)
	}
}

func acknowledgeException(s *store.Store) http.HandlerFunc {
	return moveException(s, func(http.ResponseWriter, *http.Request) (moveCall, bool) {
		return moveCall{sql: `SELECT app.acknowledge_exception($1)`}, true
	})
}

func markExceptionActioned(s *store.Store) http.HandlerFunc {
	return moveException(s, moveFromBody(func(body exceptionNoteRequest) (moveCall, error) {
		note, err := text("note", body.Note)
		return moveCall{`SELECT app.mark_exception_actioned($1, $2)`, []any{note}}, err
	}))
}

func closeException(s *store.Store) http.HandlerFunc {
	return moveException(s, moveFromBody(func(body exceptionNoteRequest) (moveCall, error) {
		raw := ""
		if body.Note != nil {
			raw = *body.Note
		}
		note, err := requiredText("note", raw)
		return moveCall{`SELECT app.close_exception($1, $2)`, []any{note}}, err
	}))
}

func assignException(s *store.Store) http.HandlerFunc {
	return moveException(s, moveFromBody(func(body exceptionAssigneeRequest) (moveCall, error) {
		user, err := body.assignee()
		return moveCall{`SELECT app.assign_exception($1, $2)`, []any{user}}, err
	}))
}

func (b exceptionAssigneeRequest) assignee() (*uuid.UUID, error) {
	if b.UserID == nil {
		return nil, invalid("userId", "is required")
	}
	if string(b.UserID) == "null" {
		return nil, nil
	}
	var raw string
	if err := json.Unmarshal(b.UserID, &raw); err != nil {
		return nil, invalid("userId", "must be a uuid")
	}
	id, err := uuidField("userId", raw)
	if err != nil {
		return nil, err
	}
	return &id, nil
}

func moveException(s *store.Store, parse exceptionMove) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		id, ok := pathID(w, r, "exceptionID")
		if !ok {
			return
		}
		call, ok := parse(w, r)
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
			if _, err := tx.Exec(ctx, call.sql, append([]any{id}, call.args...)...); err != nil {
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
