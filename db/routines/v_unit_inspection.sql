CREATE OR REPLACE VIEW app.v_unit_inspection WITH (security_invoker = true) AS
SELECT u.tenant_id,
    u.vehicle_id,
    uv.fleet_number,
    i.id AS inspection_id,
    i.state,
        CASE
            WHEN i.state = 'VOIDED'::app.inspection_state THEN i.void_reason
            ELSE NULL::text
        END AS void_reason,
        CASE
            WHEN i.state = 'VOIDED'::app.inspection_state THEN vb.display_name
            ELSE NULL::text
        END AS voided_by_name,
        CASE
            WHEN i.state = 'VOIDED'::app.inspection_state THEN i.updated_at
            ELSE NULL::timestamp with time zone
        END AS voided_at,
    i.started_at,
    i.submitted_at,
    i.received_at,
    i.user_id AS driver_id,
    d.display_name AS driver_name,
    u.vehicle_id = i.vehicle_id AS addressed_here,
    i.vehicle_id AS addressed_vehicle_id,
    av.fleet_number AS addressed_fleet_number,
    i.odometer,
        CASE
            WHEN i.odometer IS NOT NULL THEN (EXISTS ( SELECT 1
               FROM app.vehicle_odometer_reading o
              WHERE o.tenant_id = i.tenant_id AND o.vehicle_id = i.vehicle_id AND o.inspection_id = i.id))
            ELSE NULL::boolean
        END AS odometer_on_record,
    i.comment,
    i.defect_report,
    (( SELECT count(*) AS count
           FROM app.reading r
          WHERE r.tenant_id = u.tenant_id AND r.vehicle_id = u.vehicle_id AND r.inspection_id = i.id))::integer AS positions_read,
    (( SELECT count(*) AS count
           FROM app.v_unit_inspection_warning w
          WHERE w.inspection_id = i.id AND w.vehicle_id = u.vehicle_id))::integer AS warning_count,
    l.inspection_id IS NOT NULL AS is_latest
   FROM ( SELECT i0.tenant_id,
            i0.id AS inspection_id,
            i0.vehicle_id
           FROM app.inspection i0
        UNION
         SELECT r0.tenant_id,
            r0.inspection_id,
            r0.vehicle_id
           FROM app.reading r0) u
     JOIN app.inspection i ON i.id = u.inspection_id
     JOIN app.vehicle uv ON uv.id = u.vehicle_id
     JOIN app.vehicle av ON av.id = i.vehicle_id
     JOIN app.app_user d ON d.id = i.user_id
     LEFT JOIN app.app_user vb ON vb.id = i.updated_by
     LEFT JOIN app.v_latest_unit_inspection l ON l.tenant_id = u.tenant_id AND l.vehicle_id = u.vehicle_id AND l.inspection_id = i.id;
