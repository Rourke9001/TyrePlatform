CREATE OR REPLACE FUNCTION app.target_pressure_is_not_backdated()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
BEGIN
  IF NEW.effective_from = '-infinity' THEN
    -- A size row outranks class rows, so a baseline that overlaps one would change how
    -- past readings are judged.
    IF EXISTS (SELECT 1 FROM app.target_pressure p
                WHERE p.tenant_id = NEW.tenant_id
                  AND (p.size_id IS NULL OR NEW.size_id IS NULL OR p.size_id = NEW.size_id)
                  AND (p.axle_class IS NULL OR NEW.axle_class IS NULL OR p.axle_class = NEW.axle_class)) THEN
      RAISE EXCEPTION USING ERRCODE = 'TY023',
        MESSAGE = 'a target_pressure row of this fleet already covers part of this scope; only a row no other overlaps may be dated -infinity, so date this one now or later (FR-CFG-051, U268)';
    END IF;
  ELSIF NEW.effective_from < now() THEN
    RAISE EXCEPTION USING ERRCODE = 'TY023',
      MESSAGE = 'a target_pressure row is never dated before the transaction that writes it; date it now or later (FR-CFG-051)';
  END IF;
  RETURN NEW;
END $function$;
