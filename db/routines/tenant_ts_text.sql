CREATE OR REPLACE FUNCTION app.tenant_ts_text(p_at timestamp with time zone, p_exact boolean DEFAULT false)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  tz  text;
  off interval;
  fmt text;
BEGIN
  IF NOT isfinite(p_at) THEN
    RETURN p_at::text;
  END IF;
  SELECT t.timezone INTO tz FROM app.tenant t WHERE t.id = app.current_tenant_id();
  IF p_exact THEN
    off := (p_at AT TIME ZONE tz) - (p_at AT TIME ZONE 'UTC');
    -- An offset can hold seconds, as Africa/Monrovia's did until 1972, so they are
    -- printed where present.
    fmt := CASE WHEN extract(second FROM off) = 0 THEN 'HH24:MI' ELSE 'HH24:MI:SS' END;
    RETURN rtrim(rtrim(to_char(p_at AT TIME ZONE tz, 'YYYY-MM-DD HH24:MI:SS.US'), '0'), '.')
        || CASE WHEN off < interval '0' THEN '-' || to_char(-off, fmt)
                ELSE '+' || to_char(off, fmt) END;
  END IF;
  RETURN to_char(p_at AT TIME ZONE tz, 'YYYY-MM-DD HH24:MI');
END $function$;

REVOKE ALL ON FUNCTION app.tenant_ts_text FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.tenant_ts_text TO app_rw, app_writer;
