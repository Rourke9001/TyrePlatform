CREATE OR REPLACE FUNCTION app.photo_is_held_to_its_reading()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  insp_id uuid;
  capturer uuid;
  lim int;
BEGIN
  SELECT i.id, i.user_id INTO insp_id, capturer
    FROM app.reading r
    JOIN app.inspection i ON i.tenant_id = r.tenant_id AND i.id = r.inspection_id
   WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.reading_id;
  IF NOT FOUND THEN
    IF NEW.reading_id IS NOT NULL AND NEW.tenant_id = app.current_tenant_id() THEN
      RAISE EXCEPTION USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'photo_reading_id_fkey',
        MESSAGE = 'a photograph names a reading this fleet does not hold';
    END IF;
    NEW.storage_key := NULL;
    RETURN NEW;
  END IF;
  NEW.storage_key := format('%s/%s/%s.jpg', NEW.tenant_id, insp_id, NEW.client_uuid);
  IF app.current_actor_id() IS DISTINCT FROM capturer THEN
    RAISE EXCEPTION USING ERRCODE = 'TY032',
      MESSAGE = 'a photograph is attached only by the user who captured its inspection (ADR-0026)';
  END IF;
  NEW.slot := (SELECT count(*) FROM app.photo p
                WHERE p.tenant_id = NEW.tenant_id AND p.reading_id = NEW.reading_id) + 1;
  lim := (app.photo_settings(NEW.tenant_id, now()) ->> 'maxPerPosition')::int;
  IF NEW.slot > lim THEN
    RAISE EXCEPTION USING ERRCODE = 'TY034',
      MESSAGE = 'this reading already carries as many photographs as the fleet allows on one tyre (NFR-CST-006)';
  END IF;
  RETURN NEW;
END $function$;
