CREATE OR REPLACE VIEW app.v_capture_vehicle WITH (security_invoker = true) AS
SELECT DISTINCT tenant_id,
    vehicle_id
   FROM app.v_user_capture_vehicle ucv
  WHERE user_id = app.current_actor_id();
