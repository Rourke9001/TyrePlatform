CREATE OR REPLACE FUNCTION app.tenant_consent_is_not_future_dated()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
BEGIN
  IF NEW.occurred_at > now() THEN
    RAISE EXCEPTION USING ERRCODE = 'TY027',
      MESSAGE = 'consent is recorded as given now or earlier, never at a future time';
  END IF;
  RETURN NEW;
END $function$;
