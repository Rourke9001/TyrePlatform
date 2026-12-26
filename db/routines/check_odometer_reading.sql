CREATE OR REPLACE FUNCTION app.check_odometer_reading(p_vehicle uuid, p_day date, p_km bigint)
 RETURNS TABLE(previous_day date, previous_km bigint, previous_source text, km_per_day bigint)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  tid     constant uuid := app.current_tenant_id();
  kind    app.unit_kind;
  horizon date;
  today   date;
  same    record;
  f       record;
BEGIN
  IF p_day IS NULL OR p_km IS NULL OR p_km < 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'TY037', MESSAGE = 'A reading needs a day and an odometer of zero or more.';
  END IF;
  SELECT v.unit_kind INTO kind FROM app.vehicle v WHERE v.tenant_id = tid AND v.id = p_vehicle;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY037', MESSAGE = 'No such unit in this fleet.';
  END IF;
  IF NOT app.unit_has_odometer(kind) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY037', MESSAGE = 'This unit has no odometer to record.';
  END IF;
  SELECT t.history_horizon, app.tenant_today(t.timezone) INTO horizon, today FROM app.tenant t WHERE t.id = tid;
  IF p_day < horizon THEN
    RAISE EXCEPTION USING ERRCODE = 'TY037',
      MESSAGE = format('Readings before %s, the day this fleet went live, come from the history import.',
                       to_char(horizon, 'DD Mon YYYY'));
  END IF;
  IF p_day > today THEN
    RAISE EXCEPTION USING ERRCODE = 'TY037',
      MESSAGE = format('A reading cannot be dated after today, %s.', to_char(today, 'DD Mon YYYY'));
  END IF;
  SELECT o.odometer_km, o.reading_date, o.source::text AS src INTO same
    FROM app.vehicle_odometer_reading o
   WHERE o.tenant_id = tid AND o.vehicle_id = p_vehicle AND o.reading_date = p_day
   ORDER BY o.odometer_km DESC, o.source::text LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY037',
      MESSAGE = format('This unit already has %s.', app.odometer_reading_words(same.odometer_km, same.reading_date, same.src));
  END IF;

  SELECT * INTO f FROM app.odometer_fit(tid, p_vehicle, p_day, p_km);
  IF f.clash = 'BELOW' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY037',
      MESSAGE = format('That is below the reading before it: %s.',
                       app.odometer_reading_words(f.other_km, f.other_day, f.other_source));
  ELSIF f.clash = 'ABOVE' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY037',
      MESSAGE = format('That is above the reading after it: %s.',
                       app.odometer_reading_words(f.other_km, f.other_day, f.other_source));
  ELSIF f.clash = 'CLIMB' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY037',
      MESSAGE = format('That is %s km in %s since %s; this fleet allows %s km a day.',
                       to_char(p_km - f.other_km, 'FM9,999,999,999,999,999,990'),
                       CASE WHEN p_day - f.other_day = 1 THEN '1 day' ELSE (p_day - f.other_day) || ' days' END,
                       app.odometer_reading_words(f.other_km, f.other_day, f.other_source),
                       to_char(f.ceiling_km, 'FM9,999,999,999,999,999,990'));
  ELSIF f.clash = 'NEXT_CLIMB' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY037',
      MESSAGE = format('That leaves %s km in %s to the reading after it, %s; this fleet allows %s km a day.',
                       to_char(f.other_km - p_km, 'FM9,999,999,999,999,999,990'),
                       CASE WHEN f.other_day - p_day = 1 THEN '1 day' ELSE (f.other_day - p_day) || ' days' END,
                       app.odometer_reading_words(f.other_km, f.other_day, f.other_source),
                       to_char(f.ceiling_km, 'FM9,999,999,999,999,999,990'));
  END IF;

  previous_day := f.prev_day;
  previous_km := f.prev_km;
  previous_source := f.prev_source;
  km_per_day := round((p_km - f.prev_km)::numeric / GREATEST(1, p_day - f.prev_day))::bigint;
  RETURN NEXT;
END $function$;

REVOKE ALL ON FUNCTION app.check_odometer_reading FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.check_odometer_reading TO app_rw;
