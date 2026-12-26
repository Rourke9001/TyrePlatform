CREATE OR REPLACE FUNCTION app.refresh_governing_tread()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE target uuid; row_tenant uuid; target_tenant uuid;
BEGIN
  target     := COALESCE(NEW.reading_id, OLD.reading_id);
  row_tenant := COALESCE(NEW.tenant_id,  OLD.tenant_id);
  SELECT r.tenant_id INTO target_tenant FROM app.reading r WHERE r.id = target;
  -- No reading left means that the delete of a reading is cascading here.
  IF target_tenant IS NULL THEN
    RETURN NULL;
  END IF;
  IF target_tenant <> row_tenant THEN
    RAISE EXCEPTION 'reading_measurement tenant does not match reading tenant'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Row security does not bind this function's owner. The tenant is also the first
  -- column of the index that MIN() uses.
  UPDATE app.reading r
     SET governing_tread_mm = (SELECT min(m.tread_mm)
                                 FROM app.reading_measurement m
                                WHERE m.tenant_id = row_tenant
                                  AND m.reading_id = target)
   WHERE r.id = target;
  RETURN NULL;
END $function$;

REVOKE ALL ON FUNCTION app.refresh_governing_tread FROM PUBLIC;
