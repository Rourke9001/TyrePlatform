CREATE OR REPLACE FUNCTION app.odometer_import_problems(p_text text)
 RETURNS TABLE(line_no integer, column_name text, problem text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
  SELECT r.line_no, r.column_name, r.problem
    FROM app.odometer_import_rows(p_text) r
   WHERE r.problem IS NOT NULL
   ORDER BY r.line_no NULLS FIRST, r.column_name NULLS FIRST, r.problem;
$function$;

REVOKE ALL ON FUNCTION app.odometer_import_problems FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.odometer_import_problems TO app_rw;
