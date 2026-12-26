CREATE OR REPLACE FUNCTION app.refuse_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
BEGIN
  RAISE EXCEPTION USING ERRCODE = 'TY035',
    MESSAGE = format('a %s row is never edited; a change is a new row', TG_TABLE_NAME);
END $function$;
