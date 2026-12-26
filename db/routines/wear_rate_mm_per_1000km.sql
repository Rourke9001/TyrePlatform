CREATE OR REPLACE FUNCTION app.wear_rate_mm_per_1000km(tread_earlier numeric, tread_later numeric, odo_earlier bigint, odo_later bigint)
 RETURNS numeric
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT CASE WHEN odo_later > odo_earlier
              THEN round(((tread_earlier - tread_later) / (odo_later - odo_earlier)) * 1000, 4)
              ELSE NULL END
$function$;
