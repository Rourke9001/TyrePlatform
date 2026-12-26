CREATE OR REPLACE FUNCTION app.estate_valuation(p_as_at date, p_level text DEFAULT NULL::text, p_depot uuid DEFAULT NULL::uuid, p_own_depots boolean DEFAULT false)
 RETURNS TABLE(tenant_id uuid, level text, key_name text, location_class text, tyre_count bigint, actual_count bigint, estimated_count bigint, unvalued_count bigint, casing_unvalued_count bigint, tread_value numeric, casing_value numeric, total_value numeric, casing_actual_count bigint, casing_estimated_count bigint, casing_audit_count bigint)
 LANGUAGE sql
 STABLE
AS $function$
  SELECT e.*
    FROM (
      SELECT app.current_tenant_id() AS tenant_id,
             CASE WHEN GROUPING(t.fleet_number) = 0 THEN 'VEHICLE'
                  WHEN GROUPING(t.depot_name) = 0 THEN 'DEPOT'
                  WHEN GROUPING(t.size_name) = 0 THEN 'SIZE'
                  WHEN GROUPING(t.brand_name) = 0 THEN 'BRAND'
                  WHEN GROUPING(t.pattern_name) = 0 THEN 'PATTERN'
                  WHEN GROUPING(v.operating_group_id) = 0 THEN 'OPERATING_GROUP'
                  ELSE 'TENANT' END AS level,
             COALESCE(t.fleet_number, t.depot_name, t.size_name, t.brand_name, t.pattern_name, g.name),
             CASE WHEN GROUPING(t.state) = 1 THEN 'ALL' ELSE t.state::text END,
             count(*),
             count(*) FILTER (WHERE t.valuation_basis = 'ACTUAL'),
             count(*) FILTER (WHERE t.valuation_basis = 'ESTIMATED'),
             count(*) FILTER (WHERE t.tread_value IS NULL),
             count(*) FILTER (WHERE t.casing_value IS NULL),
             sum(t.tread_value),
             sum(t.casing_value),
             CASE WHEN sum(t.tread_value) IS NOT NULL OR sum(t.casing_value) IS NOT NULL
                  THEN COALESCE(sum(t.tread_value), 0) + COALESCE(sum(t.casing_value), 0) END,
             count(*) FILTER (WHERE t.casing_basis = 'ACTUAL'),
             count(*) FILTER (WHERE t.casing_basis = 'ESTIMATED'),
             count(*) FILTER (WHERE t.casing_basis = 'AUDIT')
        FROM app.tyre_valuation_asof(p_as_at) t
        LEFT JOIN app.vehicle v         ON v.tenant_id = t.tenant_id AND v.id = t.vehicle_id
        LEFT JOIN app.operating_group g ON g.tenant_id = v.tenant_id AND g.id = v.operating_group_id
       WHERE t.tenant_id = app.current_tenant_id()
         AND t.state NOT IN ('SCRAPPED', 'LOST', 'SOLD')
         AND (p_depot IS NULL OR t.depot_id = p_depot)
         AND (NOT p_own_depots OR t.depot_id IN (SELECT a.depot_id FROM app.v_actor_depot a))
       GROUP BY GROUPING SETS ((t.fleet_number), (t.depot_name), (t.size_name), (t.brand_name), (t.pattern_name),
                               (v.operating_group_id, g.name), ()),
                ROLLUP(t.state)
      HAVING app.current_tenant_id() IS NOT NULL) e
   WHERE p_level IS NULL OR e.level = p_level
$function$;
