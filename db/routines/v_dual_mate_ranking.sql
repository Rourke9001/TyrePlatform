CREATE OR REPLACE VIEW app.v_dual_mate_ranking WITH (security_invoker = true) AS
SELECT dm.tenant_id,
    dm.vehicle_id,
    v.fleet_number,
    dm.inspection_id,
    dm.axle_number,
    dm.side,
    dm.outer_position,
    dm.inner_position,
    dm.outer_mm,
    dm.inner_mm,
    dm.difference_mm,
    rank() OVER (PARTITION BY dm.tenant_id ORDER BY dm.difference_mm DESC)::integer AS rank
   FROM app.v_dual_mate_difference dm
     JOIN app.v_latest_unit_inspection l ON l.tenant_id = dm.tenant_id AND l.vehicle_id = dm.vehicle_id AND l.inspection_id = dm.inspection_id
     JOIN app.vehicle v ON v.id = dm.vehicle_id;
