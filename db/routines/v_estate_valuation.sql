CREATE OR REPLACE VIEW app.v_estate_valuation WITH (security_invoker = true) AS
SELECT t.tenant_id,
        CASE
            WHEN GROUPING(t.fleet_number) = 0 THEN 'VEHICLE'::text
            WHEN GROUPING(t.depot_name) = 0 THEN 'DEPOT'::text
            WHEN GROUPING(t.size_name) = 0 THEN 'SIZE'::text
            WHEN GROUPING(t.brand_name) = 0 THEN 'BRAND'::text
            WHEN GROUPING(t.pattern_name) = 0 THEN 'PATTERN'::text
            WHEN GROUPING(v.operating_group_id) = 0 THEN 'OPERATING_GROUP'::text
            ELSE 'TENANT'::text
        END AS level,
    COALESCE(t.fleet_number, t.depot_name, t.size_name, t.brand_name, t.pattern_name, g.name) AS key_name,
        CASE
            WHEN GROUPING(t.state) = 1 THEN 'ALL'::text
            ELSE t.state::text
        END AS location_class,
    count(*) AS tyre_count,
    count(*) FILTER (WHERE t.valuation_basis = 'ACTUAL'::text) AS actual_count,
    count(*) FILTER (WHERE t.valuation_basis = 'ESTIMATED'::text) AS estimated_count,
    count(*) FILTER (WHERE t.tread_value IS NULL) AS unvalued_count,
    count(*) FILTER (WHERE t.casing_value IS NULL) AS casing_unvalued_count,
    sum(t.tread_value) AS tread_value,
    sum(t.casing_value) AS casing_value,
        CASE
            WHEN sum(t.tread_value) IS NULL AND sum(t.casing_value) IS NULL THEN NULL::numeric
            ELSE COALESCE(sum(t.tread_value), 0::numeric) + COALESCE(sum(t.casing_value), 0::numeric)
        END AS total_value,
    count(*) FILTER (WHERE t.casing_basis = 'ACTUAL'::text) AS casing_actual_count,
    count(*) FILTER (WHERE t.casing_basis = 'ESTIMATED'::text) AS casing_estimated_count,
    count(*) FILTER (WHERE t.casing_basis = 'AUDIT'::text) AS casing_audit_count
   FROM app.v_tyre_valuation t
     LEFT JOIN app.vehicle v ON v.tenant_id = t.tenant_id AND v.id = t.vehicle_id
     LEFT JOIN app.operating_group g ON g.tenant_id = v.tenant_id AND g.id = v.operating_group_id
  WHERE t.state <> ALL (ARRAY['SCRAPPED'::app.tyre_state, 'LOST'::app.tyre_state, 'SOLD'::app.tyre_state])
  GROUP BY t.tenant_id, GROUPING SETS ((t.fleet_number), (t.depot_name), (t.size_name), (t.brand_name), (t.pattern_name), (v.operating_group_id, g.name), ()), ROLLUP(t.state);
