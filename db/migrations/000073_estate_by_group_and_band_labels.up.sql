-- ============================================================================
--  The estate valuation by operating group, and tread band labels from their
--  bounds (TYRE-292, TYRE-270)
--  Implements: FR-RPT-017, FR-VEH-040, FR-VEH-041, FR-VAL-010 to FR-VAL-013,
--  FR-CFG-030 to FR-CFG-032 as amended (U281). Design:
--  docs/superpowers/specs/2026-12-08-estate-group-rollup-and-band-labels-design.md
-- ============================================================================
-- A view and a function replaced in place; no row is written. Suite section
-- 89 pins the group level, section 19 the labels.

-- The label is the band's half-open interval, so a tread at 4.5 mm is never
-- counted under words that exclude it (FR-CFG-030, FR-INS-021, U66, U280).
-- No SET clause: the planner still inlines it into app.v_tread_distribution
-- (db/CLAUDE.md, Adding a function).
-- trim_scale writes 5 and 5.0 alike, matching the dashboard's words for whole
-- and half millimetres (web/src/domain/vocabulary.ts, bandRangeLabel).
CREATE OR REPLACE FUNCTION app.tread_band_list(p_bands jsonb)
RETURNS TABLE (ordinal int, lower_mm numeric, upper_exclusive_mm numeric, label text)
LANGUAGE sql IMMUTABLE AS $$
  SELECT row_number() OVER (ORDER BY x.lo)::int,
         x.lo,
         lead(x.lo) OVER (ORDER BY x.lo),
         CASE WHEN lead(x.lo) OVER (ORDER BY x.lo) IS NULL
              THEN trim_scale(x.lo)::text || ' mm and over'
              ELSE trim_scale(x.lo)::text || ' to under '
                   || trim_scale(lead(x.lo) OVER (ORDER BY x.lo))::text || ' mm' END
    FROM (SELECT (e->>0)::numeric AS lo
            FROM jsonb_array_elements(p_bands) e) x
$$;
