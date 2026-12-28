CREATE OR REPLACE FUNCTION app.reading_findings(p_reading uuid, p_wheel uuid DEFAULT NULL::uuid)
 RETURNS TABLE(rule_code text, tyre_id uuid, position_code text, tyre_id_2 uuid, position_code_2 text, measure_mm numeric, measure_pct numeric, threshold_mm numeric, threshold_pct numeric, detail jsonb)
 LANGUAGE sql
 STABLE
AS $function$
-- Each OFFSET 0 keeps Postgres from folding its subquery in. Folded, a setting is asked for once for
-- each use, and on old statistics the lookups join each other before they join the one reading.
WITH sheet AS (
  SELECT r.tenant_id, r.vehicle_id, r.inspection_id, i.submitted_at, r.tyre_id, p.code AS position_code, p.axle_number,
         p.side, p.slot, p.is_spare, r.governing_tread_mm AS tread_mm, m.width_spread_mm, m.measurements,
         m.orientation_known, r.pressure_kpa, r.pressure_temperature, r.damage_flag, r.damage_type, r.note,
         (thr.p).retread_threshold_mm AS removal_mm, (thr.p).warning_threshold_mm AS warning_mm,
         (tgt.p).target_kpa AS target_kpa,
         100::numeric - (tgt.p).critical_under_pct AS critical_pct,
         100::numeric - (tgt.p).warn_under_pct AS warn_pct,
         CASE WHEN (tgt.p).target_kpa > 0
              THEN r.pressure_kpa::numeric * 100.0 / (tgt.p).target_kpa::numeric END AS pct,
         (app.config_for(r.tenant_id, 'width_spread_warn_mm', i.submitted_at) #>> '{}')::numeric AS spread_warn_mm
    FROM (SELECT * FROM app.reading WHERE id = p_reading AND tyre_id IS NOT NULL OFFSET 0) r
   CROSS JOIN LATERAL (SELECT x.submitted_at FROM app.inspection x
                        WHERE x.tenant_id = r.tenant_id AND x.id = r.inspection_id AND x.state <> 'VOIDED'
                        OFFSET 0) i
   CROSS JOIN LATERAL (SELECT x.* FROM app.position x
                        WHERE x.tenant_id = r.tenant_id AND x.id = COALESCE(p_wheel, r.position_id) OFFSET 0) p
   CROSS JOIN LATERAL (SELECT x.size_id FROM app.tyre x
                        WHERE x.tenant_id = r.tenant_id AND x.id = r.tyre_id OFFSET 0) t
   CROSS JOIN LATERAL (SELECT max(x.tread_mm) - min(x.tread_mm) AS width_spread_mm,
                              array_agg(x.tread_mm ORDER BY x.ordinal) AS measurements,
                              bool_and(x.orientation_known) AS orientation_known
                         FROM app.reading_measurement x WHERE x.tenant_id = r.tenant_id AND x.reading_id = r.id) m
   CROSS JOIN LATERAL (SELECT app.threshold_policy_for(r.tenant_id, NULL, NULL, i.submitted_at) AS p OFFSET 0) thr
   CROSS JOIN LATERAL (SELECT app.target_pressure_for(r.tenant_id, t.size_id, p.axle_class, i.submitted_at) AS p
                       OFFSET 0) tgt)
SELECT CASE WHEN s.is_spare THEN 'FR-EXC-038' ELSE 'FR-EXC-020' END, s.tyre_id, s.position_code, NULL::uuid, NULL::text,
       s.tread_mm, NULL::numeric, s.removal_mm, NULL::numeric,
       jsonb_build_object('measurements', s.measurements, 'pressure_kpa', s.pressure_kpa,
                          'target_kpa', s.target_kpa, 'pressure_temperature', s.pressure_temperature)
  FROM sheet s
 WHERE s.tread_mm <= s.removal_mm
UNION ALL
SELECT 'FR-EXC-021', s.tyre_id, s.position_code, NULL, NULL, s.tread_mm, NULL, s.warning_mm, NULL,
       jsonb_build_object('measurements', s.measurements, 'removal_threshold_mm', s.removal_mm)
  FROM sheet s
 WHERE NOT s.is_spare AND s.tread_mm > s.removal_mm AND s.tread_mm < s.warning_mm
UNION ALL
SELECT 'FR-EXC-022', s.tyre_id, s.position_code, NULL, NULL, NULL, s.pct, NULL, s.critical_pct,
       jsonb_build_object('pressure_kpa', s.pressure_kpa, 'target_kpa', s.target_kpa,
                          'pressure_temperature', s.pressure_temperature)
  FROM sheet s
 WHERE s.pct < s.critical_pct
UNION ALL
SELECT 'FR-EXC-023', s.tyre_id, s.position_code, NULL, NULL, NULL, s.pct, NULL, s.warn_pct,
       jsonb_build_object('pressure_kpa', s.pressure_kpa, 'target_kpa', s.target_kpa,
                          'pressure_temperature', s.pressure_temperature)
  FROM sheet s
 WHERE s.pct >= s.critical_pct AND s.pct < s.warn_pct
UNION ALL
SELECT 'FR-EXC-035', s.tyre_id, s.position_code, NULL, NULL, s.width_spread_mm, NULL, s.spread_warn_mm, NULL,
       jsonb_build_object('measurements', s.measurements, 'orientation_known', s.orientation_known)
  FROM sheet s
 WHERE s.width_spread_mm >= s.spread_warn_mm
UNION ALL
SELECT 'FR-EXC-028', s.tyre_id, s.position_code, NULL, NULL, NULL, NULL, NULL, NULL,
       jsonb_build_object('damage_type', s.damage_type, 'note', s.note)
  FROM sheet s
 WHERE s.damage_flag
UNION ALL
SELECT 'FR-EXC-036', pair.outer_tyre, pair.outer_code, pair.inner_tyre, pair.inner_code,
       abs(pair.outer_mm - pair.inner_mm), NULL, cfg.warn_mm, NULL,
       jsonb_build_object('outer_mm', pair.outer_mm, 'inner_mm', pair.inner_mm, 'tyre_id_2', pair.inner_tyre)
  FROM sheet s
  JOIN app.reading m ON m.tenant_id = s.tenant_id AND m.inspection_id = s.inspection_id AND m.vehicle_id = s.vehicle_id
  JOIN app.position mp ON mp.tenant_id = s.tenant_id AND mp.id = m.position_id
       AND mp.axle_number = s.axle_number AND mp.side = s.side
       AND mp.slot = CASE s.slot WHEN 'OUTER' THEN 'INNER' WHEN 'INNER' THEN 'OUTER' END::app.fitment_slot
 CROSS JOIN LATERAL (
       SELECT s.tyre_id, s.position_code, s.tread_mm, m.tyre_id, mp.code, m.governing_tread_mm WHERE s.slot = 'OUTER'
       UNION ALL
       SELECT m.tyre_id, mp.code, m.governing_tread_mm, s.tyre_id, s.position_code, s.tread_mm WHERE s.slot = 'INNER'
       ) pair(outer_tyre, outer_code, outer_mm, inner_tyre, inner_code, inner_mm)
 CROSS JOIN LATERAL (SELECT (app.config_for(s.tenant_id, 'dual_mate_warn_mm', s.submitted_at) #>> '{}')::numeric AS warn_mm
                     OFFSET 0) cfg
 WHERE pair.outer_tyre IS NOT NULL AND abs(pair.outer_mm - pair.inner_mm) >= cfg.warn_mm
$function$;

REVOKE ALL ON FUNCTION app.reading_findings FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.reading_findings TO app_rw;
