CREATE OR REPLACE FUNCTION app.rand_per_mm(purchase_price numeric, new_tread_mm numeric, removal_threshold_mm numeric)
 RETURNS numeric
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT CASE WHEN new_tread_mm > removal_threshold_mm
              THEN round(purchase_price / (new_tread_mm - removal_threshold_mm), 4)
              ELSE NULL END
$function$;
