CREATE OR REPLACE VIEW app.v_exception WITH (security_invoker = true) AS
WITH lr AS (
         SELECT d.reading_id,
            d.tenant_id,
            d.inspection_id,
            d.submitted_at,
            d.odometer,
            d.vehicle_id,
            d.fleet_number,
            d.registration,
            d.position_code,
            d.sequence,
            d.axle_number,
            d.axle_class,
            d.side,
            d.slot,
            d.is_spare,
            d.unit_label,
            d.tyre_id,
            d.governing_tread_mm,
            d.width_spread_mm,
            d.measurements,
            d.pressure_kpa,
            d.damage_flag,
            d.note,
            d.orientation_known,
            d.pressure_temperature,
            d.size_id,
            d.depot_id,
            (thr.p).retread_threshold_mm AS retread_threshold_mm,
            (thr.p).warning_threshold_mm AS warning_threshold_mm,
            (tgt.p).target_kpa AS target_kpa,
            (tgt.p).warn_under_pct AS warn_under_pct,
            (tgt.p).critical_under_pct AS critical_under_pct,
                CASE
                    WHEN (tgt.p).target_kpa > 0 AND d.pressure_kpa IS NOT NULL THEN d.pressure_kpa::numeric * 100.0 / (tgt.p).target_kpa::numeric
                    ELSE NULL::numeric
                END AS pct,
            (app.config_for(d.tenant_id, 'width_spread_warn_mm'::text, d.submitted_at) #>> '{}'::text[])::numeric AS spread_warn_mm
           FROM app.v_latest_reading d
             -- OFFSET 0 stops Postgres folding this subquery in, which would run its
             -- function once for each use.
             CROSS JOIN LATERAL ( SELECT app.threshold_policy_for(d.tenant_id, NULL::uuid, NULL::app.axle_class, d.submitted_at) AS p
                 OFFSET 0) thr
             CROSS JOIN LATERAL ( SELECT app.target_pressure_for(d.tenant_id, d.size_id, d.axle_class, d.submitted_at) AS p
                 OFFSET 0) tgt
        ), found AS (
         SELECT l.tenant_id,
            'FR-EXC-020'::text AS rule_code,
            'TYRE'::text AS subject_type,
            l.tyre_id AS subject_id,
            l.vehicle_id,
            l.fleet_number,
            l.unit_label,
            l.depot_id,
            l.axle_class,
            l.position_code,
            NULL::text AS position_code_2,
            l.is_spare,
            l.tyre_id,
            l.inspection_id,
            l.submitted_at AS observed_at,
            l.governing_tread_mm AS measure_mm,
            NULL::numeric AS measure_pct,
            l.retread_threshold_mm AS threshold_mm,
            NULL::numeric AS threshold_pct,
            jsonb_build_object('measurements', l.measurements, 'pressure_kpa', l.pressure_kpa, 'target_kpa', l.target_kpa, 'pressure_temperature', l.pressure_temperature) AS detail
           FROM lr l
          WHERE NOT l.is_spare AND l.tyre_id IS NOT NULL AND l.governing_tread_mm <= l.retread_threshold_mm
        UNION ALL
         SELECT l.tenant_id,
            'FR-EXC-038'::text,
            'TYRE'::text,
            l.tyre_id,
            l.vehicle_id,
            l.fleet_number,
            l.unit_label,
            l.depot_id,
            l.axle_class,
            l.position_code,
            NULL::text,
            l.is_spare,
            l.tyre_id,
            l.inspection_id,
            l.submitted_at,
            l.governing_tread_mm,
            NULL::numeric,
            l.retread_threshold_mm,
            NULL::numeric,
            jsonb_build_object('measurements', l.measurements, 'pressure_kpa', l.pressure_kpa, 'target_kpa', l.target_kpa, 'pressure_temperature', l.pressure_temperature) AS jsonb_build_object
           FROM lr l
          WHERE l.is_spare AND l.tyre_id IS NOT NULL AND l.governing_tread_mm <= l.retread_threshold_mm
        UNION ALL
         SELECT l.tenant_id,
            'FR-EXC-021'::text,
            'TYRE'::text,
            l.tyre_id,
            l.vehicle_id,
            l.fleet_number,
            l.unit_label,
            l.depot_id,
            l.axle_class,
            l.position_code,
            NULL::text,
            l.is_spare,
            l.tyre_id,
            l.inspection_id,
            l.submitted_at,
            l.governing_tread_mm,
            NULL::numeric,
            l.warning_threshold_mm,
            NULL::numeric,
            jsonb_build_object('measurements', l.measurements, 'removal_threshold_mm', l.retread_threshold_mm) AS jsonb_build_object
           FROM lr l
          WHERE NOT l.is_spare AND l.tyre_id IS NOT NULL AND l.governing_tread_mm > l.retread_threshold_mm AND l.governing_tread_mm < l.warning_threshold_mm
        UNION ALL
         SELECT l.tenant_id,
            'FR-EXC-022'::text,
            'TYRE'::text,
            l.tyre_id,
            l.vehicle_id,
            l.fleet_number,
            l.unit_label,
            l.depot_id,
            l.axle_class,
            l.position_code,
            NULL::text,
            l.is_spare,
            l.tyre_id,
            l.inspection_id,
            l.submitted_at,
            NULL::numeric,
            l.pct,
            NULL::numeric,
            100::numeric - l.critical_under_pct,
            jsonb_build_object('pressure_kpa', l.pressure_kpa, 'target_kpa', l.target_kpa, 'pressure_temperature', l.pressure_temperature) AS jsonb_build_object
           FROM lr l
          WHERE l.tyre_id IS NOT NULL AND l.pct < (100::numeric - l.critical_under_pct)
        UNION ALL
         SELECT l.tenant_id,
            'FR-EXC-023'::text,
            'TYRE'::text,
            l.tyre_id,
            l.vehicle_id,
            l.fleet_number,
            l.unit_label,
            l.depot_id,
            l.axle_class,
            l.position_code,
            NULL::text,
            l.is_spare,
            l.tyre_id,
            l.inspection_id,
            l.submitted_at,
            NULL::numeric,
            l.pct,
            NULL::numeric,
            100::numeric - l.warn_under_pct,
            jsonb_build_object('pressure_kpa', l.pressure_kpa, 'target_kpa', l.target_kpa, 'pressure_temperature', l.pressure_temperature) AS jsonb_build_object
           FROM lr l
          WHERE l.tyre_id IS NOT NULL AND l.pct >= (100::numeric - l.critical_under_pct) AND l.pct < (100::numeric - l.warn_under_pct)
        UNION ALL
         SELECT l.tenant_id,
            'FR-EXC-035'::text,
            'TYRE'::text,
            l.tyre_id,
            l.vehicle_id,
            l.fleet_number,
            l.unit_label,
            l.depot_id,
            l.axle_class,
            l.position_code,
            NULL::text,
            l.is_spare,
            l.tyre_id,
            l.inspection_id,
            l.submitted_at,
            l.width_spread_mm,
            NULL::numeric,
            l.spread_warn_mm,
            NULL::numeric,
            jsonb_build_object('measurements', l.measurements, 'orientation_known', l.orientation_known) AS jsonb_build_object
           FROM lr l
          WHERE l.tyre_id IS NOT NULL AND l.width_spread_mm >= l.spread_warn_mm
        UNION ALL
         SELECT l.tenant_id,
            'FR-EXC-028'::text,
            'TYRE'::text,
            l.tyre_id,
            l.vehicle_id,
            l.fleet_number,
            l.unit_label,
            l.depot_id,
            l.axle_class,
            l.position_code,
            NULL::text,
            l.is_spare,
            l.tyre_id,
            l.inspection_id,
            l.submitted_at,
            NULL::numeric,
            NULL::numeric,
            NULL::numeric,
            NULL::numeric,
            jsonb_build_object('damage_type', rd.damage_type, 'note', l.note) AS jsonb_build_object
           FROM lr l
             JOIN app.reading rd ON rd.id = l.reading_id
          WHERE l.tyre_id IS NOT NULL AND l.damage_flag
        UNION ALL
         SELECT o.tenant_id,
            'FR-EXC-036'::text,
            'POSITION_PAIR'::text,
            o.tyre_id,
            o.vehicle_id,
            o.fleet_number,
            o.unit_label,
            o.depot_id,
            o.axle_class,
            o.position_code,
            i2.position_code,
            false,
            o.tyre_id,
            o.inspection_id,
            o.submitted_at,
            diff.mm,
            NULL::numeric,
            cfg.warn_mm,
            NULL::numeric,
            jsonb_build_object('outer_mm', o.governing_tread_mm, 'inner_mm', i2.governing_tread_mm, 'tyre_id_2', i2.tyre_id) AS jsonb_build_object
           FROM lr o
             JOIN lr i2 ON i2.inspection_id = o.inspection_id AND i2.vehicle_id = o.vehicle_id AND i2.axle_number = o.axle_number AND i2.side = o.side AND i2.slot = 'INNER'::app.fitment_slot
             CROSS JOIN LATERAL ( SELECT abs(o.governing_tread_mm - i2.governing_tread_mm) AS mm) diff
             CROSS JOIN LATERAL ( SELECT (app.config_for(o.tenant_id, 'dual_mate_warn_mm'::text, o.submitted_at) #>> '{}'::text[])::numeric AS warn_mm
                 OFFSET 0) cfg
          WHERE o.slot = 'OUTER'::app.fitment_slot AND o.tyre_id IS NOT NULL AND diff.mm >= cfg.warn_mm
        UNION ALL
         SELECT i.tenant_id,
            'FR-EXC-039'::text,
            'VEHICLE'::text,
            i.vehicle_id,
            i.vehicle_id,
            v.fleet_number,
            NULL::text,
            v.home_depot_id,
            NULL::app.axle_class,
            NULL::text,
            NULL::text,
            false,
            NULL::uuid,
            i.id,
            i.submitted_at,
            NULL::numeric,
            NULL::numeric,
            NULL::numeric,
            NULL::numeric,
            jsonb_build_object('readings_with_pressure', a.readings_with_pressure, 'distinct_values', a.distinct_values) AS jsonb_build_object
           FROM app.v_pressure_uniformity_anomaly a
             JOIN app.inspection i ON i.id = a.inspection_id
             JOIN app.v_latest_unit_inspection l ON l.tenant_id = i.tenant_id AND l.vehicle_id = i.vehicle_id AND l.inspection_id = i.id
             JOIN app.vehicle v ON v.id = i.vehicle_id
          WHERE a.suspected_transcription
        )
 SELECT f.tenant_id,
    f.rule_code,
    er.name AS rule_name,
    er.severity,
    er.severity = 'CRITICAL'::app.severity AS urgent,
    f.subject_type,
    f.subject_id,
    f.vehicle_id,
    f.fleet_number,
    f.unit_label,
    f.depot_id,
    f.axle_class,
    f.position_code,
    f.position_code_2,
    f.is_spare,
    f.tyre_id,
    t.display_code,
    f.inspection_id,
    f.observed_at,
    f.measure_mm,
    f.measure_pct,
    f.threshold_mm,
    f.threshold_pct,
    f.detail,
    f.tyre_id IS NOT NULL AND NOT (EXISTS ( SELECT 1
           FROM app.fitment ft
             JOIN app."position" p ON p.id = ft.position_id
          WHERE ft.tyre_id = f.tyre_id AND ft.vehicle_id = f.vehicle_id AND ft.removed_at IS NULL AND p.code = f.position_code)) AS resolved_by_fitment
   FROM found f
     JOIN app.exception_rule er ON er.tenant_id = f.tenant_id AND er.code = f.rule_code AND er.enabled
     LEFT JOIN app.tyre t ON t.id = f.tyre_id;
