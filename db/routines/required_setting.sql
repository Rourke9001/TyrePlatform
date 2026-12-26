CREATE OR REPLACE FUNCTION app.required_setting(p_tenant uuid, p_key text, p_before timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE setting jsonb := app.config_for(p_tenant, p_key, p_before);
BEGIN
  IF COALESCE(jsonb_typeof(setting), 'null') = 'null' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY005',
      MESSAGE = format('the setting %s has no value for this fleet; call support to have it set', p_key);
  END IF;
  RETURN setting;
END $function$;
