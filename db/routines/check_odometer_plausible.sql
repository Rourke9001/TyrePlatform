CREATE OR REPLACE FUNCTION app.check_odometer_plausible()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  f record;
BEGIN
  -- Two writers on one unit take turns here, so the later one is judged against the earlier.
  UPDATE app.vehicle v SET current_odometer = v.current_odometer WHERE v.id = NEW.vehicle_id;
  SELECT * INTO f FROM app.odometer_fit(NEW.tenant_id, NEW.vehicle_id, NEW.reading_date, NEW.odometer_km);
  CASE f.clash
    WHEN 'BELOW' THEN
      RAISE EXCEPTION 'odometer went backwards for vehicle % (% km on %, % km on %)',
        NEW.vehicle_id, f.other_km, f.other_day, NEW.odometer_km, NEW.reading_date
        USING ERRCODE = 'TY001';
    WHEN 'ABOVE' THEN
      RAISE EXCEPTION 'odometer reading % km on % for vehicle % exceeds later reading % km on %',
        NEW.odometer_km, NEW.reading_date, NEW.vehicle_id, f.other_km, f.other_day
        USING ERRCODE = 'TY001';
    WHEN 'CLIMB' THEN
      RAISE EXCEPTION 'implausible distance for vehicle %: % km on % is % km in % day(s) from % km on %; the ceiling is % km a day',
        NEW.vehicle_id, NEW.odometer_km, NEW.reading_date, NEW.odometer_km - f.other_km,
        NEW.reading_date - f.other_day, f.other_km, f.other_day, f.ceiling_km
        USING ERRCODE = 'TY002';
    WHEN 'NEXT_CLIMB' THEN
      RAISE EXCEPTION 'implausible distance for vehicle %: % km on % leaves % km in % day(s) to % km on %; the ceiling is % km a day',
        NEW.vehicle_id, NEW.odometer_km, NEW.reading_date, f.other_km - NEW.odometer_km::numeric,
        f.other_day - NEW.reading_date, f.other_km, f.other_day, f.ceiling_km
        USING ERRCODE = 'TY002';
    ELSE
      NULL;
  END CASE;
  RETURN NEW;
END $function$;
