CREATE OR REPLACE VIEW app.v_spare_tyre_age WITH (security_invoker = true) AS
SELECT t.tenant_id,
    t.id AS tyre_id,
    t.display_code,
    f.vehicle_id,
    v.fleet_number,
    p.code AS position_code,
    t.received_date,
    app.tenant_today(tn.timezone) - t.received_date AS age_days,
    COALESCE(lr.measured_at, t.last_tread_at) AS last_measured_at,
        CASE
            WHEN lr.measured_at IS NOT NULL THEN 'READING'::text
            WHEN t.last_tread_at IS NOT NULL THEN 'AUDIT'::text
            ELSE NULL::text
        END AS measured_source,
    app.tenant_today(tn.timezone) - app.tenant_today(tn.timezone, COALESCE(lr.measured_at, t.last_tread_at)) AS days_since_measured,
    COALESCE(lr.governing_tread_mm, t.last_tread_mm) AS current_tread_mm
   FROM app.tyre t
     JOIN app.tenant tn ON tn.id = t.tenant_id
     JOIN app.fitment f ON f.tyre_id = t.id AND f.removed_at IS NULL
     JOIN app."position" p ON p.id = f.position_id
     JOIN app.vehicle v ON v.id = f.vehicle_id
     LEFT JOIN LATERAL ( SELECT i.submitted_at AS measured_at,
            r.governing_tread_mm
           FROM app.reading r
             JOIN app.inspection i ON i.id = r.inspection_id
          WHERE r.tyre_id = t.id AND i.state <> 'VOIDED'::app.inspection_state AND r.governing_tread_mm IS NOT NULL
          ORDER BY i.submitted_at DESC, i.received_at DESC, i.id
         LIMIT 1) lr ON true
  WHERE p.is_spare;
