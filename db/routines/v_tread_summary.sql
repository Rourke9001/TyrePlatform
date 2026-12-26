CREATE OR REPLACE VIEW app.v_tread_summary WITH (security_invoker = true) AS
SELECT tenant_id,
        CASE
            WHEN GROUPING(fleet_number) = 0 THEN 'VEHICLE'::text
            WHEN GROUPING(depot_name) = 0 THEN 'DEPOT'::text
            ELSE 'TENANT'::text
        END AS level,
    COALESCE(fleet_number, depot_name) AS key_name,
        CASE
            WHEN GROUPING(is_spare) = 1 THEN 'ALL'::text
            WHEN is_spare THEN 'SPARE'::text
            ELSE 'RUNNING'::text
        END AS position_class,
    count(*)::integer AS tyre_count,
    sum(current_tread_mm) AS total_tread_mm,
    round(avg(current_tread_mm), 2) AS avg_tread_mm,
    depot_id
   FROM app.v_fitted_tread
  WHERE current_tread_mm IS NOT NULL
  GROUP BY tenant_id, GROUPING SETS ((fleet_number), (depot_id, depot_name), ()), ROLLUP(is_spare);
