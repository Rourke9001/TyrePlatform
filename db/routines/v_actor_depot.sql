CREATE OR REPLACE VIEW app.v_actor_depot WITH (security_invoker = true) AS
SELECT tenant_id,
    depot_id
   FROM app.user_depot ud
  WHERE user_id = app.current_actor_id();
