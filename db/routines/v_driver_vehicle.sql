CREATE OR REPLACE VIEW app.v_driver_vehicle WITH (security_invoker = true) AS
SELECT DISTINCT ucv.tenant_id,
    ucv.user_id,
    ucv.vehicle_id,
    v.fleet_number,
    v.registration
   FROM app.v_user_capture_vehicle ucv
     JOIN app.vehicle v ON v.tenant_id = ucv.tenant_id AND v.id = ucv.vehicle_id
  WHERE ucv.user_id = app.current_actor_id();
