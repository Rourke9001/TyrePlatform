-- ============================================================================
--  Odometer history import, manual odometer entry and the history horizon
--  lock (TYRE-322)
--  Implements: FR-IMP-004 to FR-IMP-008, FR-IMP-014, FR-IMP-015, FR-TEN-021,
--  DR-009, DR-018, DR-020 (TYRE-322); U293, U294. Design:
--  docs/superpowers/specs/2026-12-11-odometer-import-and-entry-design.md
--  New SQLSTATEs:
--    TY037 a manual odometer reading refused
--    TY038 a sheet import refused
--    TY039 a fleet's history horizon changed after an import
-- ============================================================================
-- Every routine here is written as db/CLAUDE.md, Adding a function, says.
-- Suite section 94, privileged cases P47 to P49 and provision step 17 pin it.

-- A unit has an odometer unless it is a trailer or of no known kind
-- (BR-FIT-004, FR-INS-064). The negation of the exemption in
-- app.require_odometer_where_unit_has_one (000025): the two move together.
-- Hubodometers are not modelled (OI-31).
CREATE FUNCTION app.unit_has_odometer(p_kind app.unit_kind)
RETURNS boolean
LANGUAGE sql IMMUTABLE
SET search_path = app, pg_temp AS $$
  SELECT p_kind IS NOT NULL AND p_kind <> 'TRAILER';
$$;

-- One row per record of an RFC 4180 text, with the line it starts on, and a
-- fault returned on its record, never raised, so a file reports every
-- problem at once (FR-IMP-004). The text is read once, a character at a
-- time: substr on UTF-8 text is linear in its offset.
CREATE FUNCTION app.import_csv_records(p_text text)
RETURNS TABLE (line_no int, fields text[], fault text)
LANGUAGE plpgsql IMMUTABLE
SET search_path = app, pg_temp AS $$
DECLARE
  doc   text := replace(ltrim(COALESCE(p_text, ''), chr(65279)), E'\r\n', E'\n');
  ch    text;
  -- S a field's start, U unquoted, Q quoted, E a quote inside Q, F a fault
  -- read on to the line end.
  st    text := 'S';
  buf   text[] := '{}';
  flds  text[] := '{}';
  ln    int := 1;
  start int := 1;
  flt   text;
BEGIN
  FOR ch IN SELECT s.c FROM string_to_table(doc, NULL) WITH ORDINALITY AS s(c, n) ORDER BY s.n LOOP
    IF ch = E'\n' AND st <> 'Q' THEN
      flds := flds || array_to_string(buf, '');
      IF flt IS NOT NULL OR EXISTS (SELECT 1 FROM unnest(flds) f WHERE f <> '') THEN
        line_no := start; fields := flds; fault := flt;
        RETURN NEXT;
      END IF;
      ln := ln + 1; start := ln; st := 'S'; buf := '{}'; flds := '{}'; flt := NULL;
    ELSIF st = 'F' THEN
      NULL;
    ELSIF st = 'Q' THEN
      IF ch = '"' THEN
        st := 'E';
      ELSE
        IF ch = E'\n' THEN ln := ln + 1; END IF;
        buf := buf || ch;
      END IF;
    ELSIF ch = ',' AND st <> 'Q' THEN
      flds := flds || array_to_string(buf, '');
      buf := '{}'; st := 'S';
    ELSIF st = 'S' AND ch = '"' THEN
      st := 'Q';
    ELSIF st = 'E' AND ch = '"' THEN
      buf := buf || ch; st := 'Q';
    ELSIF st = 'E' THEN
      flt := 'a closing quote is followed by more of the value; put the whole value inside the quotes';
      st := 'F';
    ELSIF ch = '"' THEN
      flt := 'a value that does not start with a quote holds one; quote the whole value and double each quote inside it';
      st := 'F';
    ELSE
      buf := buf || ch; st := 'U';
    END IF;
  END LOOP;
  IF st = 'Q' THEN
    flt := 'a quote opened on this line is never closed, so the rest of the file reads as one value';
  END IF;
  flds := flds || array_to_string(buf, '');
  IF flt IS NOT NULL OR EXISTS (SELECT 1 FROM unnest(flds) f WHERE f <> '') THEN
    line_no := start; fields := flds; fault := flt;
    RETURN NEXT;
  END IF;
END $$;

-- The checks every row of a tenant's keyed inspection sheets shares, by the
-- header's column names, other columns ignored (spec D1, D2 items 1 to 3).
-- TYRE-453 calls it with its own columns. It never creates a unit: a fleet
-- number is looked up in the bound tenant alone, so another fleet's number
-- reads as unknown (D2 item 2, rule 1).
CREATE FUNCTION app.import_sheet_rows(p_text text, p_columns text[])
RETURNS TABLE (line_no int, vehicle_id uuid, fleet_number text, has_odometer boolean, sheet_date date,
               vals text[], column_name text, problem text)
LANGUAGE plpgsql STABLE
SET search_path = app, pg_temp AS $$
DECLARE
  tid      uuid := app.current_tenant_id();
  horizon  date;
  needed   text[] := ARRAY['fleet_number', 'inspection_date'] || COALESCE(p_columns, '{}');
  r        record;
  width    int;
  col      text;
  n        int;
  k        int;
  col_at   int;
  pos      int[] := '{}';
  fn       text;
  ds       text;
  no_horizon constant text := 'this fleet has no history horizon, so it has not been activated; '
                              'step 5 of docs/runbooks/provision-a-tenant.md sets it';
BEGIN
  IF tid IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY038',
      MESSAGE = 'an import needs app.tenant_id bound to the fleet it loads into';
  END IF;
  SELECT t.history_horizon INTO horizon FROM app.tenant t WHERE t.id = tid;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY038', MESSAGE = format('app.tenant_id %s names no fleet', tid);
  END IF;

  FOR r IN SELECT c.line_no, c.fields, c.fault FROM app.import_csv_records(p_text) c ORDER BY c.line_no LOOP
    line_no := r.line_no; vehicle_id := NULL; fleet_number := NULL; has_odometer := NULL;
    sheet_date := NULL; vals := NULL; column_name := NULL; problem := NULL;

    -- The first record is the header, and a problem with it, or with the
    -- fleet, is the whole file's: no row is checked against it.
    IF width IS NULL THEN
      width := cardinality(r.fields);
      n := 0;
      IF r.fault IS NOT NULL THEN
        problem := r.fault;
        RETURN NEXT;
        n := n + 1;
      END IF;
      FOREACH col IN ARRAY needed LOOP
        SELECT count(*), min(h.i) INTO k, col_at FROM unnest(r.fields) WITH ORDINALITY h(f, i) WHERE h.f = col;
        pos := pos || col_at;
        column_name := col;
        IF k = 0 THEN
          problem := format('the header has no %s column', col);
          RETURN NEXT;
          n := n + 1;
        ELSIF k > 1 THEN
          problem := format('the header names %s %s times; name it once', col, k);
          RETURN NEXT;
          n := n + 1;
        END IF;
      END LOOP;
      IF horizon IS NULL THEN
        line_no := NULL; column_name := NULL;
        problem := no_horizon;
        RETURN NEXT;
        n := n + 1;
      END IF;
      IF n > 0 THEN
        RETURN;
      END IF;
      CONTINUE;
    END IF;

    IF r.fault IS NOT NULL THEN
      problem := r.fault;
      RETURN NEXT;
      CONTINUE;
    END IF;
    IF cardinality(r.fields) <> width THEN
      problem := format('this row has %s values and the header names %s columns', cardinality(r.fields), width);
      RETURN NEXT;
      CONTINUE;
    END IF;

    fn := r.fields[pos[1]];
    ds := r.fields[pos[2]];
    fleet_number := fn;
    vals := ARRAY(SELECT r.fields[u.p] FROM unnest(pos[3:]) WITH ORDINALITY u(p, i) ORDER BY u.i);
    SELECT v.id, app.unit_has_odometer(v.unit_kind) INTO vehicle_id, has_odometer
      FROM app.vehicle v WHERE v.tenant_id = tid AND v.fleet_number = fn;
    -- The shape passes 2026-02-30; the cast is what knows the calendar.
    IF ds ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
      BEGIN
        sheet_date := ds::date;
      EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN
        sheet_date := NULL;
      END;
    END IF;

    n := 0;
    IF vehicle_id IS NULL THEN
      column_name := 'fleet_number';
      problem := format('no unit in this fleet has the fleet number %L', fn);
      RETURN NEXT;
      n := n + 1;
    END IF;
    IF sheet_date IS NULL THEN
      column_name := 'inspection_date';
      problem := format('inspection_date %L is not a date written YYYY-MM-DD', ds);
      RETURN NEXT;
      n := n + 1;
    -- The horizon is the activation day, and that day's inspections are live
    -- (spec, Lead's calls: "behind the horizon" means before it).
    ELSIF sheet_date >= horizon THEN
      column_name := 'inspection_date';
      problem := format('inspection_date %s is on or after this fleet''s history horizon, %s; '
                        'readings from that day come from inspections and manual entry', sheet_date, horizon);
      RETURN NEXT;
      n := n + 1;
    END IF;
    IF n = 0 THEN
      column_name := NULL; problem := NULL;
      RETURN NEXT;
    END IF;
  END LOOP;

  IF width IS NULL THEN
    line_no := NULL; column_name := NULL;
    problem := 'the file is empty; its first line is a header naming ' || array_to_string(needed, ', ');
    RETURN NEXT;
    IF horizon IS NULL THEN
      problem := no_horizon;
      RETURN NEXT;
    END IF;
  END IF;
END $$;

-- A reading in the words a refusal names it with: "412,833 km on 21 Oct
-- 2026, from an inspection". The web's odometerSourceLabel holds the same
-- words for the reading sources; FILE is a reading of the file being checked,
-- which never reaches the wire.
CREATE FUNCTION app.odometer_reading_words(p_km bigint, p_day date, p_source text, p_line int DEFAULT NULL)
RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = app, pg_temp AS $$
  SELECT to_char(p_km, 'FM9,999,999,999,999,999,990') || ' km on ' || to_char(p_day, 'DD Mon YYYY') || ', '
         || CASE p_source
              WHEN 'INSPECTION'    THEN 'from an inspection'
              WHEN 'IMPORT'        THEN 'imported'
              WHEN 'MANUAL'        THEN 'entered by hand'
              WHEN 'FUEL_RECORD'   THEN 'from a fuel record'
              WHEN 'LOGBOOK'       THEN 'from a logbook'
              WHEN 'SERVICE_SHEET' THEN 'from a service sheet'
              WHEN 'TPMS'          THEN 'from a pressure sensor'
              WHEN 'TELEMATICS'    THEN 'from telematics'
              WHEN 'FILE'          THEN 'from this file, line ' || p_line
              ELSE lower(p_source)
            END;
$$;

-- Where a reading on p_day of p_km fits a unit's odometer history, with
-- p_file's readings merged in (DR-020, BR-INS-002; spec D2 item 6, D5). The
-- trigger takes either of a tied day's readings (000021), so this takes the
-- stricter: below against the earlier day's highest, the climb from its
-- lowest, above against the later day's lowest, and the climb up to the
-- later day's highest at that day's ceiling, the one the trigger read for
-- it. Every reading it passes, the trigger then accepts. Manual entry calls
-- it too, so the import and the form give the same answer. prev_* is the
-- reading capture pre-fills from (capture.go, the latest day's highest).
CREATE FUNCTION app.odometer_fit(p_tenant uuid, p_vehicle uuid, p_day date, p_km bigint,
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
CREATE FUNCTION app.odometer_import_rows(p_text text)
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

-- The rows that carry a problem, for the dry run to list (FR-IMP-004).
CREATE FUNCTION app.odometer_import_problems(p_text text)
RETURNS TABLE (line_no int, column_name text, problem text)
LANGUAGE sql STABLE
SET search_path = app, pg_temp AS $$
  SELECT r.line_no, r.column_name, r.problem
    FROM app.odometer_import_rows(p_text) r
   WHERE r.problem IS NOT NULL
   ORDER BY r.line_no NULLS FIRST, r.column_name NULLS FIRST, r.problem;
$$;

-- What a commit would load, per unit the file names, and nothing while the
-- file has a problem (FR-IMP-005).
CREATE FUNCTION app.odometer_import_preview(p_text text)
RETURNS TABLE (fleet_number text, to_load int, on_record int, rows_without_reading int, first_day date,
               last_day date, first_km bigint, last_km bigint)
LANGUAGE sql STABLE
SET search_path = app, pg_temp AS $$
  WITH x AS (SELECT * FROM app.odometer_import_rows(p_text))
  SELECT x.fleet_number,
         (count(DISTINCT x.reading_date) FILTER (WHERE x.outcome = 'LOAD'))::int,
         (count(DISTINCT x.reading_date) FILTER (WHERE x.outcome = 'ON_RECORD'))::int,
         (count(*) FILTER (WHERE x.outcome IN ('NO_ODOMETER', 'BLANK')))::int,
         min(x.reading_date) FILTER (WHERE x.outcome IN ('LOAD', 'ON_RECORD')),
         max(x.reading_date) FILTER (WHERE x.outcome IN ('LOAD', 'ON_RECORD')),
         (array_agg(x.odometer_km ORDER BY x.reading_date) FILTER (WHERE x.outcome IN ('LOAD', 'ON_RECORD')))[1],
         (array_agg(x.odometer_km ORDER BY x.reading_date DESC) FILTER (WHERE x.outcome IN ('LOAD', 'ON_RECORD')))[1]
    FROM x
   WHERE NOT EXISTS (SELECT 1 FROM x p WHERE p.problem IS NOT NULL)
   GROUP BY x.vehicle_id, x.fleet_number
   ORDER BY x.fleet_number;
$$;

-- One file, one transaction: it loads only when no row has a problem
-- (FR-IMP-004, FR-IMP-006). Each row is IMPORT and imported, with no actor,
-- since the load binds none (TYRE-322 erratum on FR-IMP-014).
CREATE FUNCTION app.odometer_import_commit(p_text text)
RETURNS int
LANGUAGE plpgsql
SET search_path = app, pg_temp AS $$
DECLARE
  tid   constant uuid := app.current_tenant_id();
  nprob int;
  loads jsonb;
  r     record;
  n     int := 0;
BEGIN
  SELECT count(*) FILTER (WHERE x.problem IS NOT NULL),
         jsonb_agg(DISTINCT jsonb_build_object('vehicle_id', x.vehicle_id, 'reading_date', x.reading_date,
                                               'odometer_km', x.odometer_km)) FILTER (WHERE x.outcome = 'LOAD')
    INTO nprob, loads
    FROM app.odometer_import_rows(p_text) x;
  IF nprob > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'TY038',
      MESSAGE = format('the file has %s problems and nothing was written; the dry run lists them', nprob);
  END IF;
  -- One row at a time in date order: out of order, a later reading meets
  -- the trigger with an older neighbour over a longer gap, at its own date's
  -- ceiling, and is refused where odometer_fit passed it (000021).
  FOR r IN SELECT * FROM jsonb_to_recordset(COALESCE(loads, '[]')) AS j(vehicle_id uuid, reading_date date, odometer_km bigint)
            ORDER BY j.vehicle_id, j.reading_date LOOP
    INSERT INTO app.vehicle_odometer_reading (tenant_id, vehicle_id, reading_date, odometer_km, source, imported)
    VALUES (tid, r.vehicle_id, r.reading_date, r.odometer_km, 'IMPORT', true);
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;

-- FR-TEN-021 as amended (TYRE-430 c13795): once a fleet holds imported
-- history, its horizon is fixed, since moving it would reclassify that
-- history as live or live readings as history. Every imported row is behind
-- the horizon (spec D2 item 3), so "any imported row" is the predicate;
-- TYRE-453 widens it to its own imported rows. A trigger binds every role,
-- the migration job's owner included.
CREATE FUNCTION app.history_horizon_is_locked()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = app, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.vehicle_odometer_reading o WHERE o.tenant_id = NEW.id AND o.imported) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY039',
      MESSAGE = format('this fleet has imported history behind its horizon of %s, so the horizon is fixed; '
                       'moving it would reclassify that history', OLD.history_horizon);
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER history_horizon_locked
  BEFORE UPDATE OF history_horizon ON app.tenant
  FOR EACH ROW WHEN (OLD.history_horizon IS DISTINCT FROM NEW.history_horizon)
  EXECUTE FUNCTION app.history_horizon_is_locked();

-- A fleet manager's odometer reading, checked before it is written, with the
-- reading before its day for the form's confirm step (FR-IMP-015; spec D5).
-- A day already holding a reading from any source is refused: the UNIQUE key
-- allows one per source per day, and a second km on the day would leave a
-- tie the trigger resolves arbitrarily for every later reading. The check
-- reads only committed rows and takes no lock; the writers' queue is
-- 000080's (docs/database-rules.md, vehicle_odometer_reading).
CREATE FUNCTION app.check_odometer_reading(p_vehicle uuid, p_day date, p_km bigint)
RETURNS TABLE (previous_day date, previous_km bigint, previous_source text, km_per_day bigint)
LANGUAGE plpgsql STABLE
SET search_path = app, pg_temp AS $$
DECLARE
  tid     constant uuid := app.current_tenant_id();
  kind    app.unit_kind;
  horizon date;
  today   date;
  same    record;
  f       record;
BEGIN
  IF p_day IS NULL OR p_km IS NULL OR p_km < 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'TY037', MESSAGE = 'A reading needs a day and an odometer of zero or more.';
  END IF;
  SELECT v.unit_kind INTO kind FROM app.vehicle v WHERE v.tenant_id = tid AND v.id = p_vehicle;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY037', MESSAGE = 'No such unit in this fleet.';
  END IF;
  IF NOT app.unit_has_odometer(kind) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY037', MESSAGE = 'This unit has no odometer to record.';
  END IF;
  SELECT t.history_horizon, app.tenant_today(t.timezone) INTO horizon, today FROM app.tenant t WHERE t.id = tid;
  IF p_day < horizon THEN
    RAISE EXCEPTION USING ERRCODE = 'TY037',
      MESSAGE = format('Readings before %s, the day this fleet went live, come from the history import.',
                       to_char(horizon, 'DD Mon YYYY'));
  END IF;
  IF p_day > today THEN
    RAISE EXCEPTION USING ERRCODE = 'TY037',
      MESSAGE = format('A reading cannot be dated after today, %s.', to_char(today, 'DD Mon YYYY'));
  END IF;
  SELECT o.odometer_km, o.reading_date, o.source::text AS src INTO same
    FROM app.vehicle_odometer_reading o
   WHERE o.tenant_id = tid AND o.vehicle_id = p_vehicle AND o.reading_date = p_day
   ORDER BY o.odometer_km DESC, o.source::text LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY037',
      MESSAGE = format('This unit already has %s.', app.odometer_reading_words(same.odometer_km, same.reading_date, same.src));
  END IF;

  SELECT * INTO f FROM app.odometer_fit(tid, p_vehicle, p_day, p_km);
  IF f.clash = 'BELOW' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY037',
      MESSAGE = format('That is below the reading before it: %s.',
                       app.odometer_reading_words(f.other_km, f.other_day, f.other_source));
  ELSIF f.clash = 'ABOVE' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY037',
      MESSAGE = format('That is above the reading after it: %s.',
                       app.odometer_reading_words(f.other_km, f.other_day, f.other_source));
  ELSIF f.clash = 'CLIMB' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY037',
      MESSAGE = format('That is %s km in %s since %s; this fleet allows %s km a day.',
                       to_char(p_km - f.other_km, 'FM9,999,999,999,999,999,990'),
                       CASE WHEN p_day - f.other_day = 1 THEN '1 day' ELSE (p_day - f.other_day) || ' days' END,
                       app.odometer_reading_words(f.other_km, f.other_day, f.other_source),
                       to_char(f.ceiling_km, 'FM9,999,999,999,999,999,990'));
  ELSIF f.clash = 'NEXT_CLIMB' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY037',
      MESSAGE = format('That leaves %s km in %s to the reading after it, %s; this fleet allows %s km a day.',
                       to_char(f.other_km - p_km, 'FM9,999,999,999,999,999,990'),
                       CASE WHEN f.other_day - p_day = 1 THEN '1 day' ELSE (f.other_day - p_day) || ' days' END,
                       app.odometer_reading_words(f.other_km, f.other_day, f.other_source),
                       to_char(f.ceiling_km, 'FM9,999,999,999,999,999,990'));
  END IF;

  previous_day := f.prev_day;
  previous_km := f.prev_km;
  previous_source := f.prev_source;
  km_per_day := round((p_km - f.prev_km)::numeric / GREATEST(1, p_day - f.prev_day))::bigint;
  RETURN NEXT;
END $$;

-- Writes the reading the check passes, as MANUAL by the bound actor (§5.1).
-- A writer that commits between the check and the insert can make the
-- trigger refuse it; that is answered as a refusal the manager can retry,
-- never as a server fault.
CREATE FUNCTION app.record_odometer_reading(p_vehicle uuid, p_day date, p_km bigint)
RETURNS void
LANGUAGE plpgsql
SET search_path = app, pg_temp AS $$
BEGIN
  PERFORM app.check_odometer_reading(p_vehicle, p_day, p_km);
  BEGIN
    INSERT INTO app.vehicle_odometer_reading (tenant_id, vehicle_id, reading_date, odometer_km, source)
    VALUES (app.current_tenant_id(), p_vehicle, p_day, p_km, 'MANUAL');
  EXCEPTION WHEN SQLSTATE 'TY001' OR SQLSTATE 'TY002' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY037',
      MESSAGE = 'Another reading reached this unit at the same moment; refresh and try again.';
  END;
END $$;

REVOKE ALL ON FUNCTION app.unit_has_odometer(app.unit_kind) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.unit_has_odometer(app.unit_kind) TO app_rw;
REVOKE ALL ON FUNCTION app.import_csv_records(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.import_csv_records(text) TO app_rw;
REVOKE ALL ON FUNCTION app.import_sheet_rows(text, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.import_sheet_rows(text, text[]) TO app_rw;
REVOKE ALL ON FUNCTION app.odometer_reading_words(bigint, date, text, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.odometer_reading_words(bigint, date, text, int) TO app_rw;
REVOKE ALL ON FUNCTION app.odometer_fit(uuid, uuid, date, bigint, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.odometer_fit(uuid, uuid, date, bigint, jsonb) TO app_rw;
REVOKE ALL ON FUNCTION app.odometer_import_rows(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.odometer_import_rows(text) TO app_rw;
REVOKE ALL ON FUNCTION app.odometer_import_problems(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.odometer_import_problems(text) TO app_rw;
REVOKE ALL ON FUNCTION app.odometer_import_preview(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.odometer_import_preview(text) TO app_rw;
REVOKE ALL ON FUNCTION app.odometer_import_commit(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.odometer_import_commit(text) TO app_rw;
REVOKE ALL ON FUNCTION app.check_odometer_reading(uuid, date, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.check_odometer_reading(uuid, date, bigint) TO app_rw;
REVOKE ALL ON FUNCTION app.record_odometer_reading(uuid, date, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_odometer_reading(uuid, date, bigint) TO app_rw;
