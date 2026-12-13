-- 000081 down. Restores the state the up migration found (docs/lessons.md,
-- 2026-10-01).

DROP VIEW app.v_cohort_wear_rate;

-- DR-020's trigger as 000021 wrote it.
CREATE OR REPLACE FUNCTION app.check_odometer_plausible() RETURNS trigger
LANGUAGE plpgsql SET search_path = app, pg_temp AS $$
DECLARE
  prev       record;
  nxt        record;
  ceiling_km int;
BEGIN
  ceiling_km := (app.config_for(NEW.tenant_id, 'odometer_max_daily_km',
                                (NEW.reading_date + 1)::timestamp AT TIME ZONE 'UTC') #>> '{}')::int;

  SELECT reading_date, odometer_km INTO prev
    FROM app.vehicle_odometer_reading
   WHERE vehicle_id = NEW.vehicle_id AND reading_date < NEW.reading_date
   ORDER BY reading_date DESC LIMIT 1;

  IF FOUND THEN
    IF NEW.odometer_km < prev.odometer_km THEN
      RAISE EXCEPTION 'odometer went backwards for vehicle % (% km on %, % km on %)',
        NEW.vehicle_id, prev.odometer_km, prev.reading_date, NEW.odometer_km, NEW.reading_date
        USING ERRCODE = 'TY001';
    END IF;
    IF ceiling_km IS NOT NULL
       AND (NEW.odometer_km - prev.odometer_km)
           > ceiling_km * GREATEST(1, (NEW.reading_date - prev.reading_date)) THEN
      RAISE EXCEPTION 'implausible distance for vehicle %: % km in % day(s)',
        NEW.vehicle_id, NEW.odometer_km - prev.odometer_km, NEW.reading_date - prev.reading_date
        USING ERRCODE = 'TY002';
    END IF;
  END IF;

  SELECT reading_date, odometer_km INTO nxt
    FROM app.vehicle_odometer_reading
   WHERE vehicle_id = NEW.vehicle_id AND reading_date > NEW.reading_date
   ORDER BY reading_date ASC LIMIT 1;

  IF FOUND AND nxt.odometer_km < NEW.odometer_km THEN
    RAISE EXCEPTION 'odometer reading % km on % exceeds later reading % km on %',
      NEW.odometer_km, NEW.reading_date, nxt.odometer_km, nxt.reading_date
      USING ERRCODE = 'TY001';
  END IF;

  RETURN NEW;
END $$;

-- Where a reading on p_day of p_km fits a unit's odometer history, with
-- p_file's readings merged in (DR-020, BR-INS-002; spec D2 item 6, D5). The
-- trigger takes either of a tied day's readings (000021), so this takes the
-- stricter: below against the earlier day's highest, the climb from its
-- lowest, above against the later day's lowest, and the climb up to the
-- later day's highest at that day's ceiling, the one the trigger read for
-- it. Every reading it passes, the trigger then accepts. Manual entry calls
-- it too, so the import and the form give the same answer. prev_* is the
-- reading capture pre-fills from (capture.go, the latest day's highest).
CREATE OR REPLACE FUNCTION app.odometer_fit(p_tenant uuid, p_vehicle uuid, p_day date, p_km bigint,
                                 p_file jsonb DEFAULT '[]')
RETURNS TABLE (clash text, other_day date, other_km bigint, other_source text, other_line int,
               ceiling_km int, prev_day date, prev_km bigint, prev_source text)
LANGUAGE plpgsql STABLE
SET search_path = app, pg_temp AS $$
BEGIN
  RETURN QUERY
  WITH pool AS (
    SELECT o.reading_date AS d, o.odometer_km AS km, o.source::text AS src, NULL::int AS line
      FROM app.vehicle_odometer_reading o
     WHERE o.tenant_id = p_tenant AND o.vehicle_id = p_vehicle AND o.reading_date <> p_day
    UNION ALL
    SELECT (e ->> 'day')::date, (e ->> 'km')::bigint, 'FILE', (e ->> 'line')::int
      FROM jsonb_array_elements(COALESCE(p_file, '[]')) e
     WHERE (e ->> 'day')::date <> p_day
  ),
  b AS (SELECT max(pool.d) AS d FROM pool WHERE pool.d < p_day),
  a AS (SELECT min(pool.d) AS d FROM pool WHERE pool.d > p_day),
  hb AS (SELECT pool.* FROM pool JOIN b ON pool.d = b.d ORDER BY pool.km DESC, pool.src, pool.line LIMIT 1),
  lb AS (SELECT pool.* FROM pool JOIN b ON pool.d = b.d ORDER BY pool.km, pool.src, pool.line LIMIT 1),
  la AS (SELECT pool.* FROM pool JOIN a ON pool.d = a.d ORDER BY pool.km, pool.src, pool.line LIMIT 1),
  ha AS (SELECT pool.* FROM pool JOIN a ON pool.d = a.d ORDER BY pool.km DESC, pool.src, pool.line LIMIT 1),
  -- Read as the trigger reads it (000021), so the two hold one ceiling.
  k AS (SELECT (app.config_for(p_tenant, 'odometer_max_daily_km',
                               (p_day + 1)::timestamp AT TIME ZONE 'UTC') #>> '{}')::int AS c),
  ka AS (SELECT (app.config_for(p_tenant, 'odometer_max_daily_km',
                                (a.d + 1)::timestamp AT TIME ZONE 'UTC') #>> '{}')::int AS c FROM a)
  SELECT x.cl,
         CASE x.cl WHEN 'BELOW' THEN hb.d WHEN 'ABOVE' THEN la.d WHEN 'CLIMB' THEN lb.d WHEN 'NEXT_CLIMB' THEN ha.d END,
         CASE x.cl WHEN 'BELOW' THEN hb.km WHEN 'ABOVE' THEN la.km WHEN 'CLIMB' THEN lb.km WHEN 'NEXT_CLIMB' THEN ha.km END,
         CASE x.cl WHEN 'BELOW' THEN hb.src WHEN 'ABOVE' THEN la.src WHEN 'CLIMB' THEN lb.src WHEN 'NEXT_CLIMB' THEN ha.src END,
         CASE x.cl WHEN 'BELOW' THEN hb.line WHEN 'ABOVE' THEN la.line WHEN 'CLIMB' THEN lb.line WHEN 'NEXT_CLIMB' THEN ha.line END,
         CASE x.cl WHEN 'NEXT_CLIMB' THEN ka.c ELSE k.c END, hb.d, hb.km, hb.src
    FROM k
    LEFT JOIN ka ON true
    LEFT JOIN hb ON true
    LEFT JOIN lb ON true
    LEFT JOIN la ON true
    LEFT JOIN ha ON true
   CROSS JOIN LATERAL (
     SELECT CASE WHEN p_km < hb.km THEN 'BELOW'
                 WHEN p_km > la.km THEN 'ABOVE'
                 WHEN k.c IS NOT NULL AND p_km - lb.km > k.c::bigint * GREATEST(1, p_day - lb.d) THEN 'CLIMB'
                 WHEN ka.c IS NOT NULL AND ha.km - p_km > ka.c::bigint * GREATEST(1, ha.d - p_day) THEN 'NEXT_CLIMB'
            END AS cl) x;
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
      LEFT JOIN LATERAL app.odometer_fit(
             tid, d.veh, d.day, d.km,
             (SELECT COALESCE(jsonb_agg(jsonb_build_object('day', o.day, 'km', o.km, 'line', o.first_line)), '[]')
                FROM d o WHERE o.veh = d.veh AND o.st = 'FIT' AND o.day <> d.day)) f ON d.st = 'FIT'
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

DROP FUNCTION app.capture_odometer(uuid, date, boolean);
DROP FUNCTION app.odometer_bounds(uuid, uuid, date, jsonb);
DROP FUNCTION app.config_whole_number(jsonb);

-- Only a row the up's backfill wrote, named by its derived id, key and
-- -infinity, with no later row of the key over it, goes: seeding and
-- provisioning write the same 90 under a random id, app_rw can write another
-- key under the derived id, and a baseline under a tenant's later row could
-- never return, since the up skips a tenant that holds the key and a
-- -infinity row is admitted only as a key's first.
DELETE FROM app.configuration c
 WHERE c.id = md5('000081 odometer_rate_window_days ' || c.tenant_id)::uuid
   AND c.key = 'odometer_rate_window_days' AND c.effective_from = '-infinity'
   AND NOT EXISTS (SELECT 1 FROM app.configuration o
                    WHERE o.tenant_id = c.tenant_id AND o.key = c.key
                      AND o.effective_from > c.effective_from);
