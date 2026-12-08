-- ============================================================================
--  The estate valuation by operating group, and tread band labels from their
--  bounds (TYRE-292, TYRE-270)
--  Implements: FR-RPT-017, FR-VEH-040, FR-VEH-041, FR-VAL-010 to FR-VAL-013,
--  FR-CFG-030 to FR-CFG-032 as amended (U281). Design:
--  docs/superpowers/specs/2026-12-08-estate-group-rollup-and-band-labels-design.md
-- ============================================================================
-- A view and a function replaced in place; no row is written. Suite section
-- 89 pins the group level, section 19 the labels.

-- CREATE OR REPLACE keeps the view's oid and grants; security_invoker is
-- restated because the command resets every option it does not carry (rule 1;
-- db/CLAUDE.md, Adding a view).
-- Each join is on a primary key and names its tenant, so no tyre is counted
-- twice and the group rows sum to the tenant row (FR-RPT-017, rule 1).
-- A tyre in no group, on a unit without one or on no unit, is the level's
-- NULL-key row, as every level's unkeyed tyres are (U147 B25, FR-VAL-012).
-- The level carries no English: the screen that first shows it names that
-- row (U280).
-- Tags are many to many, so no tag table is joined at any level (FR-VEH-041).
CREATE OR REPLACE VIEW app.v_estate_valuation WITH (security_invoker = true) AS
SELECT t.tenant_id,
       CASE WHEN GROUPING(t.fleet_number) = 0 THEN 'VEHICLE'
            WHEN GROUPING(t.depot_name)   = 0 THEN 'DEPOT'
            WHEN GROUPING(t.size_name)    = 0 THEN 'SIZE'
            WHEN GROUPING(t.brand_name)   = 0 THEN 'BRAND'
            WHEN GROUPING(t.pattern_name) = 0 THEN 'PATTERN'
            WHEN GROUPING(v.operating_group_id) = 0 THEN 'OPERATING_GROUP'
            ELSE 'TENANT' END AS level,
       COALESCE(t.fleet_number, t.depot_name, t.size_name, t.brand_name, t.pattern_name, g.name) AS key_name,
       CASE WHEN GROUPING(t.state) = 1 THEN 'ALL' ELSE t.state::text END AS location_class,
       count(*)                                              AS tyre_count,
       count(*) FILTER (WHERE t.valuation_basis = 'ACTUAL')    AS actual_count,
       count(*) FILTER (WHERE t.valuation_basis = 'ESTIMATED') AS estimated_count,
       count(*) FILTER (WHERE t.tread_value IS NULL)           AS unvalued_count,
       count(*) FILTER (WHERE t.casing_value IS NULL)          AS casing_unvalued_count,
       sum(t.tread_value)                                    AS tread_value,
       sum(t.casing_value)                                   AS casing_value,
       CASE WHEN sum(t.tread_value) IS NULL AND sum(t.casing_value) IS NULL THEN NULL
            ELSE COALESCE(sum(t.tread_value), 0) + COALESCE(sum(t.casing_value), 0)
       END                                                   AS total_value,
       count(*) FILTER (WHERE t.casing_basis = 'ACTUAL')       AS casing_actual_count,
       count(*) FILTER (WHERE t.casing_basis = 'ESTIMATED')    AS casing_estimated_count,
       count(*) FILTER (WHERE t.casing_basis = 'AUDIT')        AS casing_audit_count
  FROM app.v_tyre_valuation t
  LEFT JOIN app.vehicle v         ON v.tenant_id = t.tenant_id AND v.id = t.vehicle_id
  LEFT JOIN app.operating_group g ON g.tenant_id = v.tenant_id AND g.id = v.operating_group_id
 WHERE t.state NOT IN ('SCRAPPED', 'LOST', 'SOLD')
 GROUP BY t.tenant_id,
          GROUPING SETS ((t.fleet_number), (t.depot_name), (t.size_name),
                         (t.brand_name), (t.pattern_name),
                         (v.operating_group_id, g.name), ()),
          ROLLUP(t.state);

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
