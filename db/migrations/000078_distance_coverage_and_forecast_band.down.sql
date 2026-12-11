-- 000078 down. Restores the state the up migration found (docs/lessons.md,
-- 2026-10-01).

-- CHG-062 / ADR-0010. Cost-per-km coverage is DISCLOSED, never a silent
-- average over whatever vehicles happen to have odometer readings.
CREATE OR REPLACE VIEW app.v_distance_coverage WITH (security_invoker = true) AS
SELECT v.tenant_id,
       count(*)                                                        AS vehicles_total,
       count(*) FILTER (WHERE o.readings > 1)                          AS vehicles_with_distance,
       count(*) FILTER (WHERE o.readings IS NULL OR o.readings <= 1)   AS vehicles_without_distance,
       round(100.0 * count(*) FILTER (WHERE o.readings > 1) / NULLIF(count(*), 0), 1)
                                                                       AS coverage_pct
  FROM app.vehicle v
  LEFT JOIN LATERAL (
        SELECT count(*) AS readings FROM app.vehicle_odometer_reading r
         WHERE r.vehicle_id = v.id) o ON true
 WHERE v.status = 'ACTIVE'
 GROUP BY v.tenant_id;
