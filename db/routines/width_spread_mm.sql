CREATE OR REPLACE FUNCTION app.width_spread_mm(p_reading_id uuid)
 RETURNS numeric
 LANGUAGE sql
 STABLE
AS $function$
  SELECT max(tread_mm) - min(tread_mm) FROM app.reading_measurement WHERE reading_id = p_reading_id
$function$;
