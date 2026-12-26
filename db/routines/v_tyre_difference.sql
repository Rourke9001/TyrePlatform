CREATE OR REPLACE VIEW app.v_tyre_difference WITH (security_invoker = true) AS
WITH report AS (
         SELECT w.tenant_id,
            w.id AS warning_id,
            w.inspection_id,
            w.reading_id,
            r.vehicle_id,
            r.position_id,
            p.code AS position_code,
            r.tyre_id,
            i.user_id,
            i.started_at,
            i.submitted_at,
            i.received_at,
            i.state = 'VOIDED'::app.inspection_state AS voided,
            (EXISTS ( SELECT 1
                   FROM app.tyre_difference_dismissal d
                  WHERE d.tenant_id = w.tenant_id AND d.warning_id = w.id)) AS dismissed
           FROM app.inspection_warning w
             JOIN app.inspection i ON i.tenant_id = w.tenant_id AND i.id = w.inspection_id
             JOIN app.reading r ON r.tenant_id = w.tenant_id AND r.id = w.reading_id
             JOIN app."position" p ON p.tenant_id = r.tenant_id AND p.id = r.position_id
          WHERE w.warning_code = 'FR-INS-027'::text AND w.source = 'SERVER'::app.warning_source AND r.tyre_id IS NOT NULL
        ), matter AS (
         SELECT rp.tenant_id,
            rp.warning_id,
            rp.inspection_id,
            rp.reading_id,
            rp.vehicle_id,
            rp.position_id,
            rp.position_code,
            rp.tyre_id,
            rp.user_id,
            rp.started_at,
            rp.submitted_at,
            rp.received_at,
            rp.voided,
            rp.dismissed,
            max(rp.received_at) FILTER (WHERE rp.dismissed) OVER mt AS settled_at,
            row_number() OVER (PARTITION BY rp.tenant_id, rp.vehicle_id, rp.position_code, rp.tyre_id ORDER BY rp.voided, rp.received_at DESC, rp.warning_id DESC) AS latest
           FROM report rp
          WINDOW mt AS (PARTITION BY rp.tenant_id, rp.vehicle_id, rp.position_code, rp.tyre_id)
        )
 SELECT m.tenant_id,
    m.warning_id,
    m.inspection_id,
    m.reading_id,
    m.vehicle_id,
    v.fleet_number,
    m.position_id,
    m.position_code,
    m.tyre_id,
    t.display_code AS tyre_code,
    m.user_id AS driver_id,
    u.display_name AS driver_name,
    m.started_at,
    m.submitted_at,
    m.received_at,
    ( SELECT count(*) AS count
           FROM report c
          WHERE c.tenant_id = m.tenant_id AND c.vehicle_id = m.vehicle_id AND c.position_code = m.position_code AND c.tyre_id = m.tyre_id AND NOT c.voided AND c.received_at > COALESCE(m.settled_at, '-infinity'::timestamp with time zone) AND c.received_at >= f.created_at) AS report_count
   FROM matter m
     JOIN LATERAL ( SELECT ft.created_at
           FROM app.fitment ft
             JOIN app."position" fp ON fp.tenant_id = ft.tenant_id AND fp.id = ft.position_id
          WHERE ft.tenant_id = m.tenant_id AND ft.tyre_id = m.tyre_id AND ft.vehicle_id = m.vehicle_id AND fp.code = m.position_code AND ft.removed_at IS NULL) f ON f.created_at <= m.received_at
     JOIN app.vehicle v ON v.tenant_id = m.tenant_id AND v.id = m.vehicle_id
     JOIN app.tyre t ON t.tenant_id = m.tenant_id AND t.id = m.tyre_id
     JOIN app.app_user u ON u.tenant_id = m.tenant_id AND u.id = m.user_id
  WHERE m.latest = 1 AND NOT m.voided AND m.received_at > COALESCE(m.settled_at, '-infinity'::timestamp with time zone);
