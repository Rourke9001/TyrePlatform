CREATE OR REPLACE FUNCTION app.reject_configuration_change_with_history()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
BEGIN
  IF NEW.configuration_id IS NOT DISTINCT FROM OLD.configuration_id
     AND NEW.unit_kind IS NOT DISTINCT FROM OLD.unit_kind THEN
    RETURN NEW;
  END IF;

  IF app.unit_has_history(OLD.id) THEN
    IF NEW.configuration_id IS DISTINCT FROM OLD.configuration_id THEN
      RAISE EXCEPTION USING
        ERRCODE  = 'TY008',
        MESSAGE  = 'axle configuration cannot change once the unit has history',
        HINT     = 'correct a wrong configuration by retiring the unit and re-adding it, or by a dated migration that moves the history with it, never by an edit';
    END IF;
    RAISE EXCEPTION USING
      ERRCODE  = 'TY008',
      MESSAGE  = 'unit kind cannot change once the unit has history',
      HINT     = 'correct a wrong kind by retiring the unit and adding it again';
  END IF;

  RETURN NEW;
END $function$;
