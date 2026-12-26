CREATE OR REPLACE VIEW app.v_dual_mate_difference WITH (security_invoker = true) AS
SELECT a.tenant_id,
    a.inspection_id,
    a.vehicle_id,
    a.axle_number,
    a.side,
    a.position_code AS outer_position,
    b.position_code AS inner_position,
    a.governing_tread_mm AS outer_mm,
    b.governing_tread_mm AS inner_mm,
    abs(a.governing_tread_mm - b.governing_tread_mm) AS difference_mm
   FROM app.v_reading_detail a
     JOIN app.v_reading_detail b ON b.inspection_id = a.inspection_id AND b.vehicle_id = a.vehicle_id AND b.axle_number = a.axle_number AND b.side = a.side AND a.slot = 'OUTER'::app.fitment_slot AND b.slot = 'INNER'::app.fitment_slot
  WHERE a.governing_tread_mm IS NOT NULL AND b.governing_tread_mm IS NOT NULL;
