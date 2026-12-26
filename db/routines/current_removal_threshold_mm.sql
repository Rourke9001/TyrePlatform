CREATE OR REPLACE FUNCTION app.current_removal_threshold_mm()
 RETURNS numeric
 LANGUAGE sql
 STABLE
AS $function$
  SELECT (app.threshold_policy_in_force(app.current_tenant_id(), NULL, NULL)).retread_threshold_mm
$function$;
