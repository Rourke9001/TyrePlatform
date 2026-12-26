CREATE OR REPLACE FUNCTION app.threshold_policy_is_written_once()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
BEGIN
  RAISE EXCEPTION USING ERRCODE = 'TY023',
    MESSAGE = 'a threshold policy row is history and is never edited; a change is a new row with a later effective_from (FR-CFG-051)';
END $function$;
