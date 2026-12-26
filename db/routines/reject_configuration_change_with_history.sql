CREATE OR REPLACE FUNCTION app.reject_configuration_change_with_history()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
BEGIN
  IF NEW.configuration_id IS NOT DISTINCT FROM OLD.configuration_id
     AND (OLD.unit_kind IS NULL OR NEW.unit_kind IS NOT DISTINCT FROM OLD.unit_kind) THEN
    RETURN NEW;
  END IF;

  IF EXISTS (SELECT 1 FROM app.fitment    f WHERE f.vehicle_id = OLD.id)
     OR EXISTS (SELECT 1 FROM app.inspection i WHERE i.vehicle_id = OLD.id)
     OR EXISTS (SELECT 1 FROM app.reading    r WHERE r.vehicle_id = OLD.id) THEN
    IF NEW.configuration_id IS DISTINCT FROM OLD.configuration_id THEN
      RAISE EXCEPTION USING
        ERRCODE  = 'TY008',
        MESSAGE  = 'axle configuration cannot change once the unit has history',
        HINT     = 'correct a wrong configuration by retiring the unit and re-adding it, or by a dated migration that moves the history with it, never by an edit';
    END IF;
    RAISE EXCEPTION USING
      ERRCODE  = 'TY008',
      MESSAGE  = 'unit kind cannot change once the unit has history',
      HINT     = 'a NULL kind may be backfilled once; correcting a known kind is a retire-and-re-add (D11(ii))';
  END IF;

  RETURN NEW;
END $function$;
