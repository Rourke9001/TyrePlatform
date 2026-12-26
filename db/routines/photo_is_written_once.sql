CREATE OR REPLACE FUNCTION app.photo_is_written_once()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
BEGIN
  RAISE EXCEPTION USING ERRCODE = 'TY035',
    MESSAGE = 'a photograph''s record is never edited; it is written once (DR-011, U271)';
END $function$;
