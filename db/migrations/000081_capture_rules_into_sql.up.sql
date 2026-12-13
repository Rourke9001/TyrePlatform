-- ============================================================================
--  Capture's odometer bounds and FR-INS-035's cohort move into SQL (TYRE-509)
--  Implements: FR-INS-020, FR-INS-032, FR-INS-033, FR-INS-035, BR-INS-002,
--  DR-020, FR-CFG-051; U310, U311 (TYRE-509), TYRE-244 c14138 to c14151.
--  Design: docs/superpowers/specs/2026-12-12-capture-rules-into-sql-design.md
-- ============================================================================
-- Every routine here is written as db/CLAUDE.md, Adding a function, says.
-- Suite sections 96a to 96z and privileged cases P50 to P55 pin it.

-- Each tenant that holds configuration gets a first odometer_rate_window_days
-- row at -infinity, the window seed_policy.py ships (FR-INS-020, rule 5). A
-- tenant that holds the key is skipped, since 000069 admits a -infinity row
-- only as a key's first. Each row's id is derived from its tenant, so the
-- down finds the rows this wrote and not the same 90 that seeding or
-- provisioning writes (db/CLAUDE.md, Schema changes are migrations). A
-- tenant whose id is already taken, by a row app_rw's table-wide INSERT
-- wrote, is skipped rather than failing the up for every tenant.
INSERT INTO app.configuration (id, tenant_id, key, value, effective_from)
SELECT md5('000081 odometer_rate_window_days ' || t.tenant_id)::uuid,
       t.tenant_id, 'odometer_rate_window_days', '90'::jsonb, '-infinity'::timestamptz
  FROM (SELECT DISTINCT c.tenant_id FROM app.configuration c) t
 WHERE NOT EXISTS (SELECT 1 FROM app.configuration h
                    WHERE h.tenant_id = t.tenant_id AND h.key = 'odometer_rate_window_days')
    ON CONFLICT (id) DO NOTHING;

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
--     (FR-INS-033). Null with no base or no ceiling, so the check stands down,
--     and null past bigint, which no reading can exceed: summed in numeric,
--     since a raise there would fail every later write and submit for the
--     unit (FR-INS-020).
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
  -- morning's reading (FR-CFG-051).
  -- TODO TYRE-244 the end of the tenant's day, not UTC's.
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
$$;

-- What the capture read serves for a unit's odometer on p_day, from
-- app.odometer_bounds alone: the last reading (the floor), the climb base,
-- FR-INS-033's plausible maximum, and FR-INS-020's projection, the last
-- reading carried forward by the rate over its age, served only above the
-- last reading, so a reading is never offered as itself or under itself
-- whatever the rate, its rounding or the ceiling, and only within bigint,
-- as max_km is. It is capped at max_km, so the phone never warns about its
-- own pre-fill: the window's rate can outrun today's ceiling. On a day
-- before a later reading, as a resumed draft's, it is capped at the next
-- day's lowest too, and none is served that leaves a NEXT_CLIMB to the next
-- day's highest, since the trigger refuses both (DR-020, U311).
-- p_keep_later serves the latest reading of all as the last, for a read with
-- no startedAt, since UTC dating writes a reading after a western tenant's
-- day. TODO TYRE-244 drop it once the write is dated on the tenant's day.
CREATE FUNCTION app.capture_odometer(p_vehicle uuid, p_day date, p_keep_later boolean)
RETURNS TABLE (last_km bigint, last_day date, last_age_days int, base_km bigint, base_age_days int,
               max_km bigint, projected_km bigint, rate_km_per_day numeric)
LANGUAGE sql STABLE
SET search_path = app, pg_temp AS $$
  SELECT l.km, l.d, p_day - l.d, b.base_km, p_day - b.base_day, b.max_km,
         CASE WHEN p.km > l.km AND p.km <= 9223372036854775807
               AND NOT COALESCE(b.next_high_km - p.km > b.next_ceiling_km::numeric * GREATEST(1, b.next_day - p_day), false)
              THEN p.km::bigint END,
         b.rate_km_per_day
    FROM app.odometer_bounds(app.current_tenant_id(), p_vehicle, p_day) b
   CROSS JOIN LATERAL (
     SELECT CASE WHEN p_keep_later THEN b.latest_km ELSE b.floor_km END AS km,
            CASE WHEN p_keep_later THEN b.latest_day ELSE b.floor_day END AS d) l
   CROSS JOIN LATERAL (
     SELECT CASE WHEN p_day - l.d > 0 AND b.rate_km_per_day IS NOT NULL
                 THEN least(round(l.km + b.rate_km_per_day * (p_day - l.d)), b.max_km, b.next_low_km) END AS km) p;
$$;

REVOKE ALL ON FUNCTION app.config_whole_number(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.config_whole_number(jsonb) TO app_rw;
REVOKE ALL ON FUNCTION app.odometer_bounds(uuid, uuid, date, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.odometer_bounds(uuid, uuid, date, jsonb) TO app_rw;
REVOKE ALL ON FUNCTION app.capture_odometer(uuid, date, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.capture_odometer(uuid, date, boolean) TO app_rw;

-- Where a reading on p_day of p_km fits a unit's odometer history, with
-- p_file's rows merged in, classified against app.odometer_bounds. DR-020's
-- trigger, the import and manual entry all ask this, so each refuses exactly
-- what the others refuse (DR-020, BR-INS-002, U310): BELOW the floor, ABOVE
-- the next day's lowest, a CLIMB over the plausible maximum, and a
-- NEXT_CLIMB to the next day's highest faster than that day's ceiling, since
-- once written this reading is the climb base of every reading on that day
-- (U311 as amended). prev_* is the floor, which the manual form's confirm
-- step names.
CREATE OR REPLACE FUNCTION app.odometer_fit(p_tenant uuid, p_vehicle uuid, p_day date, p_km bigint,
                                            p_file jsonb DEFAULT '[]')
RETURNS TABLE (clash text, other_day date, other_km bigint, other_source text, other_line int,
               ceiling_km int, prev_day date, prev_km bigint, prev_source text)
LANGUAGE plpgsql STABLE
SET search_path = app, pg_temp AS $$
BEGIN
  RETURN QUERY
  SELECT x.cl,
         CASE x.cl WHEN 'BELOW' THEN b.floor_day WHEN 'CLIMB' THEN b.base_day
                   WHEN 'ABOVE' THEN b.next_day WHEN 'NEXT_CLIMB' THEN b.next_day END,
         CASE x.cl WHEN 'BELOW' THEN b.floor_km WHEN 'CLIMB' THEN b.base_km
                   WHEN 'ABOVE' THEN b.next_low_km WHEN 'NEXT_CLIMB' THEN b.next_high_km END,
         CASE x.cl WHEN 'BELOW' THEN b.floor_source WHEN 'CLIMB' THEN b.base_source
                   WHEN 'ABOVE' THEN b.next_low_source WHEN 'NEXT_CLIMB' THEN b.next_high_source END,
         CASE x.cl WHEN 'BELOW' THEN b.floor_line WHEN 'CLIMB' THEN b.base_line
                   WHEN 'ABOVE' THEN b.next_low_line WHEN 'NEXT_CLIMB' THEN b.next_high_line END,
         CASE x.cl WHEN 'NEXT_CLIMB' THEN b.next_ceiling_km ELSE b.ceiling_km END,
         b.floor_day, b.floor_km, b.floor_source
    FROM app.odometer_bounds(p_tenant, p_vehicle, p_day, p_file) b
   CROSS JOIN LATERAL (
     SELECT CASE WHEN p_km < b.floor_km THEN 'BELOW'
                 WHEN p_km > b.next_low_km THEN 'ABOVE'
                 WHEN p_km > b.max_km THEN 'CLIMB'
                 WHEN b.next_high_km - p_km::numeric > b.next_ceiling_km::numeric * GREATEST(1, b.next_day - p_day)
                 THEN 'NEXT_CLIMB'
            END AS cl) x;
END $$;

-- DR-020's trigger refuses what app.odometer_fit classifies as a clash, so
-- it refuses exactly what the import and manual entry refuse. The refusals
-- carry their own SQLSTATEs so app.submit_inspection can contain a timeline
-- refusal (FR-INS-020: it never blocks the inspection) without swallowing an
-- FK violation or a serialisation failure on the same INSERT.
--   TY001 monotonicity: this reading contradicts one already on the timeline
--   TY002 plausibility: a climb to or from it exceeds the tenant ceiling
CREATE OR REPLACE FUNCTION app.check_odometer_plausible() RETURNS trigger
LANGUAGE plpgsql SET search_path = app, pg_temp AS $$
DECLARE
  f record;
BEGIN
  SELECT * INTO f FROM app.odometer_fit(NEW.tenant_id, NEW.vehicle_id, NEW.reading_date, NEW.odometer_km);
  CASE f.clash
    WHEN 'BELOW' THEN
      RAISE EXCEPTION 'odometer went backwards for vehicle % (% km on %, % km on %)',
        NEW.vehicle_id, f.other_km, f.other_day, NEW.odometer_km, NEW.reading_date
        USING ERRCODE = 'TY001';
    WHEN 'ABOVE' THEN
      RAISE EXCEPTION 'odometer reading % km on % for vehicle % exceeds later reading % km on %',
        NEW.odometer_km, NEW.reading_date, NEW.vehicle_id, f.other_km, f.other_day
        USING ERRCODE = 'TY001';
    WHEN 'CLIMB' THEN
      RAISE EXCEPTION 'implausible distance for vehicle %: % km on % is % km in % day(s) from % km on %; the ceiling is % km a day',
        NEW.vehicle_id, NEW.odometer_km, NEW.reading_date, NEW.odometer_km - f.other_km,
        NEW.reading_date - f.other_day, f.other_km, f.other_day, f.ceiling_km
        USING ERRCODE = 'TY002';
    WHEN 'NEXT_CLIMB' THEN
      RAISE EXCEPTION 'implausible distance for vehicle %: % km on % leaves % km in % day(s) to % km on %; the ceiling is % km a day',
        NEW.vehicle_id, NEW.odometer_km, NEW.reading_date, f.other_km - NEW.odometer_km::numeric,
        f.other_day - NEW.reading_date, f.other_km, f.other_day, f.ceiling_km
        USING ERRCODE = 'TY002';
    ELSE
      NULL;
  END CASE;
  RETURN NEW;
END $$;

-- Every row of an odometer sheet file with what the load does with it, by
-- spec D2 items 4 to 6 (FR-IMP-014). A trailer's odometer_km is ignored, as
-- a keyer copies the horse's down the sheet (BR-FIT-004, FR-INS-064).
CREATE OR REPLACE FUNCTION app.odometer_import_rows(p_text text)
RETURNS TABLE (line_no int, vehicle_id uuid, fleet_number text, reading_date date, odometer_km bigint,
               outcome text, column_name text, problem text)
LANGUAGE plpgsql STABLE
SET search_path = app, pg_temp AS $$
DECLARE
  tid constant uuid := app.current_tenant_id();
BEGIN
  RETURN QUERY
  WITH s AS (
    SELECT * FROM app.import_sheet_rows(p_text, ARRAY['odometer_km'])
  ),
  -- DR-009: whole kilometres, digits only, and within a bigint.
  r AS (
    SELECT s.line_no AS ln, s.vehicle_id AS veh, s.fleet_number AS fleet, s.has_odometer AS has_odo,
           s.sheet_date AS day, s.vals[1] AS km_text,
           CASE WHEN s.problem IS NOT NULL THEN s.column_name
                WHEN s.has_odometer AND s.vals[1] <> '' AND s.vals[1] !~ '^[0-9]{1,18}$' THEN 'odometer_km' END AS col,
           CASE WHEN s.problem IS NOT NULL THEN s.problem
                WHEN s.has_odometer AND s.vals[1] <> '' AND s.vals[1] !~ '^[0-9]{1,18}$'
                THEN format('odometer_km %L is not a whole number of kilometres; write digits only', s.vals[1])
           END AS prob
      FROM s
  ),
  g AS (
    SELECT r.veh, r.day, min(r.fleet) AS fleet, min(r.ln) AS first_line, bool_or(r.prob IS NOT NULL) AS has_prob,
           array_agg(DISTINCT r.km_text::bigint ORDER BY r.km_text::bigint)
             FILTER (WHERE r.prob IS NULL AND r.km_text <> '') AS kms
      FROM r
     WHERE r.veh IS NOT NULL AND r.day IS NOT NULL AND r.has_odo
     GROUP BY r.veh, r.day
  ),
  -- The day's own history: the same km is on record; another km is a clash.
  d AS (
    SELECT g.*, (g.kms)[1] AS km,
           CASE WHEN g.has_prob THEN 'REFUSED'
                WHEN g.kms IS NULL THEN 'BLANK'
                WHEN cardinality(g.kms) > 1 THEN 'MULTI'
                WHEN EXISTS (SELECT 1 FROM app.vehicle_odometer_reading o
                              WHERE o.tenant_id = tid AND o.vehicle_id = g.veh AND o.reading_date = g.day
                                AND o.odometer_km = (g.kms)[1]) THEN 'ON_RECORD'
                WHEN EXISTS (SELECT 1 FROM app.vehicle_odometer_reading o
                              WHERE o.tenant_id = tid AND o.vehicle_id = g.veh AND o.reading_date = g.day) THEN 'DAY'
                ELSE 'FIT'
           END AS st
      FROM g
  ),
  v AS (
    SELECT d.veh, d.day, d.km, d.st,
           CASE d.st
             WHEN 'MULTI' THEN
               format('%s on %s has %s different odometers in this file (%s); one sheet gives one reading',
                      d.fleet, to_char(d.day, 'DD Mon YYYY'), cardinality(d.kms),
                      (SELECT string_agg(to_char(k, 'FM9,999,999,999,999,999,990'), ', ' ORDER BY k)
                         FROM unnest(d.kms) k))
             WHEN 'DAY' THEN
               (SELECT format('%s already has %s on record, and this file gives %s km', d.fleet,
                              app.odometer_reading_words(o.odometer_km, o.reading_date, o.source::text),
                              to_char(d.km, 'FM9,999,999,999,999,999,990'))
                  FROM app.vehicle_odometer_reading o
                 WHERE o.tenant_id = tid AND o.vehicle_id = d.veh AND o.reading_date = d.day
                 ORDER BY o.odometer_km DESC, o.source::text LIMIT 1)
             WHEN 'FIT' THEN
               CASE f.clash
                 WHEN 'BELOW' THEN
                   format('%s km on %s is below the reading before it, %s', to_char(d.km, 'FM9,999,999,999,999,999,990'),
                          to_char(d.day, 'DD Mon YYYY'),
                          app.odometer_reading_words(f.other_km, f.other_day, f.other_source, f.other_line))
                 WHEN 'ABOVE' THEN
                   format('%s km on %s is above the reading after it, %s', to_char(d.km, 'FM9,999,999,999,999,999,990'),
                          to_char(d.day, 'DD Mon YYYY'),
                          app.odometer_reading_words(f.other_km, f.other_day, f.other_source, f.other_line))
                 WHEN 'CLIMB' THEN
                   format('%s km on %s climbs %s km in %s from %s; this fleet''s ceiling is %s km a day',
                          to_char(d.km, 'FM9,999,999,999,999,999,990'), to_char(d.day, 'DD Mon YYYY'),
                          to_char(d.km - f.other_km, 'FM9,999,999,999,999,999,990'),
                          CASE WHEN d.day - f.other_day = 1 THEN '1 day' ELSE (d.day - f.other_day) || ' days' END,
                          app.odometer_reading_words(f.other_km, f.other_day, f.other_source, f.other_line),
                          to_char(f.ceiling_km, 'FM9,999,999,999,999,999,990'))
                 WHEN 'NEXT_CLIMB' THEN
                   format('%s km on %s leaves %s km in %s to the reading after it, %s; this fleet''s ceiling is %s km a day',
                          to_char(d.km, 'FM9,999,999,999,999,999,990'), to_char(d.day, 'DD Mon YYYY'),
                          to_char(f.other_km - d.km, 'FM9,999,999,999,999,999,990'),
                          CASE WHEN f.other_day - d.day = 1 THEN '1 day' ELSE (f.other_day - d.day) || ' days' END,
                          app.odometer_reading_words(f.other_km, f.other_day, f.other_source, f.other_line),
                          to_char(f.ceiling_km, 'FM9,999,999,999,999,999,990'))
               END
           END AS msg
      FROM d
      -- The commit inserts in date order, so the trigger judges each row
      -- against the history and the file's earlier rows alone, and this
      -- check sees the same (DR-020).
      LEFT JOIN LATERAL app.odometer_fit(
             tid, d.veh, d.day, d.km,
             (SELECT COALESCE(jsonb_agg(jsonb_build_object('day', o.day, 'km', o.km, 'line', o.first_line)), '[]')
                FROM d o WHERE o.veh = d.veh AND o.st = 'FIT' AND o.day < d.day)) f ON d.st = 'FIT'
  )
  SELECT r.ln, r.veh, r.fleet, r.day,
         CASE WHEN v.st IN ('ON_RECORD', 'FIT') THEN v.km END,
         CASE WHEN r.prob IS NOT NULL THEN 'REFUSED'
              WHEN r.veh IS NOT NULL AND NOT r.has_odo THEN 'NO_ODOMETER'
              WHEN v.st = 'BLANK' THEN 'BLANK'
              WHEN v.st = 'ON_RECORD' THEN 'ON_RECORD'
              WHEN v.st = 'FIT' AND v.msg IS NULL THEN 'LOAD'
              ELSE 'REFUSED'
         END,
         CASE WHEN r.prob IS NOT NULL THEN r.col
              WHEN v.msg IS NOT NULL AND (v.st <> 'MULTI' OR r.km_text <> '') THEN 'odometer_km' END,
         CASE WHEN r.prob IS NOT NULL THEN r.prob
              WHEN v.msg IS NOT NULL AND (v.st <> 'MULTI' OR r.km_text <> '') THEN v.msg END
    FROM r
    LEFT JOIN v ON v.veh = r.veh AND v.day = r.day AND r.has_odo;
END $$;

-- FR-INS-035's fleet average per position class and axle type (BR-ANL-006),
-- over app.wear_rate_mm_per_month so the regression rule keeps one
-- implementation. Spares are left out, since BR-RPT-007 judges them on age,
-- not wear, and LIFTING axles assert no rate (BR-ANL-009): a raised axle is
-- not on the road. tenant_id is grouped, so a reader that bypasses RLS gets
-- one row per fleet and class, never a blend (rule 1).
CREATE VIEW app.v_cohort_wear_rate WITH (security_invoker = true) AS
SELECT f.tenant_id, p.axle_class, p.axle_type, avg(w.rate_mm_per_month) AS rate_mm_per_month
  FROM app.fitment f
  JOIN app.position p ON p.id = f.position_id
 CROSS JOIN LATERAL app.wear_rate_mm_per_month(f.tyre_id) w
 WHERE f.removed_at IS NULL
   AND NOT p.is_spare
   AND p.axle_type <> 'LIFTING'
   AND w.rate_mm_per_month IS NOT NULL
 GROUP BY f.tenant_id, p.axle_class, p.axle_type;
