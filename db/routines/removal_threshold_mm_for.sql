CREATE OR REPLACE FUNCTION app.removal_threshold_mm_for(p_tenant uuid, p_before timestamp with time zone)
 RETURNS numeric
 LANGUAGE sql
 STABLE
AS $function$
  SELECT (app.threshold_policy_for(p_tenant, NULL, NULL, p_before)).retread_threshold_mm
$function$;
