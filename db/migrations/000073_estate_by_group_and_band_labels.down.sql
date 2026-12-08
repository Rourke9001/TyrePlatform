-- 000073 down. Restores the state the up migration found (docs/lessons.md,
-- 2026-09-15): app.v_estate_valuation as 000049 defined it and
-- app.tread_band_list as 000007 did, which no later migration altered.
-- CREATE OR REPLACE keeps the view's default grant from 000001.

CREATE OR REPLACE VIEW app.v_estate_valuation WITH (security_invoker = true) AS
SELECT tenant_id,
       CASE WHEN GROUPING(fleet_number) = 0 THEN 'VEHICLE'
            WHEN GROUPING(depot_name)   = 0 THEN 'DEPOT'
            WHEN GROUPING(size_name)    = 0 THEN 'SIZE'
            WHEN GROUPING(brand_name)   = 0 THEN 'BRAND'
            WHEN GROUPING(pattern_name) = 0 THEN 'PATTERN'
            ELSE 'TENANT' END AS level,
       COALESCE(fleet_number, depot_name, size_name, brand_name, pattern_name) AS key_name,
       CASE WHEN GROUPING(state) = 1 THEN 'ALL' ELSE state::text END AS location_class,
       count(*)                                            AS tyre_count,
       count(*) FILTER (WHERE valuation_basis = 'ACTUAL')    AS actual_count,
       count(*) FILTER (WHERE valuation_basis = 'ESTIMATED') AS estimated_count,
       count(*) FILTER (WHERE tread_value IS NULL)           AS unvalued_count,
       count(*) FILTER (WHERE casing_value IS NULL)          AS casing_unvalued_count,
       sum(tread_value)                                    AS tread_value,
       sum(casing_value)                                   AS casing_value,
       CASE WHEN sum(tread_value) IS NULL AND sum(casing_value) IS NULL THEN NULL
            ELSE COALESCE(sum(tread_value), 0) + COALESCE(sum(casing_value), 0)
       END                                                 AS total_value,
       count(*) FILTER (WHERE casing_basis = 'ACTUAL')       AS casing_actual_count,
       count(*) FILTER (WHERE casing_basis = 'ESTIMATED')    AS casing_estimated_count,
       count(*) FILTER (WHERE casing_basis = 'AUDIT')        AS casing_audit_count
  FROM app.v_tyre_valuation
 WHERE state NOT IN ('SCRAPPED', 'LOST', 'SOLD')
 GROUP BY tenant_id,
          GROUPING SETS ((fleet_number), (depot_name), (size_name),
                         (brand_name), (pattern_name), ()),
          ROLLUP(state);

CREATE OR REPLACE FUNCTION app.tread_band_list(p_bands jsonb)
RETURNS TABLE (ordinal int, lower_mm numeric, upper_exclusive_mm numeric, label text)
LANGUAGE sql IMMUTABLE AS $$
  SELECT row_number() OVER (ORDER BY x.lo)::int,
         x.lo,
         lead(x.lo) OVER (ORDER BY x.lo),
         CASE WHEN x.hi IS NULL THEN x.lo::text || 'mm+'
              ELSE x.lo::text || '-' || x.hi::text || 'mm' END
    FROM (SELECT (e->>0)::numeric AS lo, (e->>1)::numeric AS hi
            FROM jsonb_array_elements(p_bands) e) x
$$;
