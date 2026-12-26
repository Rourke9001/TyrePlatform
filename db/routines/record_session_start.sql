CREATE OR REPLACE FUNCTION app.record_session_start()
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  bound_session text := nullif(current_setting('app.session_id', true), '');
  bound_actor   uuid := app.current_actor_id();
BEGIN
  IF bound_session IS NULL OR bound_actor IS NULL OR app.current_tenant_id() IS NULL THEN
    RAISE EXCEPTION 'app.record_session_start needs app.tenant_id, app.session_id and app.actor_id bound';
  END IF;
  INSERT INTO app.audit_log (tenant_id, actor_id, action, entity_type, entity_id,
                             session_id, source_ip)
  VALUES (app.current_tenant_id(), bound_actor, 'SESSION_START', 'app_user', bound_actor,
          bound_session, app.current_source_ip())
  ON CONFLICT (tenant_id, session_id) WHERE action = 'SESSION_START' DO NOTHING;
END $function$;
