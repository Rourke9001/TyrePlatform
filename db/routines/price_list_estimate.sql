CREATE OR REPLACE FUNCTION app.price_list_estimate(p_size uuid, p_brand uuid, p_on date, p_pattern uuid DEFAULT NULL::uuid)
 RETURNS TABLE(typical_price numeric, effective_from date, brand_id uuid)
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
  SELECT p.typical_price, p.effective_from, p.brand_id
    FROM app.tyre_price_list p
    JOIN app.tenant tn ON tn.id = p.tenant_id
   WHERE p.tenant_id = app.current_tenant_id()
     AND p.size_id = p_size
     AND (p.brand_id IS NULL
          OR p.brand_id = COALESCE((SELECT pt.brand_id FROM app.tyre_pattern pt
                                     WHERE pt.tenant_id = app.current_tenant_id() AND pt.id = p_pattern),
                                   p_brand))
     AND p.effective_from <= COALESCE(p_on, app.tenant_today(tn.timezone))
   ORDER BY (p.brand_id IS NULL), p.effective_from DESC
   LIMIT 1
$function$;
