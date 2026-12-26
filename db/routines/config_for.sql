CREATE OR REPLACE FUNCTION app.config_for(p_tenant uuid, p_key text, p_before timestamp with time zone)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
AS $function$
  SELECT c.value
    FROM app.configuration c
   WHERE c.tenant_id = p_tenant
     AND c.key = p_key
     AND c.effective_from < p_before
   ORDER BY c.effective_from DESC
   LIMIT 1
$function$;
