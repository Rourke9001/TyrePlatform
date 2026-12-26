CREATE OR REPLACE FUNCTION app.odometer_bounds(p_tenant uuid, p_vehicle uuid, p_day date, p_file jsonb DEFAULT '[]'::jsonb)
 RETURNS TABLE(floor_km bigint, floor_day date, floor_source text, floor_line integer, base_km bigint, base_day date, base_source text, base_line integer, next_day date, next_low_km bigint, next_low_source text, next_low_line integer, next_high_km bigint, next_high_source text, next_high_line integer, latest_km bigint, latest_day date, ceiling_km integer, next_ceiling_km integer, max_km bigint, rate_km_per_day numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
  WITH pool AS (
    SELECT o.reading_date AS d, o.odometer_km AS km, o.source::text AS src, NULL::int AS line
      FROM app.vehicle_odometer_reading o
     WHERE o.tenant_id = p_tenant AND o.vehicle_id = p_vehicle
    UNION ALL
    SELECT (e ->> 'day')::date, (e ->> 'km')::bigint, 'FILE', (e ->> 'line')::int
      FROM jsonb_array_elements(COALESCE(p_file, '[]')) e
  ),
  days AS (
    SELECT max(pool.d) FILTER (WHERE pool.d <= p_day) AS floor_d,
           max(pool.d) FILTER (WHERE pool.d < p_day) AS base_d,
           min(pool.d) FILTER (WHERE pool.d > p_day) AS next_d,
           max(pool.d) AS latest_d
      FROM pool
  ),
  fl AS (SELECT pool.* FROM pool JOIN days ON pool.d = days.floor_d ORDER BY pool.km DESC, pool.src, pool.line LIMIT 1),
  bs AS (SELECT pool.* FROM pool JOIN days ON pool.d = days.base_d ORDER BY pool.km DESC, pool.src, pool.line LIMIT 1),
  nl AS (SELECT pool.* FROM pool JOIN days ON pool.d = days.next_d ORDER BY pool.km, pool.src, pool.line LIMIT 1),
  nh AS (SELECT pool.* FROM pool JOIN days ON pool.d = days.next_d ORDER BY pool.km DESC, pool.src, pool.line LIMIT 1),
  lt AS (SELECT pool.* FROM pool JOIN days ON pool.d = days.latest_d ORDER BY pool.km DESC, pool.src, pool.line LIMIT 1),
  -- TODO TYRE-244: the end of the tenant's day, not UTC's.
  k AS (
    SELECT app.config_whole_number(app.config_for(p_tenant, 'odometer_max_daily_km', i.at)) AS c,
           app.config_whole_number(app.config_for(p_tenant, 'odometer_rate_window_days', i.at)) AS w
      FROM (SELECT least((p_day + 1)::timestamp AT TIME ZONE 'UTC', now()) AS at) i
  ),
  kn AS (
    SELECT app.config_whole_number(app.config_for(p_tenant, 'odometer_max_daily_km',
             least((days.next_d + 1)::timestamp AT TIME ZONE 'UTC', now()))) AS c
      FROM days WHERE days.next_d IS NOT NULL
  ),
  r AS (
    SELECT round((max(pool.km) - min(pool.km))::numeric / NULLIF(max(pool.d) - min(pool.d), 0), 2) AS rate
      FROM pool CROSS JOIN k
     WHERE pool.d <= p_day AND pool.d > p_day - k.w
  ),
  mx AS (SELECT bs.km + k.c::numeric * GREATEST(1, p_day - bs.d) AS km FROM bs CROSS JOIN k)
  SELECT fl.km, fl.d, fl.src, fl.line,
         bs.km, bs.d, bs.src, bs.line,
         days.next_d, nl.km, nl.src, nl.line, nh.km, nh.src, nh.line,
         lt.km, lt.d,
         k.c, kn.c, CASE WHEN mx.km <= 9223372036854775807 THEN mx.km::bigint END, r.rate
    FROM days
   CROSS JOIN k
   CROSS JOIN r
    LEFT JOIN mx ON true
    LEFT JOIN kn ON true
    LEFT JOIN fl ON true
    LEFT JOIN bs ON true
    LEFT JOIN nl ON true
    LEFT JOIN nh ON true
    LEFT JOIN lt ON true;
$function$;

REVOKE ALL ON FUNCTION app.odometer_bounds FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.odometer_bounds TO app_rw;
