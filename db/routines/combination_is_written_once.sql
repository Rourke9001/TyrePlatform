CREATE OR REPLACE FUNCTION app.combination_is_written_once()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
BEGIN
  IF OLD.effective_to IS NOT NULL THEN
    RAISE EXCEPTION USING
      ERRCODE = 'TY017',
      MESSAGE = 'an ended rig cannot be changed',
      HINT    = 'set a new rig; composition history is never rewritten (FR-VEH-031)';
  END IF;
  IF NEW.id                IS DISTINCT FROM OLD.id
  OR NEW.tenant_id         IS DISTINCT FROM OLD.tenant_id
  OR NEW.motive_vehicle_id IS DISTINCT FROM OLD.motive_vehicle_id
  OR NEW.effective_from    IS DISTINCT FROM OLD.effective_from
  OR NEW.created_at        IS DISTINCT FROM OLD.created_at
  OR NEW.created_by        IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION USING
      ERRCODE = 'TY017',
      MESSAGE = 'an open rig can only be ended, never edited',
      HINT    = 'end it and set a new one with the members you meant';
  END IF;
  RETURN NEW;
END $function$;
