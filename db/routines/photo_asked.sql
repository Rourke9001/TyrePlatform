CREATE OR REPLACE FUNCTION app.photo_asked(p_inspection uuid, p_reading uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
  SELECT EXISTS (SELECT 1 FROM app.inspection_warning w
                  WHERE w.inspection_id = p_inspection AND w.reading_id = p_reading
                    AND w.warning_code = 'FR-INS-039')
$function$;
