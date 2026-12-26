CREATE OR REPLACE VIEW app.v_casing_value_at_risk WITH (security_invoker = true) AS
SELECT r.tenant_id,
        CASE
            WHEN GROUPING(r.depot_id) = 0 THEN 'DEPOT'::text
            ELSE 'TENANT'::text
        END AS level,
    r.depot_id,
    d.name AS key_name,
        CASE
            WHEN r.is_spare THEN 'SPARE'::text
            ELSE 'RUNNING'::text
        END AS position_class,
    count(*) AS tyre_count,
    count(*) FILTER (WHERE r.casing_basis = 'ACTUAL'::text) AS actual_count,
    count(*) FILTER (WHERE r.casing_basis = ANY (ARRAY['ESTIMATED'::text, 'AUDIT'::text])) AS estimated_or_audit_count,
    count(*) FILTER (WHERE r.casing_basis = 'AUDIT'::text) AS audit_count,
    count(*) FILTER (WHERE r.casing_value IS NULL) AS unvalued_count,
    sum(r.casing_value) AS casing_value_at_risk
   FROM app.v_tyre_at_risk r
     LEFT JOIN app.depot d ON d.id = r.depot_id
  GROUP BY r.tenant_id, r.is_spare, GROUPING SETS ((r.depot_id, d.name), ());
