CREATE OR REPLACE FUNCTION app.odometer_import_preview(p_text text)
 RETURNS TABLE(fleet_number text, to_load integer, on_record integer, rows_without_reading integer, first_day date, last_day date, first_km bigint, last_km bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
  WITH x AS (SELECT * FROM app.odometer_import_rows(p_text))
  SELECT x.fleet_number,
         (count(DISTINCT x.reading_date) FILTER (WHERE x.outcome = 'LOAD'))::int,
         (count(DISTINCT x.reading_date) FILTER (WHERE x.outcome = 'ON_RECORD'))::int,
         (count(*) FILTER (WHERE x.outcome IN ('NO_ODOMETER', 'BLANK')))::int,
         min(x.reading_date) FILTER (WHERE x.outcome IN ('LOAD', 'ON_RECORD')),
         max(x.reading_date) FILTER (WHERE x.outcome IN ('LOAD', 'ON_RECORD')),
         (array_agg(x.odometer_km ORDER BY x.reading_date) FILTER (WHERE x.outcome IN ('LOAD', 'ON_RECORD')))[1],
         (array_agg(x.odometer_km ORDER BY x.reading_date DESC) FILTER (WHERE x.outcome IN ('LOAD', 'ON_RECORD')))[1]
    FROM x
   WHERE NOT EXISTS (SELECT 1 FROM x p WHERE p.problem IS NOT NULL)
   GROUP BY x.vehicle_id, x.fleet_number
   ORDER BY x.fleet_number;
$function$;

REVOKE ALL ON FUNCTION app.odometer_import_preview FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.odometer_import_preview TO app_rw;
