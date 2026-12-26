CREATE OR REPLACE FUNCTION app.configuration_is_not_backdated()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
BEGIN
  IF NEW.effective_from = '-infinity' THEN
    IF EXISTS (SELECT 1 FROM app.configuration c
                WHERE c.tenant_id = NEW.tenant_id AND c.key = NEW.key) THEN
      RAISE EXCEPTION USING ERRCODE = 'TY023',
        MESSAGE = 'this fleet already has a configuration row for this key; only a key''s first row may be dated -infinity, so date this one now or later (FR-CFG-051, SRS 5.1 errata E1)';
    END IF;
  ELSIF NEW.effective_from < now() THEN
    RAISE EXCEPTION USING ERRCODE = 'TY023',
      MESSAGE = 'a configuration row is never dated before the transaction that writes it; date it now or later (FR-CFG-051)';
  END IF;
  RETURN NEW;
END $function$;
