CREATE OR REPLACE FUNCTION app.catalogue_file_parse(p_text text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  doc text := ltrim(p_text, chr(65279));
BEGIN
  IF doc IS JSON AND NOT (doc IS JSON WITH UNIQUE KEYS) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY024',
      MESSAGE = 'a key repeats inside one object of the file, and only its last value would load; name each section and each field once';
  END IF;
  RETURN doc::jsonb;
END $function$;
