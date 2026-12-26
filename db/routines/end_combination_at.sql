CREATE OR REPLACE FUNCTION app.end_combination_at(p_combination uuid, p_at timestamp with time zone)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE c app.combination;
BEGIN
  SELECT * INTO c FROM app.combination x WHERE x.id = p_combination FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such rig in this fleet';
  END IF;
  IF c.effective_to IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY017',
      MESSAGE = format('this rig ended on %s', app.tenant_ts_text(c.effective_to));
  END IF;
  -- NULL means a day the tenant has not reached.
  IF p_at IS NULL OR p_at > now() THEN
    RAISE EXCEPTION USING ERRCODE = 'TY017',
      MESSAGE = 'a rig is ended as at today or earlier, never in the future';
  END IF;
  IF p_at < c.effective_from THEN
    RAISE EXCEPTION USING ERRCODE = 'TY017',
      MESSAGE = format('this rig started on %s; it cannot end before that',
                       app.tenant_ts_text(c.effective_from));
  END IF;
  UPDATE app.combination SET effective_to = p_at WHERE id = p_combination;
END $function$;

REVOKE ALL ON FUNCTION app.end_combination_at FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.end_combination_at TO app_rw, app_writer;
