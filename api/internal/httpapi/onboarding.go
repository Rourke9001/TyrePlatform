package httpapi

import (
	"fmt"
	"net/http"

	"github.com/jackc/pgx/v5"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/store"
)

type onboardingProgressJSON struct {
	UnitCount         int   `json:"unitCount"`
	PositionsExpected int64 `json:"positionsExpected"`
	TyresFitted       int64 `json:"tyresFitted"`
	PctFitted         *int  `json:"pctFitted"`
}

// onboardingProgress is the units list's fleet figure (FR-TYR-034 as
// amended). It covers the units the viewer sees, the list's own relation
// (U277 answer 2, spec lead's call 11), so it takes no ?depot=. The sums and
// the percentage are this statement's columns; Go relays them.
func onboardingProgress(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		var out onboardingProgressJSON
		ok := withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := require(a, auth.ViewFleet); err != nil {
				return err
			}
			err := tx.QueryRow(ctx, `
				SELECT count(*)::int,
				       COALESCE(sum(t.positions_expected), 0)::bigint,
				       COALESCE(sum(t.tyres_fitted), 0)::bigint,
				       app.pct_fitted(COALESCE(sum(t.tyres_fitted), 0)::bigint,
				                      COALESCE(sum(t.positions_expected), 0)::bigint)
				  FROM app.v_unit_tyres_fitted t
				 WHERE EXISTS (SELECT 1 FROM `+unitSource(a)+` s WHERE s.id = t.vehicle_id)`).
				Scan(&out.UnitCount, &out.PositionsExpected, &out.TyresFitted, &out.PctFitted)
			if err != nil {
				return fmt.Errorf("summing tyres fitted: %w", err)
			}
			return nil
		})
		if !ok {
			return
		}
		writeJSON(ctx, w, out)
	}
}
