CREATE OR REPLACE FUNCTION app.threshold_policy_in_force_at(p_tenant uuid, p_operating_group uuid, p_axle_class app.axle_class, p_at timestamp with time zone)
 RETURNS app.threshold_policy
 LANGUAGE sql
 STABLE
AS $function$
  SELECT p.* FROM app.threshold_policy p
   WHERE p.tenant_id = p_tenant
     AND (p.operating_group_id IS NULL OR p.operating_group_id = p_operating_group)
     AND (p.axle_class IS NULL OR p.axle_class = p_axle_class)
     AND p.effective_from <= p_at
   ORDER BY (p.operating_group_id IS NULL), (p.axle_class IS NULL), p.effective_from DESC
   LIMIT 1
$function$;
