package httpapi

import (
	"github.com/google/uuid"

	"tyreplatform/api/internal/auth"
)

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
