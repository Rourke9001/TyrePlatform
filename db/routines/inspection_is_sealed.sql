CREATE OR REPLACE FUNCTION app.inspection_is_sealed()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE v_insp uuid; v_created timestamptz;
BEGIN
  IF TG_TABLE_NAME = 'reading_measurement' THEN
    SELECT r.inspection_id INTO v_insp FROM app.reading r WHERE r.id = NEW.reading_id;
  ELSE
    v_insp := NEW.inspection_id;
  END IF;
  SELECT i.created_at INTO v_created FROM app.inspection i WHERE i.id = v_insp;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;
  IF v_created IS DISTINCT FROM transaction_timestamp() THEN
    RAISE EXCEPTION USING
      ERRCODE = 'TY020',
      MESSAGE = format('inspection %s was submitted at %s and is sealed; %s cannot be added to it',
                       v_insp, v_created,
                       CASE TG_TABLE_NAME
                         WHEN 'inspection_warning' THEN 'a warning'
                         WHEN 'inspection_absent_spare' THEN 'a spare reported absent'
                         ELSE 'a ' || replace(TG_TABLE_NAME, '_', ' ')
                       END),
      HINT    = 'void the inspection and capture the unit again (FR-INS-012)';
  END IF;
  RETURN NEW;
END $function$;
