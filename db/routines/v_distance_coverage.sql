CREATE OR REPLACE VIEW app.v_distance_coverage WITH (security_invoker = true) AS
SELECT v.tenant_id,
    count(*) AS vehicles_total,
    count(*) FILTER (WHERE m.vehicle_id IS NOT NULL) AS vehicles_with_distance,
    count(*) FILTER (WHERE m.vehicle_id IS NULL) AS vehicles_without_distance,
    round(100.0 * count(*) FILTER (WHERE m.vehicle_id IS NOT NULL)::numeric / NULLIF(count(*), 0)::numeric, 1) AS coverage_pct
   FROM app.vehicle v
     LEFT JOIN ( SELECT DISTINCT w.vehicle_id
           FROM app.v_tyre_wear_rate w
          WHERE w.wear_rate_status = 'MEASURED'::text) m ON m.vehicle_id = v.id
  WHERE v.status = 'ACTIVE'::app.vehicle_status
  GROUP BY v.tenant_id;
