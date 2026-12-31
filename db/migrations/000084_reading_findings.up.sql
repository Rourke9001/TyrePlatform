CREATE OR REPLACE FUNCTION app.reading_findings(p_reading uuid, p_wheel uuid DEFAULT NULL::uuid)
 RETURNS TABLE(rule_code text, tyre_id uuid, position_code text, tyre_id_2 uuid, position_code_2 text, measure_mm numeric, measure_pct numeric, threshold_mm numeric, threshold_pct numeric, detail jsonb)
 LANGUAGE sql
 STABLE
AS $function$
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

CREATE OR REPLACE VIEW app.v_exception WITH (security_invoker = true) AS
WITH found AS MATERIALIZED (
  SELECT r.tenant_id, x.rule_code, CASE WHEN x.rule_code = 'FR-EXC-036' THEN 'POSITION_PAIR' ELSE 'TYRE' END AS subject_type,
         x.tyre_id AS subject_id, r.vehicle_id, v.fleet_number, p.unit_label, v.home_depot_id AS depot_id, p.axle_class,
         x.position_code, x.position_code_2, p.is_spare, x.tyre_id, l.inspection_id, l.submitted_at AS observed_at,
         x.measure_mm, x.measure_pct, x.threshold_mm, x.threshold_pct, x.detail
    FROM app.v_latest_unit_inspection l
    JOIN app.reading r ON r.tenant_id = l.tenant_id AND r.vehicle_id = l.vehicle_id AND r.inspection_id = l.inspection_id
    JOIN app.position p ON p.id = r.position_id
    JOIN app.vehicle v ON v.id = r.vehicle_id
   CROSS JOIN LATERAL app.reading_findings(r.id) x
   WHERE x.rule_code <> 'FR-EXC-036' OR p.slot = 'OUTER'
  UNION ALL
  SELECT i.tenant_id, 'FR-EXC-039' AS rule_code, 'VEHICLE' AS subject_type, i.vehicle_id AS subject_id, i.vehicle_id,
         v.fleet_number, NULL AS unit_label, v.home_depot_id AS depot_id, NULL AS axle_class, NULL AS position_code,
         NULL AS position_code_2, false AS is_spare, NULL AS tyre_id, i.id AS inspection_id, i.submitted_at AS observed_at,
         NULL AS measure_mm, NULL AS measure_pct, NULL AS threshold_mm, NULL AS threshold_pct,
         jsonb_build_object('readings_with_pressure', a.readings_with_pressure, 'distinct_values', a.distinct_values) AS detail
    FROM app.v_pressure_uniformity_anomaly a
    JOIN app.inspection i ON i.id = a.inspection_id
    JOIN app.v_latest_unit_inspection l ON l.tenant_id = i.tenant_id AND l.vehicle_id = i.vehicle_id AND l.inspection_id = i.id
    JOIN app.vehicle v ON v.id = i.vehicle_id
   WHERE a.suspected_transcription)
SELECT f.tenant_id, f.rule_code, er.name AS rule_name, er.severity, er.severity = 'CRITICAL'::app.severity AS urgent,
       f.subject_type, f.subject_id, f.vehicle_id, f.fleet_number, f.unit_label, f.depot_id, f.axle_class,
       f.position_code, f.position_code_2, f.is_spare, f.tyre_id, t.display_code, f.inspection_id, f.observed_at,
       f.measure_mm, f.measure_pct, f.threshold_mm, f.threshold_pct, f.detail,
       f.tyre_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM app.fitment ft JOIN app.position p ON p.id = ft.position_id
          WHERE ft.tyre_id = f.tyre_id AND ft.vehicle_id = f.vehicle_id AND ft.removed_at IS NULL
            AND p.code = f.position_code) AS resolved_by_fitment
  FROM found f
  JOIN app.exception_rule er ON er.tenant_id = f.tenant_id AND er.code = f.rule_code AND er.enabled
  LEFT JOIN app.tyre t ON t.tenant_id = f.tenant_id AND t.id = f.tyre_id;

CREATE OR REPLACE VIEW app.v_wheel_now WITH (security_invoker = true) AS
SELECT f.tenant_id, f.id AS fitment_id, f.vehicle_id, f.position_id, f.tyre_id,
       lr.reading_id, lr.inspection_id, lr.submitted_at, lr.governing_tread_mm, w.severity, w.findings
  FROM app.fitment f
  JOIN app.position here ON here.tenant_id = f.tenant_id AND here.id = f.position_id
  LEFT JOIN LATERAL (
       SELECT r.id AS reading_id, r.inspection_id, i.submitted_at, r.governing_tread_mm, rp.code = here.code AS read_here
         FROM app.reading r
         JOIN app.inspection i ON i.tenant_id = r.tenant_id AND i.id = r.inspection_id
         JOIN app.position rp ON rp.tenant_id = r.tenant_id AND rp.id = r.position_id
        WHERE r.tenant_id = f.tenant_id AND r.tyre_id = f.tyre_id AND r.vehicle_id = f.vehicle_id
          AND r.governing_tread_mm IS NOT NULL
          AND i.state <> 'VOIDED' AND i.submitted_at >= f.fitted_at
        ORDER BY i.submitted_at DESC, i.received_at DESC, i.id, (rp.code = here.code) DESC, r.id
        LIMIT 1) lr ON true
  LEFT JOIN LATERAL (
       SELECT max(er.severity) AS severity,
              COALESCE(jsonb_agg(jsonb_build_object(
                'ruleCode', er.code, 'ruleName', er.name, 'severity', er.severity,
                'measureMm', x.measure_mm, 'measurePct', x.measure_pct,
                'closedByHand', EXISTS (
                  SELECT 1 FROM app.exception e
                   WHERE e.tenant_id = er.tenant_id AND e.rule_id = er.id AND e.subject_id = x.tyre_id
                     AND e.inspection_id = lr.inspection_id AND e.closed_because = 'BY_HAND'))
                ORDER BY er.severity DESC, er.code), '[]') AS findings
         FROM app.reading_findings(lr.reading_id, f.position_id) x
         JOIN app.exception_rule er ON er.tenant_id = f.tenant_id AND er.code = x.rule_code AND er.enabled
        WHERE x.position_code_2 IS NULL
           OR lr.read_here
              AND app.tyre_holds_position(f.tenant_id, x.tyre_id, f.vehicle_id, x.position_code)
              AND (x.tyre_id_2 IS NULL
                   OR app.tyre_holds_position(f.tenant_id, x.tyre_id_2, f.vehicle_id, x.position_code_2))) w ON true
 WHERE f.removed_at IS NULL;

DROP VIEW app.v_latest_reading;
