CREATE OR REPLACE FUNCTION app.current_tenant_id()
 RETURNS uuid
 LANGUAGE sql
 STABLE
AS $function$
  SELECT nullif(current_setting('app.tenant_id', true), '')::uuid
$function$;

GRANT EXECUTE ON FUNCTION app.current_tenant_id TO app_rw;
