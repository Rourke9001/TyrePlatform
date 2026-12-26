CREATE OR REPLACE FUNCTION app.catalogue_file_rows(p_payload jsonb, p_section text, p_fields text[])
 RETURNS TABLE(pos bigint, rw jsonb)
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  sec   jsonb := p_payload -> p_section;
  extra text;
BEGIN
  IF sec IS NULL OR jsonb_typeof(sec) = 'null' THEN
    RETURN;
  END IF;
  IF jsonb_typeof(sec) <> 'array' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY024',
      MESSAGE = format('%s is not a list; each section is a JSON array of rows', p_section);
  END IF;
  FOR rw, pos IN SELECT e.value, e.ordinality FROM jsonb_array_elements(sec) WITH ORDINALITY e LOOP
    IF jsonb_typeof(rw) <> 'object' THEN
      RAISE EXCEPTION USING ERRCODE = 'TY024',
        MESSAGE = format('%s row %s is not an object; each row is a JSON object of fields', p_section, pos);
    END IF;
    SELECT min(k.key) INTO extra FROM jsonb_object_keys(rw) AS k(key) WHERE k.key <> ALL (p_fields);
    IF extra IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'TY024',
        MESSAGE = format('%s row %s: %L is not a field; the fields are %s',
                         p_section, pos, extra, array_to_string(p_fields, ', '));
    END IF;
    RETURN NEXT;
  END LOOP;
END $function$;
