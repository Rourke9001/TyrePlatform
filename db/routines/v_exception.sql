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
