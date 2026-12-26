CREATE OR REPLACE FUNCTION app.configuration_is_written_once()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
BEGIN
  RAISE EXCEPTION USING ERRCODE = 'TY023',
    MESSAGE = 'a configuration row is never edited; a change is a new row dated now or later (FR-CFG-051)';
END $function$;
