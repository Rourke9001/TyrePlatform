CREATE OR REPLACE FUNCTION app.threshold_policy_in_force(p_tenant uuid, p_operating_group uuid, p_axle_class app.axle_class)
 RETURNS app.threshold_policy
 LANGUAGE sql
 STABLE
AS $function$
  SELECT app.threshold_policy_in_force_at(p_tenant, p_operating_group, p_axle_class, now())
$function$;
