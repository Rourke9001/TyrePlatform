CREATE OR REPLACE FUNCTION app.tread_band_list(p_bands jsonb)
 RETURNS TABLE(ordinal integer, lower_mm numeric, upper_exclusive_mm numeric, label text)
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT row_number() OVER (ORDER BY x.lo)::int,
         x.lo,
         lead(x.lo) OVER (ORDER BY x.lo),
         CASE WHEN lead(x.lo) OVER (ORDER BY x.lo) IS NULL
              THEN trim_scale(x.lo)::text || ' mm and over'
              ELSE trim_scale(x.lo)::text || ' to under '
                   || trim_scale(lead(x.lo) OVER (ORDER BY x.lo))::text || ' mm' END
    FROM (SELECT (e->>0)::numeric AS lo
            FROM jsonb_array_elements(p_bands) e) x
$function$;
