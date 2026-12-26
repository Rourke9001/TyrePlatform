CREATE FUNCTION pg_temp.t76_units() RETURNS void
LANGUAGE sql
SET search_path = app, pg_temp AS $fn$
  INSERT INTO app.app_user (id, tenant_id, email, display_name, role, active)
  SELECT md5(u.k)::uuid, '11111111-1111-1111-1111-111111111111', u.k || '@example.invalid', u.n,
         u.r::app.user_role, u.a
    FROM (VALUES
      ('t76d1', 'T76 Driver One', 'DRIVER', true), ('t76d2', 'T76 Driver Two', 'DRIVER', true),
      ('t76d3', 'T76 Driver Three', 'DRIVER', true), ('t76d4', 'T76 Driver Four', 'DRIVER', true),
      ('t76di', 'T76 Driver Inactive', 'DRIVER', false), ('t76c', 'T76 Controller', 'CONTROLLER', true)
    ) u(k, n, r, a);
  INSERT INTO app.vehicle (id, tenant_id, fleet_number, registration, configuration_id, unit_kind, status)
  SELECT md5(v.k)::uuid, '11111111-1111-1111-1111-111111111111', v.f, replace(v.f, '-', '') || ' GP',
         (SELECT x.configuration_id FROM app.vehicle x WHERE x.id = md5('veh1')::uuid),
         v.kind::app.unit_kind, v.st::app.vehicle_status
    FROM (VALUES
      ('t76h1', 'T76-H1', 'HORSE', 'ACTIVE'), ('t76h2', 'T76-H2', 'HORSE', 'ACTIVE'),
      ('t76h3', 'T76-H3', 'HORSE', 'ACTIVE'), ('t76h4', 'T76-H4', 'HORSE', 'ACTIVE'),
      ('t76h5', 'T76-H5', 'HORSE', 'ACTIVE'), ('t76h6', 'T76-H6', 'HORSE', 'ACTIVE'),
      ('t76h7', 'T76-H7', 'HORSE', 'ACTIVE'), ('t76h8', 'T76-H8', 'HORSE', 'ACTIVE'),
      ('t76hd', 'T76-HD', 'HORSE', 'DISPOSED'), ('t76hi', 'T76-HI', 'HORSE', 'INACTIVE'),
      ('t76hp', 'T76-HP', 'HORSE', 'PARKED'), ('t76r1', 'T76-R1', 'RIGID', 'ACTIVE'),
      ('t76t1', 'T76-T1', 'TRAILER', 'ACTIVE'), ('t76t2', 'T76-T2', 'TRAILER', 'ACTIVE'),
      ('t76t3', 'T76-T3', 'TRAILER', 'ACTIVE'), ('t76t4', 'T76-T4', 'TRAILER', 'ACTIVE'),
      ('t76t5', 'T76-T5', 'TRAILER', 'ACTIVE'), ('t76t6', 'T76-T6', 'TRAILER', 'ACTIVE'),
      ('t76t7', 'T76-T7', 'TRAILER', 'ACTIVE'), ('t76td', 'T76-TD', 'TRAILER', 'DISPOSED')
    ) v(k, f, kind, st);
$fn$;

CREATE FUNCTION pg_temp.t76_who(p_task uuid, p_at timestamptz) RETURNS text
LANGUAGE plpgsql
SET search_path = app, pg_temp AS $fn$
DECLARE n int; u uuid; via text;
BEGIN
  SELECT count(*) INTO n FROM app.task_responsibility_at(p_task, p_at);
  IF n > 1 THEN
    RAISE EXCEPTION 'FAIL 76: task_responsibility_at(%, %) returned % rows, not at most one', p_task, p_at, n;
  END IF;
  SELECT r.user_id, r.via INTO u, via FROM app.task_responsibility_at(p_task, p_at) r;
  IF u IS NULL THEN
    RETURN 'nobody/-';
  END IF;
  RETURN (SELECT au.display_name FROM app.app_user au WHERE au.id = u) || '/' || via;
END $fn$;

CREATE FUNCTION pg_temp.t76_expect(p_check text, p_task uuid, p_at timestamptz, p_want text) RETURNS void
LANGUAGE plpgsql
SET search_path = app, pg_temp AS $fn$
DECLARE got text := pg_temp.t76_who(p_task, p_at);
BEGIN
  IF got IS DISTINCT FROM p_want THEN
    RAISE EXCEPTION 'FAIL %: the task on % at % goes to %, not %', p_check,
      (SELECT v.fleet_number FROM app.inspection_task k JOIN app.vehicle v ON v.id = k.vehicle_id
        WHERE k.id = p_task), p_at, got, p_want;
  END IF;
END $fn$;

CREATE FUNCTION pg_temp.t76_capture(p_units uuid[], p_started timestamptz, p_submitted timestamptz)
RETURNS jsonb
LANGUAGE sql
SET search_path = app, pg_temp AS $fn$
  SELECT jsonb_build_object(
    'client_uuid', gen_random_uuid(), 'vehicle_id', p_units[1],
    'started_at', p_started, 'submitted_at', p_submitted,
    'readings', (SELECT jsonb_agg(jsonb_build_object(
                          'vehicle_id', x.u, 'position_id', pos.id, 'pressure_kpa', 800,
                          'treads', jsonb_build_array(8.0, 8.0, 8.0)) ORDER BY x.o)
                   FROM unnest(p_units) WITH ORDINALITY x(u, o)
                   CROSS JOIN LATERAL (
                     SELECT p.id FROM app.position p
                       JOIN app.vehicle v ON v.configuration_id = p.configuration_id
                      WHERE v.id = x.u AND NOT p.is_spare
                      ORDER BY p.sequence LIMIT 1) pos));
$fn$;

CREATE FUNCTION pg_temp.t76_could(p_payload jsonb, p_actor uuid) RETURNS boolean
LANGUAGE plpgsql
SET search_path = app, pg_temp AS $fn$
BEGIN
  PERFORM set_config('app.actor_id', p_actor::text, true);
  RETURN app.actor_could_capture(p_payload);
END $fn$;

CREATE FUNCTION pg_temp.try_sql(p_sql text) RETURNS text
LANGUAGE plpgsql
SET search_path = app, pg_temp AS $fn$
DECLARE st text; msg text;
BEGIN
  EXECUTE p_sql;
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS st = RETURNED_SQLSTATE, msg = MESSAGE_TEXT;
  RETURN st || ' ' || msg;
END $fn$;

CREATE FUNCTION pg_temp.try_constraint(p_sql text) RETURNS text
LANGUAGE plpgsql
SET search_path = app, pg_temp AS $fn$
DECLARE st text; con text;
BEGIN
  EXECUTE p_sql;
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS st = RETURNED_SQLSTATE, con = CONSTRAINT_NAME;
  RETURN st || ' ' || con;
END $fn$;

CREATE FUNCTION pg_temp.expect_answer(p_case text, p_sql text, p_want text) RETURNS void
LANGUAGE plpgsql
SET search_path = app, pg_temp AS $fn$
DECLARE got text := pg_temp.try_sql(p_sql);
BEGIN
  IF got IS DISTINCT FROM p_want THEN
    RAISE EXCEPTION 'FAIL %: answered "%", not "%"', p_case, got, p_want;
  END IF;
END $fn$;

CREATE FUNCTION pg_temp.horse_position(p_code text) RETURNS uuid
LANGUAGE sql
SET search_path = app, pg_temp AS $fn$
  SELECT p.id FROM app.position p
    JOIN app.vehicle v ON v.configuration_id = p.configuration_id
   WHERE v.id = md5('veh1')::uuid AND p.code = p_code;
$fn$;

CREATE FUNCTION pg_temp.t76_due(p_unit uuid, p_due timestamptz) RETURNS uuid
LANGUAGE sql
SET search_path = app, pg_temp AS $fn$
  INSERT INTO app.inspection_task (tenant_id, vehicle_id, due_at, created_at)
  VALUES ('11111111-1111-1111-1111-111111111111', p_unit, p_due, now() - interval '12 hours')
  RETURNING id;
$fn$;

CREATE FUNCTION pg_temp.with_default_depot(p_payload jsonb) RETURNS jsonb
LANGUAGE sql
SET search_path = app, pg_temp AS $fn$
  SELECT CASE WHEN p_payload ? 'depot_id' THEN p_payload
              ELSE p_payload || jsonb_build_object('depot_id',
                     (SELECT d.id FROM app.depot d
                       WHERE d.tenant_id = app.current_tenant_id() AND d.active
                         AND d.type IN ('DEPOT', 'STORE')
                       ORDER BY d.name LIMIT 1)) END
$fn$;

CREATE FUNCTION pg_temp.ensure_retread_pattern() RETURNS uuid
LANGUAGE plpgsql
SET search_path = app, pg_temp AS $fn$
DECLARE found_id uuid;
BEGIN
  SELECT p.id INTO found_id FROM app.tyre_pattern p
   WHERE p.tenant_id = app.current_tenant_id() AND p.name = 'SUITE RETREAD';
  IF NOT FOUND THEN
    INSERT INTO app.tyre_pattern (tenant_id, name, applies_to)
    VALUES (app.current_tenant_id(), 'SUITE RETREAD', 'RETREAD')
    RETURNING tyre_pattern.id INTO found_id;
  END IF;
  RETURN found_id;
END $fn$;

CREATE FUNCTION pg_temp.role_held(p_role name) RETURNS SETOF text
LANGUAGE sql
SET search_path = app, pg_temp AS $fn$
  WITH w AS (SELECT r.oid FROM pg_roles r WHERE r.rolname = p_role),
  g (held, is_grantable) AS (
    SELECT format('schema %s %s', n.nspname, a.privilege_type), a.is_grantable
      FROM w, pg_namespace n, aclexplode(n.nspacl) a
     WHERE n.nspname = 'app' AND a.grantee = w.oid
    UNION ALL
    SELECT format('%s app.%s %s', CASE c.relkind WHEN 'v' THEN 'view' WHEN 'S' THEN 'sequence' ELSE 'table' END,
                  c.relname, a.privilege_type), a.is_grantable
      FROM w, pg_class c, aclexplode(c.relacl) a
     WHERE c.relnamespace = 'app'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'S') AND a.grantee = w.oid
    UNION ALL
    SELECT format('column app.%s.%s %s', c.relname, t.attname, a.privilege_type), a.is_grantable
      FROM w, pg_attribute t JOIN pg_class c ON c.oid = t.attrelid, aclexplode(t.attacl) a
     WHERE c.relnamespace = 'app'::regnamespace AND NOT t.attisdropped AND a.grantee = w.oid
    UNION ALL
    SELECT format('function app.%s(%s) %s', p.proname, replace(oidvectortypes(p.proargtypes), ', ', ','),
                  a.privilege_type), a.is_grantable
      FROM w, pg_proc p, aclexplode(p.proacl) a
     WHERE p.pronamespace = 'app'::regnamespace AND p.proowner <> w.oid AND a.grantee = w.oid)
  SELECT DISTINCT g.held || CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END FROM g
   ORDER BY 1
$fn$;

CREATE FUNCTION pg_temp.app_writer_faults(p_login name) RETURNS text
LANGUAGE plpgsql
SET search_path = app, pg_temp AS $fn$
DECLARE
  w      oid := (SELECT r.oid FROM pg_roles r WHERE r.rolname = 'app_writer');
  sigs   text[] := ARRAY['app.start_trip(uuid,uuid,uuid[])', 'app.end_trip(uuid)',
                         'app.nominate_for_task(uuid,uuid)',
                         'app.mark_code_on_sidewall(uuid,uuid,date)'];
  writes oid[];
  want   text[] := ARRAY[
    'schema app USAGE',
    'table app.trip SELECT',
    'table app.trip INSERT',
    'column app.trip.ended_at UPDATE',
    'column app.trip.ended_by UPDATE',
    'table app.inspection_task_nomination SELECT',
    'table app.inspection_task_nomination INSERT',
    'table app.inspection_task SELECT',
    'column app.inspection_task.updated_at UPDATE',
    'table app.app_user SELECT',
    'column app.app_user.updated_at UPDATE',
    'table app.vehicle SELECT',
    'column app.vehicle.updated_at UPDATE',
    'table app.combination SELECT',
    'table app.combination INSERT',
    'column app.combination.effective_to UPDATE',
    'table app.combination_member SELECT',
    'table app.combination_member INSERT',
    'table app.tenant SELECT',
    'table app.configuration SELECT',
    'table app.audit_log INSERT',
    'sequence app.audit_log_id_seq USAGE',
    'view app.v_unit_coverage SELECT',
    'function app.end_combination_at(uuid,timestamp with time zone) EXECUTE',
    'function app.create_combination_at(uuid,jsonb,timestamp with time zone) EXECUTE',
    'function app.tenant_ts_text(timestamp with time zone,boolean) EXECUTE',
    'table app.tyre SELECT',
    'column app.tyre.brand_pending UPDATE',
    'table app.tyre_event SELECT',
    'table app.tyre_event INSERT',
    'table app.tyre_receipt SELECT'];
  held   text[];
  faults text[] := '{}';
BEGIN
  IF w IS NULL THEN
    RETURN 'no role app_writer';
  END IF;
  faults := faults || ARRAY(SELECT format('%s does not exist', s) FROM unnest(sigs) s
                             WHERE to_regprocedure(s) IS NULL);
  writes := ARRAY(SELECT to_regprocedure(s)::oid FROM unnest(sigs) s WHERE to_regprocedure(s) IS NOT NULL);

  faults := faults || ARRAY(
    SELECT format('app_writer has %s', a.attr)
      FROM pg_roles r,
           LATERAL (VALUES ('rolsuper', r.rolsuper), ('rolbypassrls', r.rolbypassrls),
                           ('rolcanlogin', r.rolcanlogin), ('rolcreaterole', r.rolcreaterole),
                           ('rolcreatedb', r.rolcreatedb), ('rolreplication', r.rolreplication)) a(attr, is_on)
     WHERE r.oid = w AND a.is_on
     ORDER BY a.attr);

  faults := faults || ARRAY(
    SELECT format('app_writer owns %s', o.name)
      FROM (SELECT format('relation %s.%s', n.nspname, c.relname) AS name
              FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE c.relowner = w
            UNION ALL
            SELECT format('schema %s', n.nspname) FROM pg_namespace n WHERE n.nspowner = w
            UNION ALL
            SELECT format('function %s.%s(%s)', n.nspname, p.proname, replace(oidvectortypes(p.proargtypes), ', ', ','))
              FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
             WHERE p.proowner = w AND p.oid <> ALL (writes)) o
     ORDER BY o.name);
  faults := faults || ARRAY(
    SELECT format('app_writer does not own %s', s) FROM unnest(sigs) s
     WHERE to_regprocedure(s) IS NOT NULL
       AND (SELECT p.proowner FROM pg_proc p WHERE p.oid = to_regprocedure(s)) <> w);

  faults := faults || ARRAY(
    SELECT format('app_writer is a member of %s', m.roleid::regrole) FROM pg_auth_members m
     WHERE m.member = w ORDER BY 1);
  IF pg_has_role(p_login, w, 'MEMBER') THEN
    faults := faults || format('%s is a member of app_writer', p_login);
  END IF;
  faults := faults || ARRAY(
    SELECT format('%s is a member of app_writer and bypasses no row security', r.rolname)
      FROM pg_roles r
     WHERE r.oid <> w AND pg_has_role(r.oid, w, 'MEMBER') AND NOT r.rolsuper AND NOT r.rolbypassrls
     ORDER BY 1);
  faults := faults || ARRAY(
    SELECT format('a default privilege grants app_writer %s on new objects of type %s', a.privilege_type, d.defaclobjtype)
      FROM pg_default_acl d, aclexplode(d.defaclacl) a
     WHERE a.grantee = w ORDER BY 1);

  held := ARRAY(SELECT pg_temp.role_held('app_writer'));
  faults := faults
    || ARRAY(SELECT 'extra: ' || h FROM unnest(held) h WHERE h <> ALL (want) ORDER BY 1)
    || ARRAY(SELECT 'missing: ' || x FROM unnest(want) x WHERE x <> ALL (held) ORDER BY 1);
  RETURN NULLIF(array_to_string(faults, '; '), '');
END $fn$;

CREATE FUNCTION pg_temp.app_job_grant_faults() RETURNS text
LANGUAGE plpgsql
SET search_path = app, pg_temp AS $fn$
DECLARE
  j    oid := (SELECT r.oid FROM pg_roles r WHERE r.rolname = 'app_job');
  want text[] := ARRAY['function app.active_tenant_ids() EXECUTE'];
  held text[];
BEGIN
  IF j IS NULL THEN
    RETURN 'no role app_job';
  END IF;
  held := ARRAY(SELECT pg_temp.role_held('app_job'));
  RETURN NULLIF(array_to_string(
       ARRAY(SELECT 'extra: ' || h FROM unnest(held) h WHERE h <> ALL (want) ORDER BY 1)
    || ARRAY(SELECT 'missing: ' || x FROM unnest(want) x WHERE x <> ALL (held) ORDER BY 1)
    || ARRAY(SELECT format('a default privilege grants app_job %s on new objects of type %s',
                           a.privilege_type, d.defaclobjtype)
               FROM pg_default_acl d, aclexplode(d.defaclacl) a
              WHERE a.grantee = j ORDER BY 1)
    || ARRAY(SELECT format('a role setting gives app_job %s in %s', c.cfg,
                           COALESCE('database ' || db.datname, 'every database'))
               FROM pg_db_role_setting s
               LEFT JOIN pg_database db ON db.oid = s.setdatabase
               CROSS JOIN LATERAL unnest(s.setconfig) c(cfg)
              WHERE s.setrole = j ORDER BY 1)
    || ARRAY(SELECT format('a parameter privilege grants app_job %s on %s', a.privilege_type, p.parname)
               FROM pg_parameter_acl p, aclexplode(p.paracl) a
              WHERE a.grantee = j ORDER BY 1),
    '; '), '');
END $fn$;

CREATE FUNCTION pg_temp.planted_unit(p_fleet_number text, p_kind app.unit_kind DEFAULT 'HORSE',
                                     p_status app.vehicle_status DEFAULT 'ACTIVE') RETURNS uuid
LANGUAGE sql
SET search_path = app, pg_temp AS $fn$
  INSERT INTO app.vehicle (tenant_id, fleet_number, registration, configuration_id, unit_kind,
                           home_depot_id, status)
  SELECT t.id, p_fleet_number, replace(p_fleet_number, '-', '') || ' GP',
         md5(t.id || 'HORSE_6X4')::uuid, p_kind,
         (SELECT d.id FROM app.depot d WHERE d.tenant_id = t.id AND d.id IN (md5('depot1')::uuid, md5('depot2')::uuid)), p_status
    FROM app.tenant t WHERE t.id = app.current_tenant_id()
  RETURNING id;
$fn$;

-- Each row is {unit, code, tread, tyre}, and may name inner_tread, kpa and damage.
CREATE FUNCTION pg_temp.planted_sheet(p_motive uuid, p_at timestamptz, p_rows jsonb) RETURNS uuid
LANGUAGE plpgsql
SET search_path = app, pg_temp AS $fn$
DECLARE v_i uuid; v_r uuid; v_t uuid; x record;
BEGIN
  INSERT INTO app.inspection (tenant_id, vehicle_id, user_id, client_uuid, started_at, submitted_at,
                              received_at, state)
  VALUES (app.current_tenant_id(), p_motive, app.current_actor_id(), gen_random_uuid(),
          p_at - interval '2 minutes', p_at, p_at, 'SYNCED')
  RETURNING id INTO v_i;
  FOR x IN SELECT r.*, v.fleet_number
             FROM jsonb_to_recordset(p_rows) AS r(unit uuid, code text, tread numeric, inner_tread numeric,
                                                  kpa int, damage boolean, tyre boolean)
             JOIN app.vehicle v ON v.id = r.unit LOOP
    v_t := NULL;
    IF x.tyre THEN
      INSERT INTO app.tyre (tenant_id, display_code, size_id, pattern_id, status, retread_count, state,
                            current_depot_id)
      VALUES (app.current_tenant_id(), x.fleet_number || '/' || x.code || '/' || v_i,
              md5('sz1')::uuid, md5('pt1')::uuid, 'NEW', 0, 'IN_STOCK', md5('depot1')::uuid)
      RETURNING id INTO v_t;
    END IF;
    INSERT INTO app.reading (tenant_id, inspection_id, vehicle_id, position_id, tyre_id, pressure_kpa,
                             pressure_temperature, damage_flag)
    SELECT app.current_tenant_id(), v_i, x.unit, p.id, v_t, COALESCE(x.kpa, 800), 'COLD',
           COALESCE(x.damage, false)
      FROM app.position p
      JOIN app.vehicle v ON v.configuration_id = p.configuration_id
     WHERE v.id = md5('veh1')::uuid AND p.code = x.code
    RETURNING id INTO STRICT v_r;
    IF x.tread IS NOT NULL THEN
      INSERT INTO app.reading_measurement (tenant_id, reading_id, ordinal, position, tread_mm,
                                           orientation_known, granularity_mm)
      VALUES (app.current_tenant_id(), v_r, 1, 'OUTER', x.tread, true, 1.0),
             (app.current_tenant_id(), v_r, 2, 'CENTRE', x.tread, true, 1.0),
             (app.current_tenant_id(), v_r, 3, 'INNER', COALESCE(x.inner_tread, x.tread), true, 1.0);
    END IF;
  END LOOP;
  RETURN v_i;
END $fn$;

CREATE FUNCTION pg_temp.exceptions_on(p_unit uuid) RETURNS text
LANGUAGE sql
SET search_path = app, pg_temp AS $fn$
  SELECT COALESCE(string_agg(concat_ws(' ', e.position_code, e.rule_code, e.severity), ', '
                             ORDER BY e.position_code, e.rule_code), 'none')
    FROM app.v_exception e
   WHERE e.vehicle_id = p_unit;
$fn$;

CREATE FUNCTION pg_temp.sans_comments(body text) RETURNS text
LANGUAGE sql IMMUTABLE AS $fn$
  SELECT regexp_replace(regexp_replace(body, '/\*.*?\*/', '', 'g'), '--[^\n]*', '', 'g')
$fn$;

-- One row for each RAISE EXCEPTION in schema app, up to the semicolon that ends it.
CREATE FUNCTION pg_temp.raises() RETURNS TABLE(routine text, statement text)
LANGUAGE sql STABLE
SET search_path = app, pg_temp AS $fn$
  SELECT p.proname::text, m.hit[1]
    FROM pg_proc p
   CROSS JOIN LATERAL regexp_matches(pg_temp.sans_comments(p.prosrc),
                                     '(\mRAISE\s+EXCEPTION\M(?:[^'';]|''[^'']*'')*;)', 'gi') m(hit)
   WHERE p.pronamespace = 'app'::regnamespace
$fn$;

CREATE FUNCTION pg_temp.plant_tyre_without_receipt(p_code text, p_received_date date,
                                                   p_new_tread_mm numeric DEFAULT 25.0,
                                                   p_size uuid DEFAULT md5('sz1')::uuid,
                                                   p_brand uuid DEFAULT md5('br1')::uuid,
                                                   p_pattern uuid DEFAULT md5('pt1')::uuid) RETURNS uuid
LANGUAGE sql
SET search_path = app, pg_temp AS $fn$
  INSERT INTO app.tyre (tenant_id, display_code, size_id, brand_id, pattern_id, status, retread_count,
                        new_tread_mm, state, received_date)
  VALUES (app.current_tenant_id(), p_code, p_size, p_brand, p_pattern, 'NEW', 0, p_new_tread_mm,
          'IN_STOCK', p_received_date)
  RETURNING id;
$fn$;

-- A refusal that a caller can meet carries a code. These six are faults in the schema itself.
CREATE FUNCTION pg_temp.uncoded_refusals() RETURNS text
LANGUAGE sql STABLE
SET search_path = app, pg_temp AS $fn$
  SELECT string_agg(r.routine || ': ' || r.statement, E'\n' ORDER BY r.routine, r.statement)
    FROM pg_temp.raises() r
   WHERE r.statement !~* '\mERRCODE\M'
     AND NOT EXISTS (SELECT 1 FROM (VALUES
           ('audit_row_change', 'app.audit_row_change: %.% has no tenant_id column'),
           ('audit_row_change', 'app.audit_row_change: %.% row has no value in %, the column its entries are filed under'),
           ('check_measurement_ordinals', 'reading % has non-contiguous measurement ordinals (n=%, lo=%, hi=%)'),
           ('receive_tyres', 'display_code_counter has no row for this tenant; seed one before receiving under GENERATED'),
           ('record_session_start', 'app.record_session_start needs app.tenant_id, app.session_id and app.actor_id bound'),
           ('reconcile_valuation_snapshots', 'unknown snapshot creation mode %')) known(routine, message)
          WHERE known.routine = r.routine AND strpos(r.statement, quote_literal(known.message)) > 0);
$fn$;

CREATE FUNCTION pg_temp.typed_tread_ceilings() RETURNS text
LANGUAGE sql STABLE
SET search_path = app, pg_temp AS $fn$
  SELECT string_agg(p.proname, ', ' ORDER BY p.proname)
    FROM pg_proc p
   WHERE p.pronamespace = 'app'::regnamespace AND p.proname <> 'max_tread_mm'
     AND pg_temp.sans_comments(p.prosrc)
         ~ ('(?<![0-9.:-])' || trunc(app.max_tread_mm())::bigint::text || '(\.0+)?(?![0-9.])');
$fn$;

CREATE FUNCTION pg_temp.other_fleets_rows() RETURNS text
LANGUAGE plpgsql
SET search_path = app, pg_temp AS $fn$
DECLARE tbl text; n bigint; swept int := 0; found_in text[] := '{}';
BEGIN
  FOR tbl IN
    SELECT c.relname FROM pg_class c
     WHERE c.relnamespace = 'app'::regnamespace AND c.relkind IN ('r', 'p')
       AND EXISTS (SELECT 1 FROM pg_attribute a
                    WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped)
     ORDER BY c.relname
  LOOP
    EXECUTE format('SELECT count(*) FROM app.%I WHERE tenant_id IS DISTINCT FROM app.current_tenant_id()', tbl) INTO n;
    IF n > 0 THEN found_in := found_in || format('%s in app.%s', n, tbl); END IF;
    swept := swept + 1;
  END LOOP;
  IF swept = 0 OR app.current_tenant_id() IS NULL THEN
    RAISE EXCEPTION 'the sweep read % tables as fleet %', swept, app.current_tenant_id();
  END IF;
  RETURN NULLIF(array_to_string(found_in, ', '), '');
END $fn$;

-- With app.tenant_ts_text on both sides, its tests would prove nothing.
CREATE FUNCTION pg_temp.fleet_time(p_at timestamptz) RETURNS text
LANGUAGE sql
SET search_path = app, pg_temp AS $fn$
  SELECT to_char(p_at AT TIME ZONE t.timezone, 'YYYY-MM-DD HH24:MI')
    FROM app.tenant t WHERE t.id = app.current_tenant_id();
$fn$;

CREATE FUNCTION pg_temp.fleet_time_with_offset(p_at timestamptz) RETURNS text
LANGUAGE plpgsql
SET search_path = app, pg_temp
SET TimeZone = 'UTC' AS $fn$
BEGIN
  PERFORM set_config('TimeZone', (SELECT t.timezone FROM app.tenant t WHERE t.id = app.current_tenant_id()), true);
  RETURN to_char(p_at, 'YYYY-MM-DD HH24:MI:SSTZH:TZM');
END $fn$;
