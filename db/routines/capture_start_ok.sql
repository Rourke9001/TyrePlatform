CREATE OR REPLACE FUNCTION app.capture_start_ok(p_payload jsonb)
 RETURNS void
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
BEGIN
  IF (p_payload ->> 'started_at') IS NULL THEN
    RAISE EXCEPTION 'the payload carries no started_at' USING ERRCODE = 'TY005';
  END IF;
END $function$;
