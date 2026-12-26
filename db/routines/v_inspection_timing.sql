CREATE OR REPLACE VIEW app.v_inspection_timing WITH (security_invoker = true) AS
SELECT i.tenant_id,
    i.id AS inspection_id,
    i.vehicle_id,
    i.submitted_at,
    i.duration_seconds AS elapsed_seconds,
        CASE
            WHEN bool_and(r.capture_seconds IS NOT NULL) THEN sum(r.capture_seconds)::integer
            ELSE NULL::integer
        END AS active_seconds,
    count(r.id)::integer AS positions_read
   FROM app.inspection i
     JOIN app.reading r ON r.inspection_id = i.id
  WHERE i.state <> 'VOIDED'::app.inspection_state
  GROUP BY i.tenant_id, i.id, i.vehicle_id, i.submitted_at, i.duration_seconds;

COMMENT ON VIEW app.v_inspection_timing IS
  'Per inspection: elapsed_seconds (device wall clock) beside active_seconds (sum of per-position capture time, NFR-OBS-007). Appendix H.3 criterion 2 is read from active_seconds: median <= 180 s for ten positions, <= 420 s for a 26-position rig.';
