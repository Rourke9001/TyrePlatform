CREATE OR REPLACE FUNCTION app.tenant_consent_is_written_once()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
BEGIN
  RAISE EXCEPTION USING ERRCODE = 'TY027',
    MESSAGE = 'a consent record is written once; a change of consent is a new record';
END $function$;
