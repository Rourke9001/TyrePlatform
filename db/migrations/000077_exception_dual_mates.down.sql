-- 000077 down. Restores the view the up migration found (docs/lessons.md,
-- 2026-10-01): 000076's, verbatim (000076:577-742).
CREATE OR REPLACE VIEW app.v_exception WITH (security_invoker = true) AS
WITH lr AS (
  SELECT d.*,
         (thr.p).retread_threshold_mm,
         (thr.p).warning_threshold_mm,
         (tgt.p).target_kpa,
         (tgt.p).warn_under_pct,
         (tgt.p).critical_under_pct,
         CASE WHEN (tgt.p).target_kpa > 0 AND d.pressure_kpa IS NOT NULL
              THEN d.pressure_kpa * 100.0 / (tgt.p).target_kpa END AS pct,
         (app.config_for(d.tenant_id, 'width_spread_warn_mm', d.submitted_at) #>> '{}')::numeric AS spread_warn_mm
    FROM app.v_latest_reading d
    -- OFFSET 0 is the pullup fence the file header describes: two fields are
    -- read off (thr.p) and five off (tgt.p).
    CROSS JOIN LATERAL (
         SELECT app.threshold_policy_for(d.tenant_id, NULL, NULL, d.submitted_at) AS p
          OFFSET 0) thr
    CROSS JOIN LATERAL (
         SELECT app.target_pressure_for(d.tenant_id, d.size_id, d.axle_class, d.submitted_at) AS p
          OFFSET 0) tgt
),
found AS (
  -- FR-EXC-020
  SELECT l.tenant_id, 'FR-EXC-020' AS rule_code, 'TYRE' AS subject_type, l.tyre_id AS subject_id,
         l.vehicle_id, l.fleet_number, l.unit_label, l.depot_id, l.axle_class,
         l.position_code, NULL::text AS position_code_2, l.is_spare, l.tyre_id,
         l.inspection_id, l.submitted_at AS observed_at,
         l.governing_tread_mm AS measure_mm, NULL::numeric AS measure_pct,
         l.retread_threshold_mm AS threshold_mm, NULL::numeric AS threshold_pct,
         jsonb_build_object('measurements', l.measurements, 'pressure_kpa', l.pressure_kpa,
                            'target_kpa', l.target_kpa, 'pressure_temperature', l.pressure_temperature) AS detail
    FROM lr l
   WHERE NOT l.is_spare AND l.tyre_id IS NOT NULL
     AND l.governing_tread_mm <= l.retread_threshold_mm
  UNION ALL
  -- FR-EXC-038
  SELECT l.tenant_id, 'FR-EXC-038', 'TYRE', l.tyre_id,
         l.vehicle_id, l.fleet_number, l.unit_label, l.depot_id, l.axle_class,
         l.position_code, NULL, l.is_spare, l.tyre_id,
         l.inspection_id, l.submitted_at,
         l.governing_tread_mm, NULL, l.retread_threshold_mm, NULL,
         jsonb_build_object('measurements', l.measurements, 'pressure_kpa', l.pressure_kpa,
                            'target_kpa', l.target_kpa, 'pressure_temperature', l.pressure_temperature)
    FROM lr l
   WHERE l.is_spare AND l.tyre_id IS NOT NULL
     AND l.governing_tread_mm <= l.retread_threshold_mm
  UNION ALL
  -- FR-EXC-021
  SELECT l.tenant_id, 'FR-EXC-021', 'TYRE', l.tyre_id,
         l.vehicle_id, l.fleet_number, l.unit_label, l.depot_id, l.axle_class,
         l.position_code, NULL, l.is_spare, l.tyre_id,
         l.inspection_id, l.submitted_at,
         l.governing_tread_mm, NULL, l.warning_threshold_mm, NULL,
         jsonb_build_object('measurements', l.measurements, 'removal_threshold_mm', l.retread_threshold_mm)
    FROM lr l
   WHERE NOT l.is_spare AND l.tyre_id IS NOT NULL
     AND l.governing_tread_mm > l.retread_threshold_mm
     AND l.governing_tread_mm < l.warning_threshold_mm
  UNION ALL
  -- FR-EXC-022
  SELECT l.tenant_id, 'FR-EXC-022', 'TYRE', l.tyre_id,
         l.vehicle_id, l.fleet_number, l.unit_label, l.depot_id, l.axle_class,
         l.position_code, NULL, l.is_spare, l.tyre_id,
         l.inspection_id, l.submitted_at,
         NULL, l.pct, NULL, 100 - l.critical_under_pct,
         jsonb_build_object('pressure_kpa', l.pressure_kpa, 'target_kpa', l.target_kpa,
                            'pressure_temperature', l.pressure_temperature)
    FROM lr l
   WHERE l.tyre_id IS NOT NULL AND l.pct < 100 - l.critical_under_pct
  UNION ALL
  -- FR-EXC-023
  SELECT l.tenant_id, 'FR-EXC-023', 'TYRE', l.tyre_id,
         l.vehicle_id, l.fleet_number, l.unit_label, l.depot_id, l.axle_class,
         l.position_code, NULL, l.is_spare, l.tyre_id,
         l.inspection_id, l.submitted_at,
         NULL, l.pct, NULL, 100 - l.warn_under_pct,
         jsonb_build_object('pressure_kpa', l.pressure_kpa, 'target_kpa', l.target_kpa,
                            'pressure_temperature', l.pressure_temperature)
    FROM lr l
   WHERE l.tyre_id IS NOT NULL
     AND l.pct >= 100 - l.critical_under_pct AND l.pct < 100 - l.warn_under_pct
  UNION ALL
  -- FR-EXC-035
  SELECT l.tenant_id, 'FR-EXC-035', 'TYRE', l.tyre_id,
         l.vehicle_id, l.fleet_number, l.unit_label, l.depot_id, l.axle_class,
         l.position_code, NULL, l.is_spare, l.tyre_id,
         l.inspection_id, l.submitted_at,
         l.width_spread_mm, NULL, l.spread_warn_mm, NULL,
         jsonb_build_object('measurements', l.measurements, 'orientation_known', l.orientation_known)
    FROM lr l
   WHERE l.tyre_id IS NOT NULL AND l.width_spread_mm >= l.spread_warn_mm
  UNION ALL
  -- FR-EXC-028
  SELECT l.tenant_id, 'FR-EXC-028', 'TYRE', l.tyre_id,
         l.vehicle_id, l.fleet_number, l.unit_label, l.depot_id, l.axle_class,
         l.position_code, NULL, l.is_spare, l.tyre_id,
         l.inspection_id, l.submitted_at,
         NULL, NULL, NULL, NULL,
         jsonb_build_object('damage_type', rd.damage_type, 'note', l.note)
    FROM lr l
    -- v_latest_reading does not carry the type, and other views read it,
    -- so this branch alone reads it from the reading (spec, Lead's call 19).
    JOIN app.reading rd ON rd.id = l.reading_id
   WHERE l.tyre_id IS NOT NULL AND l.damage_flag
  UNION ALL
  -- FR-EXC-036: both tyres of one axle end from ONE inspection, which
  -- v_dual_mate_difference guarantees by joining on inspection_id; lr scopes
  -- it to the latest one
  SELECT o.tenant_id, 'FR-EXC-036', 'POSITION_PAIR', o.tyre_id,
         o.vehicle_id, o.fleet_number, o.unit_label, o.depot_id, o.axle_class,
         o.position_code, i2.position_code, false, o.tyre_id,
         o.inspection_id, o.submitted_at,
         dm.difference_mm, NULL, cfg.warn_mm, NULL,
         jsonb_build_object('outer_mm', dm.outer_mm, 'inner_mm', dm.inner_mm, 'tyre_id_2', i2.tyre_id)
    FROM app.v_dual_mate_difference dm
    JOIN lr o  ON o.inspection_id = dm.inspection_id AND o.vehicle_id = dm.vehicle_id AND o.position_code = dm.outer_position
    JOIN lr i2 ON i2.inspection_id = dm.inspection_id AND i2.vehicle_id = dm.vehicle_id AND i2.position_code = dm.inner_position
    -- fenced for the same reason as lr's resolvers: the margin is read twice
    CROSS JOIN LATERAL (
         SELECT (app.config_for(o.tenant_id, 'dual_mate_warn_mm', o.submitted_at) #>> '{}')::numeric AS warn_mm
          OFFSET 0) cfg
   WHERE o.tyre_id IS NOT NULL
     AND dm.difference_mm >= cfg.warn_mm
  UNION ALL
  -- FR-EXC-039: an inspection-level rule, subject the MOTIVE unit, joined once
  -- per inspection (a rig inspection resolves three units in
  -- v_latest_unit_inspection and must not raise three times)
  SELECT i.tenant_id, 'FR-EXC-039', 'VEHICLE', i.vehicle_id,
         i.vehicle_id, v.fleet_number, NULL, v.home_depot_id, NULL,
         NULL, NULL, false, NULL,
         i.id, i.submitted_at,
         NULL, NULL, NULL, NULL,
         jsonb_build_object('readings_with_pressure', a.readings_with_pressure, 'distinct_values', a.distinct_values)
    FROM app.v_pressure_uniformity_anomaly a
    JOIN app.inspection i ON i.id = a.inspection_id
    JOIN app.v_latest_unit_inspection l
      ON l.tenant_id = i.tenant_id AND l.vehicle_id = i.vehicle_id AND l.inspection_id = i.id
    JOIN app.vehicle v ON v.id = i.vehicle_id
   WHERE a.suspected_transcription
)
SELECT f.tenant_id,
       f.rule_code,
       er.name AS rule_name,
       er.severity,
       (er.severity = 'CRITICAL') AS urgent,
       f.subject_type, f.subject_id,
       f.vehicle_id, f.fleet_number, f.unit_label, f.depot_id, f.axle_class,
       f.position_code, f.position_code_2, f.is_spare,
       f.tyre_id, t.display_code,
       f.inspection_id,
       -- FR-EXC-015 last seen: the sheet's submitted_at, not the clock, so a
       -- row is exactly as old as the inspection it was judged on (U18).
       f.observed_at,
       f.measure_mm, f.measure_pct, f.threshold_mm, f.threshold_pct,
       f.detail,
       -- FR-EXC-010 computed (U14): true when no open fitment holds the row's
       -- tyre at that position, so a replacement stops the row shouting
       -- without any write path
       (f.tyre_id IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM app.fitment ft
          JOIN app.position p ON p.id = ft.position_id
         WHERE ft.tyre_id = f.tyre_id AND ft.vehicle_id = f.vehicle_id
           AND ft.removed_at IS NULL AND p.code = f.position_code)) AS resolved_by_fitment
  FROM found f
  JOIN app.exception_rule er ON er.tenant_id = f.tenant_id AND er.code = f.rule_code AND er.enabled
  LEFT JOIN app.tyre t ON t.id = f.tyre_id;
