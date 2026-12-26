CREATE OR REPLACE FUNCTION app.backdate_reason_ok(p_on date, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE tz text;
BEGIN
  IF p_on IS NULL THEN
    RETURN;
  END IF;
  SELECT t.timezone INTO tz FROM app.tenant t WHERE t.id = app.current_tenant_id();
  IF p_on < app.tenant_today(tz)
     AND NULLIF(btrim(COALESCE(p_reason, '')), '') IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY014',
      MESSAGE = 'a movement recorded for an earlier day records why',
      HINT    = 'give the reason the workshop recorded it late (FR-FIT-016)';
  END IF;
END $function$;

REVOKE ALL ON FUNCTION app.backdate_reason_ok FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.backdate_reason_ok TO app_rw;
