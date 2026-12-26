CREATE OR REPLACE FUNCTION app.queue_odometer_writers()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
BEGIN
  UPDATE app.vehicle v SET current_odometer = v.current_odometer WHERE v.id = NEW.vehicle_id;
  RETURN NEW;
END $function$;
