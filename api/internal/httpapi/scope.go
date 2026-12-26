package httpapi

import (
	"github.com/google/uuid"

	"tyreplatform/api/internal/auth"
)

func unitScope(a auth.Actor, vehicleCol string) string {
	return ` AND EXISTS (SELECT 1 FROM ` + unitSource(a) + ` sv WHERE sv.id = ` + vehicleCol + `)` +
		` AND ($1::uuid IS NULL OR EXISTS (SELECT 1 FROM app.vehicle dv WHERE dv.id = ` + vehicleCol + ` AND dv.home_depot_id = $1))`
}

type depotKey int

const (
	depotByID depotKey = iota
	depotByName
)

func aggregateScope(a auth.Actor, k depotKey) string {
	col, own, named := "v.depot_id", "(SELECT depot_id FROM app.v_actor_depot)", "$1::uuid"
	if k == depotByName {
		col = "v.key_name"
		own = "(SELECT d.name FROM app.depot d JOIN app.v_actor_depot ad ON ad.depot_id = d.id)"
		named = "(SELECT name FROM app.depot WHERE id = $1)"
	}
	if a.Scope() == auth.ScopeTenant {
		return ` AND (($1::uuid IS NULL AND v.level = 'TENANT') OR ($1::uuid IS NOT NULL AND v.level = 'DEPOT' AND ` + col + ` = ` + named + `))`
	}
	return ` AND v.level = 'DEPOT' AND ` + col + ` IN ` + own + ` AND ($1::uuid IS NULL OR ` + col + ` = ` + named + `)`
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

func depotRowsScope(a auth.Actor, k depotKey) string {
	col, own, named := "v.depot_id", "(SELECT depot_id FROM app.v_actor_depot)", "$1::uuid"
	if k == depotByName {
		col = "v.key_name"
		own = "(SELECT d.name FROM app.depot d JOIN app.v_actor_depot ad ON ad.depot_id = d.id)"
		named = "(SELECT name FROM app.depot WHERE id = $1)"
	}
	sql := ` AND v.level = 'DEPOT' AND ($1::uuid IS NULL OR ` + col + ` = ` + named + `)`
	if a.Scope() != auth.ScopeTenant {
		sql += ` AND ` + col + ` IN ` + own
	}
	return sql
}
