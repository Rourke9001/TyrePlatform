CREATE OR REPLACE FUNCTION app.place_movement(p_on date, p_tyres uuid[], p_vehicles uuid[] DEFAULT ARRAY[]::uuid[], p_positions uuid[] DEFAULT ARRAY[]::uuid[])
 RETURNS timestamp with time zone
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  tz         text;
  today      date;
  last_at    timestamptz;
  last_words text;
  last_day   date;
BEGIN
  SELECT t.timezone INTO tz FROM app.tenant t WHERE t.id = app.current_tenant_id();
  today := app.tenant_today(tz);
  IF p_on > today THEN
    RAISE EXCEPTION USING ERRCODE = 'TY014',
      MESSAGE = 'a movement is recorded on or before today, never on a future date';
  END IF;
  SELECT m.at, m.words INTO last_at, last_words
    FROM app.last_movement(p_tyres, p_vehicles, p_positions) m;
  IF p_on IS NULL OR p_on = today THEN
    IF last_at > now() THEN
      RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = last_words;
    END IF;
    RETURN now();
  END IF;
  IF last_at IS NULL THEN
    RETURN app.tenant_day_instant(p_on);
  END IF;
  last_day := app.tenant_today(tz, last_at);
  IF last_day > p_on THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = last_words;
  ELSIF last_day = p_on THEN
    RETURN last_at + interval '1 microsecond';
  END IF;
  RETURN app.tenant_day_instant(p_on);
END $function$;

REVOKE ALL ON FUNCTION app.place_movement FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.place_movement TO app_rw;
