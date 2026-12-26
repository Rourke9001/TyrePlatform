CREATE OR REPLACE VIEW app.v_tyre_history WITH (security_invoker = true) AS
SELECT u.tenant_id,
    u.tyre_id,
    u.entry_id,
    u.kind,
    u.occurred_at,
    u.recorded_at,
        CASE u.kind
            WHEN 'RECEIVED'::text THEN 1
            WHEN 'BRANDED'::text THEN 2
            WHEN 'REMOVED'::text THEN 3
            WHEN 'SENT_FOR_RETREAD'::text THEN 4
            WHEN 'SENT_TO_BREAKDOWN_SUPPLIER'::text THEN 4
            WHEN 'RETREAD_RETURNED'::text THEN 5
            WHEN 'RETURNED_TO_STOCK'::text THEN 5
            WHEN 'TRANSFERRED'::text THEN 5
            WHEN 'FITTED'::text THEN 6
            WHEN 'ROTATED'::text THEN 7
            WHEN 'READING'::text THEN 8
            WHEN 'SCRAPPED'::text THEN 9
            WHEN 'SOLD'::text THEN 9
            WHEN 'LOST'::text THEN 9
            ELSE 10
        END AS kind_rank,
    ub.display_name AS recorded_by_name,
    u.depot_name,
    u.invoice_number,
    u.display_code,
    u.marked,
    u.fleet_number,
    u.position_code,
    u.from_fleet_number,
    u.from_position_code,
    u.tread_mm,
    u.odometer_km,
    u.distance_km,
    u.distance_source,
    u.mount_orientation,
    u.removal_reason,
    u.reason,
    u.backdate_reason,
    u.report_reference,
    u.retread_cost,
    u.casing_value,
    u.turnaround_days,
    u.previous_pattern_name,
    u.pattern_name,
    u.retread_count,
    u.casing_rejected,
    u.proceeds,
    u.inspection_id,
    u.inspection_state,
    u.measurements,
    u.anatomy,
    u.orientation_known,
    u.pressure_kpa,
    u.pressure_temperature,
    u.damage_flag,
    u.damage_type,
    u.wear_pattern,
    u.note,
    u.void_reason,
    u.voided_by_name,
    u.voided_at,
    u.fitment_differs,
    u.from_depot_name
   FROM ( SELECT e.tenant_id,
            e.tyre_id,
            'event:'::text || e.id AS entry_id,
            k.kind,
            e.occurred_at,
            e.recorded_at,
            e.created_by AS recorded_by,
                CASE
                    WHEN e.type = 'RECEIVED'::text THEN rd.name
                    WHEN e.type = 'RETURNED'::text AND j.id IS NOT NULL THEN jd.name
                    WHEN e.type = 'SCRAPPED'::text AND j.casing_accepted IS FALSE THEN jd.name
                    ELSE pd.name
                END AS depot_name,
                CASE
                    WHEN e.type = 'RECEIVED'::text THEN rc.invoice_number
                    ELSE NULL::text
                END AS invoice_number,
                CASE
                    WHEN e.type = 'BRANDED'::text THEN e.payload ->> 'display_code'::text
                    ELSE NULL::text
                END AS display_code,
                CASE
                    WHEN e.type = 'BRANDED'::text THEN COALESCE(pl.marked, false)
                    ELSE NULL::boolean
                END AS marked,
            NULL::text AS fleet_number,
            NULL::text AS position_code,
            NULL::text AS from_fleet_number,
            NULL::text AS from_position_code,
                CASE
                    WHEN k.kind = 'RETREAD_RETURNED'::text THEN j.post_tread_mm
                    ELSE NULL::numeric
                END AS tread_mm,
            NULL::bigint AS odometer_km,
            NULL::bigint AS distance_km,
            NULL::app.distance_provenance AS distance_source,
            NULL::app.mount_orientation AS mount_orientation,
            NULL::text AS removal_reason,
                CASE
                    WHEN k.kind <> ALL (ARRAY['RETURNED_TO_STOCK'::text, 'TRANSFERRED'::text]) THEN e.reason
                    ELSE NULL::text
                END AS reason,
                CASE
                    WHEN k.kind = ANY (ARRAY['RETURNED_TO_STOCK'::text, 'TRANSFERRED'::text]) THEN e.reason
                    ELSE NULL::text
                END AS backdate_reason,
                CASE
                    WHEN e.type = 'RETURNED'::text THEN j.report_reference
                    WHEN e.type = 'SCRAPPED'::text AND j.casing_accepted IS FALSE THEN j.report_reference
                    ELSE NULL::text
                END AS report_reference,
                CASE
                    WHEN k.kind = 'RETREAD_RETURNED'::text THEN j.retread_cost
                    ELSE NULL::numeric
                END AS retread_cost,
                CASE
                    WHEN k.kind = 'RETREAD_RETURNED'::text THEN cv.value
                    WHEN e.type = 'SCRAPPED'::text AND j.casing_accepted IS FALSE THEN cv.value
                    ELSE NULL::numeric
                END AS casing_value,
                CASE
                    WHEN k.kind = 'RETREAD_RETURNED'::text THEN j.turnaround_days
                    ELSE NULL::integer
                END AS turnaround_days,
                CASE
                    WHEN k.kind = 'RETREAD_RETURNED'::text THEN pp.name
                    ELSE NULL::text
                END AS previous_pattern_name,
                CASE
                    WHEN k.kind = 'RETREAD_RETURNED'::text THEN np.name
                    ELSE NULL::text
                END AS pattern_name,
                CASE
                    WHEN k.kind = 'RETREAD_RETURNED'::text THEN pl.retread_count
                    ELSE NULL::integer
                END AS retread_count,
                CASE
                    WHEN e.type = 'SCRAPPED'::text THEN j.casing_accepted IS FALSE
                    ELSE NULL::boolean
                END AS casing_rejected,
            e.proceeds,
            NULL::uuid AS inspection_id,
            NULL::app.inspection_state AS inspection_state,
            NULL::numeric[] AS measurements,
            NULL::app.tread_position[] AS anatomy,
            NULL::boolean AS orientation_known,
            NULL::integer AS pressure_kpa,
            NULL::app.temperature_state AS pressure_temperature,
            NULL::boolean AS damage_flag,
            NULL::text AS damage_type,
            NULL::text AS wear_pattern,
            NULL::text AS note,
            NULL::text AS void_reason,
            NULL::text AS voided_by_name,
            NULL::timestamp with time zone AS voided_at,
            NULL::boolean AS fitment_differs,
                CASE
                    WHEN e.type = 'TRANSFERRED'::text THEN fd.name
                    ELSE NULL::text
                END AS from_depot_name
           FROM app.tyre_event e
             CROSS JOIN LATERAL ( SELECT
                        CASE
                            WHEN e.type <> 'RETURNED'::text THEN e.type
                            WHEN (e.payload ->> 'retread_job_id'::text) IS NOT NULL THEN 'RETREAD_RETURNED'::text
                            ELSE 'RETURNED_TO_STOCK'::text
                        END AS kind) k
             CROSS JOIN LATERAL ( SELECT
                        CASE
                            WHEN pg_input_is_valid(e.payload ->> 'depot_id'::text, 'uuid'::text) THEN (e.payload ->> 'depot_id'::text)::uuid
                            ELSE NULL::uuid
                        END AS depot_id,
                        CASE
                            WHEN pg_input_is_valid(e.payload ->> 'from_depot_id'::text, 'uuid'::text) THEN (e.payload ->> 'from_depot_id'::text)::uuid
                            ELSE NULL::uuid
                        END AS from_depot_id,
                        CASE
                            WHEN pg_input_is_valid(e.payload ->> 'retread_job_id'::text, 'uuid'::text) THEN (e.payload ->> 'retread_job_id'::text)::uuid
                            ELSE NULL::uuid
                        END AS job_id,
                        CASE
                            WHEN pg_input_is_valid(e.payload ->> 'pattern_id'::text, 'uuid'::text) THEN (e.payload ->> 'pattern_id'::text)::uuid
                            ELSE NULL::uuid
                        END AS pattern_id,
                        CASE
                            WHEN pg_input_is_valid(e.payload ->> 'previous_pattern_id'::text, 'uuid'::text) THEN (e.payload ->> 'previous_pattern_id'::text)::uuid
                            ELSE NULL::uuid
                        END AS previous_pattern_id,
                        CASE
                            WHEN pg_input_is_valid(e.payload ->> 'marked'::text, 'boolean'::text) THEN (e.payload ->> 'marked'::text)::boolean
                            ELSE NULL::boolean
                        END AS marked,
                        CASE
                            WHEN pg_input_is_valid(e.payload ->> 'retread_count'::text, 'integer'::text) THEN (e.payload ->> 'retread_count'::text)::integer
                            ELSE NULL::integer
                        END AS retread_count) pl
             LEFT JOIN app.tyre t ON t.id = e.tyre_id
             LEFT JOIN app.tyre_receipt rc ON rc.id = t.receipt_id
             LEFT JOIN app.depot rd ON rd.id = rc.depot_id
             LEFT JOIN app.depot pd ON pd.id = pl.depot_id
             LEFT JOIN app.depot fd ON fd.id = pl.from_depot_id
             LEFT JOIN app.retread_job j ON j.id = pl.job_id AND j.tyre_id = e.tyre_id AND j.returned_at IS NOT NULL AND (e.type = ANY (ARRAY['RETURNED'::text, 'SCRAPPED'::text])) AND j.casing_accepted = (e.type = 'RETURNED'::text) AND e.recorded_at = COALESCE(j.updated_at, j.created_at)
             LEFT JOIN app.depot jd ON jd.id = j.retreader_depot_id
             LEFT JOIN LATERAL ( SELECT cv0.value
                   FROM app.casing_valuation cv0
                  WHERE cv0.tenant_id = e.tenant_id AND cv0.tyre_id = e.tyre_id AND cv0.retread_job_id = j.id
                  ORDER BY cv0.recorded_at DESC, cv0.id
                 LIMIT 1) cv ON true
             LEFT JOIN app.tyre_pattern pp ON pp.id = pl.previous_pattern_id
             LEFT JOIN app.tyre_pattern np ON np.id = COALESCE(pl.pattern_id, j.new_pattern_id)
          WHERE e.type <> ALL (ARRAY['FITTED'::text, 'REFITTED'::text, 'REMOVED'::text, 'ROTATED'::text])
        UNION ALL
         SELECT f.tenant_id,
            f.tyre_id,
            'fit:'::text || f.id,
                CASE
                    WHEN c.id IS NULL THEN 'FITTED'::text
                    ELSE 'ROTATED'::text
                END AS "case",
            f.fitted_at,
            f.created_at,
            f.created_by,
            NULL::text,
            NULL::text,
            NULL::text,
            NULL::boolean,
            v.fleet_number,
            p.code,
            cv.fleet_number,
            cp.code,
            f.fitted_tread_mm,
                CASE
                    WHEN c.id IS NULL THEN f.fitted_odometer
                    ELSE c.removed_odometer
                END AS removed_odometer,
            c.distance_km,
            c.distance_source,
                CASE
                    WHEN c.id IS NULL THEN f.mount_orientation
                    ELSE NULL::app.mount_orientation
                END AS "case",
            NULL::text,
            NULL::text,
                CASE
                    WHEN oe.type = 'ROTATED'::text THEN oe.payload ->> 'backdate_reason'::text
                    ELSE oe.reason
                END AS reason,
            NULL::text,
            NULL::numeric,
            NULL::numeric,
            NULL::integer,
            NULL::text,
            NULL::text,
            NULL::integer,
            NULL::boolean,
            NULL::numeric,
            NULL::uuid,
            NULL::app.inspection_state,
            NULL::numeric[],
            NULL::app.tread_position[],
            NULL::boolean,
            NULL::integer,
            NULL::app.temperature_state,
            NULL::boolean,
            NULL::text,
            NULL::text,
            NULL::text,
            NULL::text,
            NULL::text,
            NULL::timestamp with time zone,
            NULL::boolean,
            NULL::text
           FROM app.fitment f
             JOIN app.vehicle v ON v.id = f.vehicle_id
             JOIN app."position" p ON p.id = f.position_id
             LEFT JOIN LATERAL ( SELECT c0.id,
                    c0.vehicle_id,
                    c0.position_id,
                    c0.removed_odometer,
                    c0.distance_km,
                    c0.distance_source
                   FROM app.fitment c0
                  WHERE c0.tenant_id = f.tenant_id AND c0.tyre_id = f.tyre_id AND c0.id <> f.id AND c0.removal_reason = 'rotation'::text AND c0.removed_at = f.fitted_at
                  ORDER BY c0.fitted_at DESC, c0.id
                 LIMIT 1) c ON true
             LEFT JOIN app.vehicle cv ON cv.id = c.vehicle_id
             LEFT JOIN app."position" cp ON cp.id = c.position_id
             LEFT JOIN LATERAL ( SELECT e0.type,
                    e0.reason,
                    e0.payload
                   FROM app.tyre_event e0
                  WHERE e0.tenant_id = f.tenant_id AND e0.tyre_id = f.tyre_id AND (e0.type = ANY (ARRAY['FITTED'::text, 'REFITTED'::text, 'ROTATED'::text])) AND (e0.payload ->> 'fitment_id'::text) = f.id::text
                  ORDER BY e0.recorded_at, e0.id
                 LIMIT 1) oe ON true
        UNION ALL
         SELECT f.tenant_id,
            f.tyre_id,
            'removal:'::text || f.id,
            'REMOVED'::text,
            f.removed_at,
            COALESCE(f.updated_at, f.created_at) AS "coalesce",
            f.updated_by,
            NULL::text,
            NULL::text,
            NULL::text,
            NULL::boolean,
            v.fleet_number,
            p.code,
            NULL::text,
            NULL::text,
            f.removed_tread_mm,
            f.removed_odometer,
            f.distance_km,
            f.distance_source,
            NULL::app.mount_orientation,
            f.removal_reason,
            NULL::text,
            re.payload ->> 'backdate_reason'::text,
            NULL::text,
            NULL::numeric,
            NULL::numeric,
            NULL::integer,
            NULL::text,
            NULL::text,
            NULL::integer,
            NULL::boolean,
            NULL::numeric,
            NULL::uuid,
            NULL::app.inspection_state,
            NULL::numeric[],
            NULL::app.tread_position[],
            NULL::boolean,
            NULL::integer,
            NULL::app.temperature_state,
            NULL::boolean,
            NULL::text,
            NULL::text,
            NULL::text,
            NULL::text,
            NULL::text,
            NULL::timestamp with time zone,
            NULL::boolean,
            NULL::text
           FROM app.fitment f
             JOIN app.vehicle v ON v.id = f.vehicle_id
             JOIN app."position" p ON p.id = f.position_id
             LEFT JOIN LATERAL ( SELECT e0.payload
                   FROM app.tyre_event e0
                  WHERE e0.tenant_id = f.tenant_id AND e0.tyre_id = f.tyre_id AND e0.type = 'REMOVED'::text AND (e0.payload ->> 'fitment_id'::text) = f.id::text
                  ORDER BY e0.recorded_at, e0.id
                 LIMIT 1) re ON true
          WHERE f.removed_at IS NOT NULL AND NOT (f.removal_reason = 'rotation'::text AND (EXISTS ( SELECT 1
                   FROM app.fitment o
                  WHERE o.tenant_id = f.tenant_id AND o.tyre_id = f.tyre_id AND o.id <> f.id AND o.fitted_at = f.removed_at)))
        UNION ALL
         SELECT r.tenant_id,
            r.tyre_id,
            'reading:'::text || r.id,
            'READING'::text,
            i.submitted_at,
            i.received_at,
            i.user_id,
            NULL::text,
            NULL::text,
            NULL::text,
            NULL::boolean,
            v.fleet_number,
            p.code,
            NULL::text,
            NULL::text,
            r.governing_tread_mm,
            NULL::bigint,
            NULL::bigint,
            NULL::app.distance_provenance,
            NULL::app.mount_orientation,
            NULL::text,
            NULL::text,
            NULL::text,
            NULL::text,
            NULL::numeric,
            NULL::numeric,
            NULL::integer,
            NULL::text,
            NULL::text,
            NULL::integer,
            NULL::boolean,
            NULL::numeric,
            i.id,
            i.state,
            m.measurements,
            m.anatomy,
            m.orientation_known,
            r.pressure_kpa,
            r.pressure_temperature,
            r.damage_flag,
            r.damage_type,
            r.wear_pattern,
            r.note,
                CASE
                    WHEN i.state = 'VOIDED'::app.inspection_state THEN i.void_reason
                    ELSE NULL::text
                END AS "case",
                CASE
                    WHEN i.state = 'VOIDED'::app.inspection_state THEN vb.display_name
                    ELSE NULL::text
                END AS "case",
                CASE
                    WHEN i.state = 'VOIDED'::app.inspection_state THEN i.updated_at
                    ELSE NULL::timestamp with time zone
                END AS "case",
            (EXISTS ( SELECT 1
                   FROM app.inspection_warning w
                  WHERE w.tenant_id = r.tenant_id AND w.inspection_id = r.inspection_id AND w.reading_id = r.id AND w.warning_code = 'FR-OFF-016'::text)) AS "exists",
            NULL::text
           FROM app.reading r
             JOIN app.inspection i ON i.id = r.inspection_id
             JOIN app.vehicle v ON v.id = r.vehicle_id
             JOIN app."position" p ON p.id = r.position_id
             LEFT JOIN app.app_user vb ON vb.id = i.updated_by
             CROSS JOIN LATERAL ( SELECT array_agg(rm.tread_mm ORDER BY rm.ordinal) AS measurements,
                    array_agg(rm."position" ORDER BY rm.ordinal) AS anatomy,
                    bool_and(rm.orientation_known) AS orientation_known
                   FROM app.reading_measurement rm
                  WHERE rm.reading_id = r.id) m
          WHERE r.tyre_id IS NOT NULL) u
     LEFT JOIN app.app_user ub ON ub.id = u.recorded_by;
