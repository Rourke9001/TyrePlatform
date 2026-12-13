-- ============================================================================
--  Capture's odometer bounds and FR-INS-035's cohort move into SQL (TYRE-509)
--  Implements: FR-INS-020, FR-INS-032, FR-INS-033, FR-INS-035, BR-INS-002,
--  DR-020, FR-CFG-051; U310, U311 (TYRE-509), TYRE-244 c14138 to c14151.
--  Design: docs/superpowers/specs/2026-12-12-capture-rules-into-sql-design.md
-- ============================================================================
-- Every routine here is written as db/CLAUDE.md, Adding a function, says.
-- Suite sections 96a to 96z and privileged cases P50 to P54 pin it.

-- Each tenant that holds configuration gets a first odometer_rate_window_days
-- row at -infinity, the window seed_policy.py ships (FR-INS-020, rule 5). A
-- tenant that holds the key is skipped, since 000069 admits a -infinity row
-- only as a key's first.
INSERT INTO app.configuration (tenant_id, key, value, effective_from)
SELECT t.tenant_id, 'odometer_rate_window_days', '90'::jsonb, '-infinity'::timestamptz
  FROM (SELECT DISTINCT c.tenant_id FROM app.configuration c) t
 WHERE NOT EXISTS (SELECT 1 FROM app.configuration h
                    WHERE h.tenant_id = t.tenant_id AND h.key = 'odometer_rate_window_days');

-- A configured whole number, or NULL for anything the int cast would refuse.
-- The trigger reads its ceiling through this on every odometer write, and an
-- error there would block the inspection (FR-INS-020), so a malformed value
-- reads as absent and the check stands down as for no value (000021).
CREATE FUNCTION app.config_whole_number(p_value jsonb) RETURNS int
LANGUAGE sql IMMUTABLE
SET search_path = app, pg_temp AS $$
  SELECT CASE WHEN (p_value #>> '{}') ~ '^\s*[+-]?[0-9]{1,9}\s*$' THEN (p_value #>> '{}')::int END;
$$;

-- Where an odometer reading dated p_day may fall on a unit's timeline, with
-- p_file's rows merged in. The trigger, the import, manual entry and the
-- capture read all ask this, so none holds a copy of the rule.
--   floor: the highest reading on the latest day on or before p_day, that
--     day included (FR-INS-032, BR-INS-002, U310). A reading below it is
--     refused.
--   base: the highest reading on the latest day before p_day, which the climb
--     is measured from (DR-020, U311). Two readings on one day cannot be
--     ordered, so a same-day reading is never a base.
--   next: the lowest and highest readings on the earliest day after p_day.
--   latest: the highest reading on the latest day of all.
--   max_km: the base plus the ceiling per day since it, at least one day
--     (FR-INS-033). Null with no base or no ceiling, so the check stands down.
--   rate_km_per_day: the average daily distance over the configured window
--     ending on p_day (FR-INS-020), null with fewer than two days in it.
-- Ties order by km, then source, then file line.
CREATE FUNCTION app.odometer_bounds(p_tenant uuid, p_vehicle uuid, p_day date, p_file jsonb DEFAULT '[]')
RETURNS TABLE (floor_km bigint, floor_day date, floor_source text, floor_line int,
               base_km bigint, base_day date, base_source text, base_line int,
               next_day date, next_low_km bigint, next_low_source text, next_low_line int,
               next_high_km bigint, next_high_source text, next_high_line int,
               latest_km bigint, latest_day date,
               ceiling_km int, next_ceiling_km int, max_km bigint, rate_km_per_day numeric)
LANGUAGE sql STABLE
SET search_path = app, pg_temp AS $$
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
  -- A day's settings are those in force at the end of the day or now,
  -- whichever is earlier, so a row effective later today does not reach this
  -- morning's reading (FR-CFG-051). TODO TYRE-244 the end of the tenant's day, not UTC's.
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
  )
  SELECT fl.km, fl.d, fl.src, fl.line,
         bs.km, bs.d, bs.src, bs.line,
         days.next_d, nl.km, nl.src, nl.line, nh.km, nh.src, nh.line,
         lt.km, lt.d,
         k.c, kn.c, bs.km + k.c::bigint * GREATEST(1, p_day - bs.d), r.rate
    FROM days
   CROSS JOIN k
   CROSS JOIN r
    LEFT JOIN kn ON true
    LEFT JOIN fl ON true
    LEFT JOIN bs ON true
    LEFT JOIN nl ON true
    LEFT JOIN nh ON true
    LEFT JOIN lt ON true;
$$;

-- What the capture read serves for a unit's odometer on p_day, from
-- app.odometer_bounds alone: the last reading (the floor), the climb base,
-- FR-INS-033's plausible maximum, and FR-INS-020's projection, the last
-- reading carried forward by the rate over its age, served only for an age
-- above zero so a reading is never offered as itself.
-- p_keep_later serves the latest reading of all as the last, for a read with
-- no startedAt, since UTC dating writes a reading after a western tenant's
-- day. TODO TYRE-244 drop it once the write is dated on the tenant's day.
CREATE FUNCTION app.capture_odometer(p_vehicle uuid, p_day date, p_keep_later boolean)
RETURNS TABLE (last_km bigint, last_day date, last_age_days int, base_km bigint, base_age_days int,
               max_km bigint, projected_km bigint, rate_km_per_day numeric)
LANGUAGE sql STABLE
SET search_path = app, pg_temp AS $$
  SELECT l.km, l.d, p_day - l.d, b.base_km, p_day - b.base_day, b.max_km,
         CASE WHEN p_day - l.d > 0 THEN round(l.km + b.rate_km_per_day * (p_day - l.d))::bigint END,
         b.rate_km_per_day
    FROM app.odometer_bounds(app.current_tenant_id(), p_vehicle, p_day) b
   CROSS JOIN LATERAL (
     SELECT CASE WHEN p_keep_later THEN b.latest_km ELSE b.floor_km END AS km,
            CASE WHEN p_keep_later THEN b.latest_day ELSE b.floor_day END AS d) l;
$$;

REVOKE ALL ON FUNCTION app.config_whole_number(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.config_whole_number(jsonb) TO app_rw;
REVOKE ALL ON FUNCTION app.odometer_bounds(uuid, uuid, date, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.odometer_bounds(uuid, uuid, date, jsonb) TO app_rw;
REVOKE ALL ON FUNCTION app.capture_odometer(uuid, date, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.capture_odometer(uuid, date, boolean) TO app_rw;
