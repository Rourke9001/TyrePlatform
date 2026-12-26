CREATE OR REPLACE FUNCTION app.wear_rate_mm_per_month(p_tyre_id uuid)
 RETURNS TABLE(rate_mm_per_month numeric, reading_count integer, span_days integer, last_read_at timestamp with time zone)
 LANGUAGE sql
 STABLE
AS $function$
  WITH pts AS (
    SELECT extract(epoch FROM i.submitted_at - min(i.submitted_at) OVER ()) / 86400 AS day,
           i.submitted_at,
           r.governing_tread_mm AS mm
      FROM app.reading r
      JOIN app.inspection i ON i.id = r.inspection_id
     WHERE r.tyre_id = p_tyre_id
       AND r.governing_tread_mm IS NOT NULL
       AND i.state <> 'VOIDED'
  ), s AS (
    SELECT count(*) AS n, sum(day) AS sx, sum(mm) AS sy, sum(day * mm) AS sxy,
           sum(day * day) AS sxx, var_samp(day) AS var_day,
           max(day) - min(day) AS span, max(submitted_at) AS last_at
      FROM pts
  )
  SELECT CASE WHEN n >= 2 AND var_day > 0
              -- Wear is a negative slope, and it is reported as a positive rate.
              THEN round(-((n * sxy - sx * sy) / (n * sxx - sx * sx)) * 30.44, 4)
              ELSE NULL END,
         n::int,
         span::int,
         last_at
    FROM s
$function$;
