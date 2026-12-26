CREATE OR REPLACE VIEW app.v_user_capture_vehicle WITH (security_invoker = true) AS
SELECT DISTINCT tenant_id,
    user_id,
    vehicle_id,
    via_vehicle_id
   FROM app.v_capture_span s
  WHERE span @> now();
