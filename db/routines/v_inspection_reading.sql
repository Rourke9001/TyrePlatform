CREATE OR REPLACE VIEW app.v_inspection_reading WITH (security_invoker = true) AS
SELECT r.tenant_id,
    r.inspection_id,
    r.vehicle_id,
    r.id AS reading_id,
    p.id AS position_id,
    p.code AS position_code,
    p.sequence,
    p.axle_number,
    p.axle_class,
    p.side,
    p.slot,
    p.is_spare,
    r.tyre_id,
    t.display_code,
    r.governing_tread_mm,
    m.measurements,
    m.anatomy,
    m.orientation_known,
    m.governing_ordinal,
    r.pressure_kpa,
    r.pressure_temperature,
    (app.target_pressure_for(r.tenant_id, t.size_id, p.axle_class, i.submitted_at)).target_kpa AS target_kpa,
    r.damage_flag,
    r.damage_type,
    r.wear_pattern,
    r.note
   FROM app.reading r
     JOIN app.inspection i ON i.id = r.inspection_id
     JOIN app."position" p ON p.id = r.position_id
     LEFT JOIN app.tyre t ON t.id = r.tyre_id
     CROSS JOIN LATERAL ( SELECT array_agg(rm.tread_mm ORDER BY rm.ordinal) AS measurements,
            array_agg(rm."position" ORDER BY rm.ordinal) AS anatomy,
            bool_and(rm.orientation_known) AS orientation_known,
            min(rm.ordinal) FILTER (WHERE rm.tread_mm = r.governing_tread_mm) AS governing_ordinal
           FROM app.reading_measurement rm
          WHERE rm.reading_id = r.id) m;
