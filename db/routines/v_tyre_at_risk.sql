CREATE OR REPLACE VIEW app.v_tyre_at_risk WITH (security_invoker = true) AS
SELECT v.tenant_id,
    v.tyre_id,
    v.display_code,
    v.vehicle_id,
    v.fleet_number,
    v.depot_id,
    v.position_code,
    p.is_spare,
    v.current_tread_mm,
    v.removal_threshold_mm,
    v.tread_source,
    v.read_at,
    v.casing_value,
    v.casing_basis
   FROM app.v_tyre_valuation v
     JOIN app.fitment f ON f.tyre_id = v.tyre_id AND f.removed_at IS NULL
     JOIN app."position" p ON p.id = f.position_id
  WHERE v.state = 'FITTED'::app.tyre_state AND v.current_tread_mm IS NOT NULL AND v.removal_threshold_mm IS NOT NULL AND v.current_tread_mm <= v.removal_threshold_mm;
