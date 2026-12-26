CREATE OR REPLACE FUNCTION app.tread_value(governing_mm numeric, removal_threshold_mm numeric, rand_per_mm numeric)
 RETURNS numeric
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT round(GREATEST(0, (COALESCE(governing_mm,0) - removal_threshold_mm) * COALESCE(rand_per_mm,0)), 2)
$function$;
