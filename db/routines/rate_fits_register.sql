CREATE OR REPLACE FUNCTION app.rate_fits_register(p_rand_per_mm numeric)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
AS $function$
  -- tyre.rand_per_mm is numeric(12,4).
  SELECT p_rand_per_mm < 100000000
$function$;
