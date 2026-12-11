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

-- One row per record of an RFC 4180 text, with the line it starts on, so a
-- problem names the line a person sees in the file (FR-IMP-004). A fault is
-- returned on its record, never raised, so one file reports every problem.
-- A leading byte-order mark is dropped, as Excel's "CSV UTF-8" writes one.
-- The text is read once, a character at a time: substr on UTF-8 text is
-- linear in its offset.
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

REVOKE ALL ON FUNCTION app.unit_has_odometer(app.unit_kind) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.unit_has_odometer(app.unit_kind) TO app_rw;
REVOKE ALL ON FUNCTION app.import_csv_records(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.import_csv_records(text) TO app_rw;
REVOKE ALL ON FUNCTION app.import_sheet_rows(text, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.import_sheet_rows(text, text[]) TO app_rw;
