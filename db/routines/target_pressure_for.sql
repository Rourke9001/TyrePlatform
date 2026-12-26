CREATE OR REPLACE FUNCTION app.target_pressure_for(p_tenant uuid, p_size uuid, p_axle_class app.axle_class, p_before timestamp with time zone)
 RETURNS app.target_pressure
 LANGUAGE sql
 STABLE
AS $function$
  SELECT tp.* FROM app.target_pressure tp
   WHERE p_axle_class IS DISTINCT FROM 'SPARE'::app.axle_class
     AND tp.tenant_id = p_tenant
     AND (tp.axle_class IS NULL OR tp.axle_class = p_axle_class)
     AND (tp.size_id IS NULL OR tp.size_id = p_size)
     AND tp.effective_from < p_before
   ORDER BY (tp.size_id IS NOT NULL) DESC, (tp.axle_class IS NOT NULL) DESC, tp.effective_from DESC
   LIMIT 1
$function$;
