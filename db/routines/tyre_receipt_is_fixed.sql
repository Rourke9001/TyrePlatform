CREATE OR REPLACE FUNCTION app.tyre_receipt_is_fixed()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
BEGIN
  RAISE EXCEPTION USING ERRCODE = 'TY026',
    MESSAGE = 'a tyre''s receipt is set when it is received and never changes';
END $function$;
