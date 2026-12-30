package httpapi

import (
	"context"
	"errors"
	"fmt"
	"net/http"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"tyreplatform/api/internal/auth"
)

func unitSource(a auth.Actor) string {
	if a.Scope() == auth.ScopeTenant {
		return `app.vehicle`
	}
	return `app.v_depot_vehicle`
}

type unitLock string

const (
	lockForShare       unitLock = "FOR SHARE"
	lockForNoKeyUpdate unitLock = "FOR NO KEY UPDATE"
	lockForUpdate      unitLock = "FOR UPDATE"
)

// FOR UPDATE could deadlock with a write that locks a tyre before its unit.
func lockUnitInScope(ctx context.Context, tx pgx.Tx, a auth.Actor, vehicleID uuid.UUID, notFound string) error {
	if a.Scope() == auth.ScopeTenant {
		return nil
	}
	return lockReachableUnit(ctx, tx, a, vehicleID, lockForShare, notFound)
}

func lockUnitBehind(ctx context.Context, tx pgx.Tx, a auth.Actor, selectUnitByRecordID string, recordID uuid.UUID, notFound string) error {
	if a.Scope() == auth.ScopeTenant {
		return nil
	}
	var unit uuid.UUID
	err := tx.QueryRow(ctx, selectUnitByRecordID, recordID).Scan(&unit)
	if errors.Is(err, pgx.ErrNoRows) {
		return refusalError{refusal{status: http.StatusNotFound, code: codeNotFound, message: notFound}}
	}
	if err != nil {
		return fmt.Errorf("resolving the unit behind record %s: %w", recordID, err)
	}
	return lockUnitInScope(ctx, tx, a, unit, notFound)
}

// The first check keeps a request from waiting for a unit outside the actor's depots.
// Postgres does not run it again after a wait, so a second statement does.
func lockReachableUnit(ctx context.Context, tx pgx.Tx, a auth.Actor, vehicleID uuid.UUID, lock unitLock, notFound string) error {
	locked, err := tx.Exec(ctx, `
		SELECT FROM app.vehicle v
		 WHERE v.id = $1
		   AND EXISTS (SELECT 1 FROM `+unitSource(a)+` s WHERE s.id = v.id)
		   `+string(lock)+` OF v`, vehicleID)
	if err != nil {
		return fmt.Errorf("locking unit %s: %w", vehicleID, err)
	}
	if locked.RowsAffected() == 0 {
		return refusalError{refusal{status: http.StatusNotFound, code: codeNotFound, message: notFound}}
	}
	return checkUnitInScope(ctx, tx, a, vehicleID, notFound)
}

// For a write that locks several units in id order, where locking one of them
// first could deadlock. The second check runs under the write's own locks, so a
// unit that left the actor's depots after the first is refused.
func withUnitInScope(ctx context.Context, tx pgx.Tx, a auth.Actor, vehicleID uuid.UUID, notFound string, write func() error) error {
	if a.Scope() == auth.ScopeTenant {
		return write()
	}
	if err := checkUnitInScope(ctx, tx, a, vehicleID, notFound); err != nil {
		return err
	}
	if err := write(); err != nil {
		return err
	}
	return checkUnitInScope(ctx, tx, a, vehicleID, notFound)
}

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

func unitScope(a auth.Actor, vehicleCol string) string {
	return ` AND EXISTS (SELECT 1 FROM ` + unitSource(a) + ` sv WHERE sv.id = ` + vehicleCol + `)` +
		` AND ($1::uuid IS NULL OR EXISTS (SELECT 1 FROM app.vehicle dv WHERE dv.id = ` + vehicleCol + ` AND dv.home_depot_id = $1))`
}

const ownDepotRows = `v.depot_id IN (SELECT depot_id FROM app.v_actor_depot)`

func aggregateScope(a auth.Actor) string {
	if a.Scope() == auth.ScopeTenant {
		return ` AND (($1::uuid IS NULL AND v.level = 'TENANT') OR ($1::uuid IS NOT NULL AND v.level = 'DEPOT' AND v.depot_id = $1))`
	}
	return ` AND v.level = 'DEPOT' AND ` + ownDepotRows + ` AND ($1::uuid IS NULL OR v.depot_id = $1)`
}

type scopeJSON struct {
	Level      string     `json:"level"`
	DepotCount int        `json:"depotCount"`
	Depot      *uuid.UUID `json:"depot"`
}

func scopeFor(a auth.Actor, depot *uuid.UUID) scopeJSON {
	switch {
	case depot != nil:
		return scopeJSON{Level: "DEPOT", DepotCount: 1, Depot: depot}
	case a.Scope() == auth.ScopeTenant:
		return scopeJSON{Level: "TENANT"}
	default:
		return scopeJSON{Level: "DEPOTS", DepotCount: len(a.DepotIDs)}
	}
}

func depotRowsScope(a auth.Actor) string {
	sql := ` AND v.level = 'DEPOT' AND ($1::uuid IS NULL OR v.depot_id = $1)`
	if a.Scope() != auth.ScopeTenant {
		sql += ` AND ` + ownDepotRows
	}
	return sql
}
