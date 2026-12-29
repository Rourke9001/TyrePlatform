package httpapi

import (
	"context"
	"errors"
	"fmt"
	"net/http"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/store"
)

type depotJSON struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Type string `json:"type"`
}

type operatingGroupJSON struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

func listDepots(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		depotType := r.URL.Query().Get("type")
		out := []depotJSON{}
		ok := withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.ViewFleet); err != nil {
				return err
			}
			sql := `SELECT id, name, type::text FROM app.depot WHERE active = true`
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

func listOperatingGroups(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		out := []operatingGroupJSON{}
		ok := withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.ViewFleet); err != nil {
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

func refuseUnlessDepotOrStore(ctx context.Context, tx pgx.Tx, id string) error {
	return refuseUnless(ctx, tx, "active AND type IN ('DEPOT', 'STORE')", "app.depot", id, "depot or store")
}

func refuseClosedGroup(ctx context.Context, tx pgx.Tx, id string) error {
	return refuseUnless(ctx, tx, "active", "app.operating_group", id, "operating group")
}

func refuseClosedLayout(ctx context.Context, tx pgx.Tx, id string) error {
	return refuseUnless(ctx, tx, "active", "app.axle_configuration", id, "axle layout")
}

func refuseUnless(ctx context.Context, tx pgx.Tx, choosable, table, id, kind string) error {
	var name string
	err := tx.QueryRow(ctx,
		`SELECT name FROM `+table+` WHERE id = NULLIF($1, '')::uuid AND NOT (`+choosable+`)`, id).Scan(&name)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("checking %s %s: %w", kind, id, err)
	}
	return refusalError{refusal{
		status:  http.StatusUnprocessableEntity,
		code:    codeInvalidSubmission,
		message: name + " is not an active " + kind,
	}}
}
