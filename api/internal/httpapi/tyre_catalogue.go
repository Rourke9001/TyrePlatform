package httpapi

import (
	"context"
	"fmt"
	"net/http"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"tyreplatform/api/internal/auth"
	"tyreplatform/api/internal/store"
)

type catalogueEntryJSON struct {
	ID                  uuid.UUID  `json:"id"`
	Name                string     `json:"name"`
	PlatformCatalogueID *uuid.UUID `json:"platformCatalogueId"`
}

type cataloguePatternJSON struct {
	ID                  uuid.UUID  `json:"id"`
	Name                string     `json:"name"`
	BrandID             *uuid.UUID `json:"brandId"`
	AppliesTo           string     `json:"appliesTo"`
	PlatformCatalogueID *uuid.UUID `json:"platformCatalogueId"`
}

type tyreCatalogueJSON struct {
	Sizes    []catalogueEntryJSON   `json:"sizes"`
	Brands   []catalogueEntryJSON   `json:"brands"`
	Patterns []cataloguePatternJSON `json:"patterns"`
}

func listTyreCatalogue(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		var out tyreCatalogueJSON
		ok := withActor(w, r, s, func(tx pgx.Tx, a auth.Actor) error {
			if err := requireCapability(a, auth.ViewFleet); err != nil {
				return err
			}
			var err error
			out, err = loadTyreCatalogue(ctx, tx)
			return err
		})
		if !ok {
			return
		}
		writeJSON(ctx, w, out)
	}
}

func loadTyreCatalogue(ctx context.Context, tx pgx.Tx) (tyreCatalogueJSON, error) {
	var out tyreCatalogueJSON
	var err error
	if out.Sizes, err = loadCatalogueEntries(ctx, tx, "sizes",
		`SELECT id, name, platform_catalogue_id FROM app.tyre_size WHERE active ORDER BY length(name), name`); err != nil {
		return out, err
	}
	if out.Brands, err = loadCatalogueEntries(ctx, tx, "brands",
		`SELECT id, name, platform_catalogue_id FROM app.tyre_brand WHERE active ORDER BY length(name), name`); err != nil {
		return out, err
	}
	out.Patterns, err = loadCataloguePatterns(ctx, tx)
	return out, err
}

func loadCatalogueEntries(ctx context.Context, tx pgx.Tx, what, sql string) ([]catalogueEntryJSON, error) {
	rows, err := tx.Query(ctx, sql)
	if err != nil {
		return nil, fmt.Errorf("listing tyre %s: %w", what, err)
	}
	defer rows.Close()
	out := []catalogueEntryJSON{}
	for rows.Next() {
		var e catalogueEntryJSON
		if err := rows.Scan(&e.ID, &e.Name, &e.PlatformCatalogueID); err != nil {
			return nil, fmt.Errorf("scanning tyre %s: %w", what, err)
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

func loadCataloguePatterns(ctx context.Context, tx pgx.Tx) ([]cataloguePatternJSON, error) {
	rows, err := tx.Query(ctx, `
		SELECT p.id, p.name, p.brand_id, p.applies_to, p.platform_catalogue_id
		  FROM app.tyre_pattern p
		 WHERE p.active
		   AND (p.brand_id IS NULL
		        OR EXISTS (SELECT 1 FROM app.tyre_brand b WHERE b.id = p.brand_id AND b.active))
		 ORDER BY length(p.name), p.name`)
	if err != nil {
		return nil, fmt.Errorf("listing tyre patterns: %w", err)
	}
	defer rows.Close()
	out := []cataloguePatternJSON{}
	for rows.Next() {
		var p cataloguePatternJSON
		if err := rows.Scan(&p.ID, &p.Name, &p.BrandID, &p.AppliesTo, &p.PlatformCatalogueID); err != nil {
			return nil, fmt.Errorf("scanning tyre pattern: %w", err)
		}
		out = append(out, p)
	}
	return out, rows.Err()
}
