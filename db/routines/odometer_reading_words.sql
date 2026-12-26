CREATE OR REPLACE FUNCTION app.odometer_reading_words(p_km bigint, p_day date, p_source text, p_line integer DEFAULT NULL::integer)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
  SELECT to_char(p_km, 'FM9,999,999,999,999,999,990') || ' km on ' || to_char(p_day, 'DD Mon YYYY') || ', '
         || CASE p_source
              WHEN 'INSPECTION'    THEN 'from an inspection'
              WHEN 'IMPORT'        THEN 'imported'
              WHEN 'MANUAL'        THEN 'entered by hand'
              WHEN 'FUEL_RECORD'   THEN 'from a fuel record'
              WHEN 'LOGBOOK'       THEN 'from a logbook'
              WHEN 'SERVICE_SHEET' THEN 'from a service sheet'
              WHEN 'TPMS'          THEN 'from a pressure sensor'
              WHEN 'TELEMATICS'    THEN 'from telematics'
              WHEN 'FILE'          THEN 'from this file, line ' || p_line
              ELSE lower(p_source)
            END;
$function$;

REVOKE ALL ON FUNCTION app.odometer_reading_words FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.odometer_reading_words TO app_rw;
