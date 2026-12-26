CREATE OR REPLACE FUNCTION app.history_horizon_is_locked()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
BEGIN
  IF EXISTS (SELECT 1 FROM app.vehicle_odometer_reading o WHERE o.tenant_id = NEW.id AND o.imported) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY039',
      MESSAGE = format('this fleet has imported history behind its horizon of %s, so the horizon is fixed; '
                       'moving it would reclassify that history', OLD.history_horizon);
  END IF;
  RETURN NEW;
END $function$;
