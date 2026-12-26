CREATE OR REPLACE FUNCTION app.import_sheet_rows(p_text text, p_columns text[])
 RETURNS TABLE(line_no integer, vehicle_id uuid, fleet_number text, has_odometer boolean, sheet_date date, vals text[], column_name text, problem text)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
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
    -- The pattern accepts 2026-02-30, and the cast refuses it.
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
END $function$;

REVOKE ALL ON FUNCTION app.import_sheet_rows FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.import_sheet_rows TO app_rw;
