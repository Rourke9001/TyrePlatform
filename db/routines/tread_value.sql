CREATE OR REPLACE FUNCTION app.tread_value(governing_mm numeric, removal_threshold_mm numeric, rand_per_mm numeric)
 RETURNS numeric
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT CASE WHEN governing_mm IS NOT NULL AND removal_threshold_mm IS NOT NULL AND rand_per_mm IS NOT NULL
              THEN round(GREATEST(0, (governing_mm - removal_threshold_mm) * rand_per_mm), 2) END
$function$;
