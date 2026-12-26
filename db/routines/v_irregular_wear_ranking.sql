CREATE OR REPLACE VIEW app.v_irregular_wear_ranking WITH (security_invoker = true) AS
SELECT f.tenant_id,
    f.tyre_id,
    f.display_code,
    f.vehicle_id,
    f.fleet_number,
    f.position_code,
    f.is_spare,
    lr.inspection_id,
    lr.submitted_at,
    lr.width_spread_mm,
    lr.measurements,
    lr.orientation_known,
    rank() OVER (PARTITION BY f.tenant_id ORDER BY lr.width_spread_mm DESC)::integer AS rank
   FROM app.v_fitted_tread f
     JOIN LATERAL ( SELECT rd.inspection_id,
            rd.submitted_at,
            rd.width_spread_mm,
            rd.measurements,
            rd.orientation_known
           FROM app.v_reading_detail rd
             JOIN app.inspection i ON i.id = rd.inspection_id
          WHERE rd.tyre_id = f.tyre_id
          ORDER BY i.submitted_at DESC, i.received_at DESC, i.id
         LIMIT 1) lr ON true
  WHERE lr.width_spread_mm IS NOT NULL;
