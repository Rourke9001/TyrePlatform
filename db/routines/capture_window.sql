CREATE OR REPLACE FUNCTION app.capture_window(p_payload jsonb)
 RETURNS tstzrange
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
BEGIN
  IF (p_payload ->> 'started_at') IS NULL THEN
    RAISE EXCEPTION 'the payload carries no started_at' USING ERRCODE = 'TY005';
  END IF;
  IF (p_payload ->> 'submitted_at') IS NULL THEN
    RAISE EXCEPTION 'the payload carries no submitted_at' USING ERRCODE = 'TY005';
  END IF;
  RETURN app.capture_window_between((p_payload ->> 'started_at')::timestamptz,
                                    (p_payload ->> 'submitted_at')::timestamptz);
END $function$;
