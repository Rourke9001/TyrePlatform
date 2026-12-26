DO $$
DECLARE
  rule record;
  n bigint;
  broken text[] := '{}';
BEGIN
  PERFORM set_config('row_security', 'off', true);
  FOR rule IN
    SELECT c.tbl, format('%I = ''NaN''', c.col) AS breaks, format('hold NaN in %s', c.col) AS words FROM (VALUES
      ('casing_estimate_by_size', 'estimated_value'),
      ('casing_valuation', 'value'),
      ('fitment', 'fitted_tread_mm'),
      ('fitment', 'removed_tread_mm'),
      ('jurisdiction_tread_minimum', 'minimum_mm'),
      ('reading', 'governing_tread_mm'),
      ('retread_job', 'casing_value'),
      ('retread_job', 'post_tread_mm'),
      ('retread_job', 'retread_cost'),
      ('target_pressure', 'critical_over_pct'),
      ('target_pressure', 'critical_under_pct'),
      ('target_pressure', 'warn_over_pct'),
      ('target_pressure', 'warn_under_pct'),
      ('threshold_policy', 'retread_threshold_mm'),
      ('threshold_policy', 'warning_threshold_mm'),
      ('tyre', 'casing_value'),
      ('tyre', 'last_tread_mm'),
      ('tyre', 'new_tread_mm'),
      ('tyre', 'purchase_price'),
      ('tyre', 'rand_per_mm'),
      ('tyre_event', 'proceeds'),
      ('tyre_price_list', 'typical_price'),
      ('valuation_snapshot', 'casing_value'),
      ('valuation_snapshot', 'total_value'),
      ('valuation_snapshot', 'tread_mm'),
      ('valuation_snapshot', 'tread_value')) c(tbl, col)
    UNION ALL SELECT * FROM (VALUES
      ('fitment',            $q$(distance_source = 'UNAVAILABLE') <> (distance_km IS NULL)$q$,
                             'hold a distance and a source that disagree'),
      ('tyre',               $q$state = 'FITTED' AND current_depot_id IS NOT NULL$q$,
                             'are fitted and also held at a depot'),
      ('tyre',               $q$(purchase_price IS NULL) <> (cost_source = 'UNKNOWN')$q$,
                             'hold a price with no source, or a source with no price'),
      ('retread_job',        $q$returned_at IS NOT NULL AND casing_accepted AND COALESCE(casing_value, 0) <= 0$q$,
                             'are an accepted casing with no value'),
      ('exception',          $q$subject_type NOT IN ('TYRE', 'POSITION_PAIR', 'VEHICLE')$q$,
                             'name another kind of subject'),
      ('exception_rule',     $q$threshold IS NOT NULL$q$, 'hold a threshold, in a column this migration drops'),
      ('tyre_event',         $q$actor_id IS NOT NULL$q$,  'hold an actor_id, in a column this migration drops'),
      ('combination_member', $q$length(descriptor) > 200$q$, 'hold a descriptor over 200 characters'),
      ('app_user',           $q$tenant_id IS NULL AND subject IS NOT NULL$q$, 'hold a sign-in subject and no fleet'),
      ('tenant_consent',     $q$EXISTS (SELECT 1 FROM app.tenant_consent o
                                         WHERE o.tenant_id = x.tenant_id AND o.purpose_code = x.purpose_code
                                           AND o.occurred_at = x.occurred_at AND o.id <> x.id)$q$,
                             'share their fleet, purpose and instant with another')) r(tbl, breaks, words) LOOP
    EXECUTE format('SELECT count(*) FROM app.%I x WHERE %s', rule.tbl, rule.breaks) INTO n;
    IF n > 0 THEN
      broken := broken || format('%s rows of app.%s %s', n, rule.tbl, rule.words);
    END IF;
  END LOOP;
  IF broken <> '{}' THEN
    RAISE EXCEPTION 'nothing was changed, because rows break a rule this migration adds: %', array_to_string(broken, '; ');
  END IF;

  INSERT INTO app.configuration (tenant_id, key, value, effective_from)
  SELECT t.id, k.key, k.value, '-infinity'
    FROM app.tenant t
   CROSS JOIN (VALUES
      ('submitted_at_future_skew_minutes', '5'::jsonb),
      ('duplicate_inspection_min_hours',   '4'),
      ('inspection_max_duration_hours',    '12'),
      ('due_inspection_blocks_trip',       'true'),
      ('photo_requirement',                '"optional"'),
      ('photo_max_per_position',           '2'),
      ('photo_max_dimension_px',           '1600'),
      ('photo_jpeg_quality_pct',           '70'),
      ('capture_spares',                   'true')) k(key, value)
   WHERE NOT EXISTS (SELECT 1 FROM app.configuration c WHERE c.tenant_id = t.id AND c.key = k.key);
  SELECT array_agg(format('%s fleets have none for %s', x.fleets, x.key) ORDER BY x.key) INTO broken
    FROM (SELECT k.key, count(*) AS fleets
            FROM app.tenant t
           CROSS JOIN unnest(ARRAY[
              'submitted_at_future_skew_minutes', 'duplicate_inspection_min_hours', 'inspection_max_duration_hours',
              'due_inspection_blocks_trip', 'photo_requirement', 'photo_max_per_position', 'photo_max_dimension_px',
              'photo_jpeg_quality_pct', 'capture_spares']) k(key)
           WHERE COALESCE(jsonb_typeof(app.config_for(t.id, k.key, now())), 'null') = 'null'
           GROUP BY k.key) x;
  IF broken IS NOT NULL THEN
    RAISE EXCEPTION 'nothing was changed, because a setting that must have a value today is null or starts only later: %',
      array_to_string(broken, '; ');
  END IF;
  PERFORM set_config('row_security', 'on', true);
END $$;

CREATE OR REPLACE FUNCTION app.consent_purposes()
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$ SELECT ARRAY['SERVICE_DELIVERY', 'ANONYMISED_BENCHMARKING'] $function$;

CREATE OR REPLACE FUNCTION app.gauge_step_ok(p_mm numeric)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$ SELECT p_mm IN (1.0, 0.5, 0.1) $function$;

CREATE OR REPLACE FUNCTION app.max_pressure_kpa()
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$ SELECT 1200 $function$;

ALTER TABLE app.tenant_consent
  DROP CONSTRAINT tenant_consent_purpose_code_check,
  ADD CONSTRAINT tenant_consent_purpose_code_check CHECK (purpose_code = ANY (app.consent_purposes()));
ALTER TABLE app.reading_measurement
  DROP CONSTRAINT reading_measurement_granularity_mm_check,
  ADD CONSTRAINT reading_measurement_granularity_mm_check CHECK (app.gauge_step_ok(granularity_mm));
ALTER TABLE app.reading
  DROP CONSTRAINT reading_pressure_kpa_check,
  ADD CONSTRAINT reading_pressure_kpa_check CHECK (pressure_kpa BETWEEN 0 AND app.max_pressure_kpa());
ALTER TABLE app.target_pressure
  DROP CONSTRAINT target_pressure_target_kpa_check,
  ADD CONSTRAINT target_pressure_target_kpa_check CHECK (target_kpa BETWEEN 100 AND app.max_pressure_kpa());

ALTER TABLE app.casing_estimate_by_size
  ADD CONSTRAINT casing_estimate_by_size_estimated_value_not_nan CHECK (estimated_value <> 'NaN');
ALTER TABLE app.casing_valuation
  ADD CONSTRAINT casing_valuation_value_not_nan CHECK (value <> 'NaN');
ALTER TABLE app.fitment
  ADD CONSTRAINT fitment_fitted_tread_mm_not_nan CHECK (fitted_tread_mm <> 'NaN'),
  ADD CONSTRAINT fitment_removed_tread_mm_not_nan CHECK (removed_tread_mm <> 'NaN');
ALTER TABLE app.jurisdiction_tread_minimum
  ADD CONSTRAINT jurisdiction_tread_minimum_minimum_mm_not_nan CHECK (minimum_mm <> 'NaN');
ALTER TABLE app.reading
  ADD CONSTRAINT reading_governing_tread_mm_not_nan CHECK (governing_tread_mm <> 'NaN');
ALTER TABLE app.retread_job
  ADD CONSTRAINT retread_job_casing_value_not_nan CHECK (casing_value <> 'NaN'),
  ADD CONSTRAINT retread_job_post_tread_mm_not_nan CHECK (post_tread_mm <> 'NaN'),
  ADD CONSTRAINT retread_job_retread_cost_not_nan CHECK (retread_cost <> 'NaN');
ALTER TABLE app.target_pressure
  ADD CONSTRAINT target_pressure_critical_over_pct_not_nan CHECK (critical_over_pct <> 'NaN'),
  ADD CONSTRAINT target_pressure_critical_under_pct_not_nan CHECK (critical_under_pct <> 'NaN'),
  ADD CONSTRAINT target_pressure_warn_over_pct_not_nan CHECK (warn_over_pct <> 'NaN'),
  ADD CONSTRAINT target_pressure_warn_under_pct_not_nan CHECK (warn_under_pct <> 'NaN');
ALTER TABLE app.threshold_policy
  ADD CONSTRAINT threshold_policy_retread_threshold_mm_not_nan CHECK (retread_threshold_mm <> 'NaN'),
  ADD CONSTRAINT threshold_policy_warning_threshold_mm_not_nan CHECK (warning_threshold_mm <> 'NaN');
ALTER TABLE app.tyre
  ADD CONSTRAINT tyre_casing_value_not_nan CHECK (casing_value <> 'NaN'),
  ADD CONSTRAINT tyre_last_tread_mm_not_nan CHECK (last_tread_mm <> 'NaN'),
  ADD CONSTRAINT tyre_new_tread_mm_not_nan CHECK (new_tread_mm <> 'NaN'),
  ADD CONSTRAINT tyre_purchase_price_not_nan CHECK (purchase_price <> 'NaN'),
  ADD CONSTRAINT tyre_rand_per_mm_not_nan CHECK (rand_per_mm <> 'NaN');
ALTER TABLE app.tyre_event
  ADD CONSTRAINT tyre_event_proceeds_not_nan CHECK (proceeds <> 'NaN');
ALTER TABLE app.tyre_price_list
  ADD CONSTRAINT tyre_price_list_typical_price_not_nan CHECK (typical_price <> 'NaN');
ALTER TABLE app.valuation_snapshot
  ADD CONSTRAINT valuation_snapshot_casing_value_not_nan CHECK (casing_value <> 'NaN'),
  ADD CONSTRAINT valuation_snapshot_total_value_not_nan CHECK (total_value <> 'NaN'),
  ADD CONSTRAINT valuation_snapshot_tread_mm_not_nan CHECK (tread_mm <> 'NaN'),
  ADD CONSTRAINT valuation_snapshot_tread_value_not_nan CHECK (tread_value <> 'NaN');

ALTER TABLE app.fitment
  ADD CONSTRAINT distance_is_null_only_when_unavailable
  CHECK ((distance_source = 'UNAVAILABLE') = (distance_km IS NULL));

ALTER TABLE app.tyre
  ADD CONSTRAINT tyre_fitted_is_at_no_depot CHECK (state <> 'FITTED' OR current_depot_id IS NULL),
  ADD CONSTRAINT tyre_price_has_its_source CHECK ((purchase_price IS NULL) = (cost_source = 'UNKNOWN'));

ALTER TABLE app.retread_job
  ADD CONSTRAINT accepted_casing_has_a_value
  CHECK (returned_at IS NULL OR casing_accepted IS NOT TRUE OR COALESCE(casing_value, 0) > 0);

ALTER TABLE app.exception
  ADD CONSTRAINT exception_subject_type_check CHECK (subject_type IN ('TYRE', 'POSITION_PAIR', 'VEHICLE'));
COMMENT ON COLUMN app.exception.subject_type IS
  'What subject_id names: the tyre at the position, the outer tyre of a dual pair, or the unit.';

ALTER TABLE app.combination_member
  ADD CONSTRAINT combination_member_descriptor_check CHECK (length(descriptor) <= 200);

ALTER TABLE app.app_user
  ADD CONSTRAINT app_user_subject_has_a_fleet CHECK (tenant_id IS NOT NULL OR subject IS NULL);

ALTER TABLE app.tenant_consent
  ADD CONSTRAINT tenant_consent_one_per_instant UNIQUE (tenant_id, purpose_code, occurred_at);
DROP INDEX app.tenant_consent_current;

ALTER TABLE app.exception_rule DROP COLUMN threshold;
ALTER TABLE app.tyre_event DROP COLUMN actor_id;
ALTER TABLE app.photo DROP COLUMN upload_state;

ALTER TABLE app.display_code_counter
  DROP CONSTRAINT display_code_counter_tenant_id_fkey,
  ADD CONSTRAINT display_code_counter_tenant_id_fkey
  FOREIGN KEY (tenant_id) REFERENCES app.tenant(id) ON DELETE CASCADE;

REVOKE UPDATE ON app.position, app.axle_configuration FROM app_rw;

ALTER TABLE app.inspection
  ALTER COLUMN completeness_pct DROP DEFAULT,
  ALTER COLUMN completeness_pct DROP NOT NULL;

DROP FUNCTION app.removal_forecast_within(date, integer);
DROP FUNCTION app.task_driver_at(uuid, timestamptz);
DROP FUNCTION app.record_consent(text, boolean, text, timestamptz);
COMMENT ON FUNCTION app.require_odometer_where_unit_has_one IS NULL;

DROP TRIGGER odometer_history_queued ON app.vehicle_odometer_reading;
DROP FUNCTION app.queue_odometer_writers();

CREATE OR REPLACE FUNCTION app.apply_composition_observation(p_warning uuid, p_note text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  w_code      text;
  w_source    app.warning_source;
  w_value     text;
  i_state     app.inspection_state;
  i_started   timestamptz;
  i_received  timestamptz;
  observed_at timestamptz;
  rig         app.combination;
  resolved    app.composition_observation;
  observed    uuid[];
  outside     text;
  motive_fn   text;
  towed       jsonb;
  new_rig     uuid;
BEGIN
  SELECT w.warning_code, w.source, w.entered_value, i.state, i.started_at, i.received_at
    INTO w_code, w_source, w_value, i_state, i_started, i_received
    FROM app.inspection_warning w
    JOIN app.inspection i ON i.id = w.inspection_id
   WHERE w.id = p_warning;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such observation in this fleet';
  END IF;
  IF w_code IS DISTINCT FROM 'FR-INS-063' OR w_source IS DISTINCT FROM 'SERVER' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY022',
      MESSAGE = 'this warning is not a composition report';
  END IF;
  IF i_state = 'VOIDED' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY022',
      MESSAGE = 'the inspection was voided; nothing to apply',
      HINT    = 'a voided capture is not evidence of a coupling (FR-INS-012)';
  END IF;

  -- Locked before the resolved check, so two controllers who act on one report take
  -- turns here.
  SELECT c.* INTO rig
    FROM app.combination c
    JOIN app.inspection i ON i.combination_id = c.id
   WHERE i.id = (SELECT w.inspection_id FROM app.inspection_warning w WHERE w.id = p_warning)
     FOR UPDATE OF c;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY022',
      MESSAGE = 'the report names no rig; set the rig by hand';
  END IF;

  SELECT o.* INTO resolved FROM app.composition_observation o
   WHERE o.warning_id = p_warning;
  IF FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY022',
      MESSAGE = format('this report was already %s on %s',
                       lower(resolved.action::text), app.tenant_ts_text(resolved.created_at));
  END IF;
  IF rig.effective_to IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY022',
      MESSAGE = format('stale: the rig ended on %s', app.tenant_ts_text(rig.effective_to)),
      HINT    = 'dismiss the report; the coupling it describes is history';
  END IF;
  IF w_value IS NULL OR jsonb_typeof(w_value::jsonb) <> 'array' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY022',
      MESSAGE = 'the report carries no observed set; set the rig by hand';
  END IF;
  SELECT array_agg(e::uuid) INTO observed
    FROM jsonb_array_elements_text(w_value::jsonb) e;
  IF observed IS NULL OR cardinality(observed) = 0
     OR array_position(observed, NULL) IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY022',
      MESSAGE = 'the report carries no observed set; set the rig by hand';
  END IF;
  SELECT COALESCE(v.fleet_number, o.id::text) INTO outside
    FROM unnest(observed) o(id)
    LEFT JOIN app.vehicle v ON v.id = o.id
   WHERE NOT EXISTS (SELECT 1 FROM app.combination_member cm
                      WHERE cm.combination_id = rig.id AND cm.vehicle_id = o.id)
   LIMIT 1;
  IF outside IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY022',
      MESSAGE = format('the report names %s, which is not in the offered rig; set the rig by hand', outside);
  END IF;
  IF NOT (rig.motive_vehicle_id = ANY(observed)) THEN
    SELECT v.fleet_number INTO motive_fn FROM app.vehicle v WHERE v.id = rig.motive_vehicle_id;
    RAISE EXCEPTION USING ERRCODE = 'TY022',
      MESSAGE = format('the report does not name %s, the rig''s motive unit; set the rig by hand', motive_fn);
  END IF;

  -- A phone's clock is not trusted, so its instant is held between the rig's own start
  -- and the time the server received the inspection.
  observed_at := greatest(rig.effective_from, least(i_started, i_received));

  PERFORM app.end_combination_at(rig.id, observed_at);
  SELECT jsonb_agg(jsonb_build_object('vehicle_id', cm.vehicle_id, 'descriptor', cm.descriptor)
                   ORDER BY cm.sequence)
    INTO towed
    FROM app.combination_member cm
   WHERE cm.combination_id = rig.id
     AND cm.vehicle_id = ANY(observed)
     AND cm.vehicle_id <> rig.motive_vehicle_id;
  IF towed IS NOT NULL THEN
    new_rig := app.create_combination_at(rig.motive_vehicle_id, towed, observed_at);
  END IF;

  INSERT INTO app.composition_observation
    (tenant_id, warning_id, combination_id, action, resulting_combination_id, note)
  VALUES (app.current_tenant_id(), p_warning, rig.id, 'APPLIED', new_rig, NULLIF(btrim(p_note), ''));
  RETURN new_rig;
END $function$;

REVOKE ALL ON FUNCTION app.apply_composition_observation FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.apply_composition_observation TO app_rw;

CREATE OR REPLACE FUNCTION app.apply_receipt_list_price(p_receipt uuid)
 RETURNS TABLE(priced integer, left_fleet integer)
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  rc  app.tyre_receipt;
  est numeric;
  t   record;
BEGIN
  SELECT * INTO rc FROM app.tyre_receipt r
   WHERE r.id = p_receipt AND r.tenant_id = app.current_tenant_id()
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such receipt in this fleet';
  END IF;
  IF rc.price_state <> 'UNPRICED' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY026',
      MESSAGE = 'only an unpriced receipt takes the list price';
  END IF;
  SELECT e.typical_price INTO est
    FROM app.price_list_estimate(rc.size_id, rc.brand_id, rc.received_date) e;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY026',
      MESSAGE = format('no price list entry for this size and brand was in force on %s, the day these tyres were received; record the invoice price instead',
                       rc.received_date);
  END IF;

  priced := 0;
  left_fleet := 0;
  FOR t IN SELECT x.id, x.display_code, x.state, x.retread_count, x.new_tread_mm, x.rand_per_mm
             FROM app.tyre x
            WHERE x.tenant_id = app.current_tenant_id() AND x.receipt_id = rc.id
            ORDER BY x.display_code
              FOR UPDATE LOOP
    IF t.state IN ('SCRAPPED', 'SOLD', 'LOST') THEN
      left_fleet := left_fleet + 1;
      CONTINUE;
    END IF;
    UPDATE app.tyre
       SET purchase_price = est, cost_source = 'PRICE_LIST_ESTIMATE',
           rand_per_mm = app.costed_rand_per_mm(t.retread_count, t.new_tread_mm, t.rand_per_mm, est,
                                                format('tyre %s', t.display_code))
     WHERE id = t.id AND tenant_id = app.current_tenant_id();
    priced := priced + 1;
  END LOOP;

  UPDATE app.tyre_receipt SET price_state = 'ESTIMATED'
   WHERE id = rc.id AND tenant_id = app.current_tenant_id();
  RETURN NEXT;
END $function$;

CREATE OR REPLACE FUNCTION app.audit_row_change()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  old_row jsonb := to_jsonb(OLD);
  new_row jsonb := to_jsonb(NEW);
  audited jsonb := COALESCE(new_row, old_row);
  entity_column text := COALESCE(TG_ARGV[0], 'id');
  row_tenant uuid;
  entity uuid;
  actor uuid;
  addr inet;
  sess text;
  failed_key text;
BEGIN
  IF NOT (audited ? 'tenant_id') THEN
    RAISE EXCEPTION 'app.audit_row_change: %.% has no tenant_id column',
      TG_TABLE_SCHEMA, TG_TABLE_NAME;
  END IF;
  IF audited ->> entity_column IS NULL THEN
    RAISE EXCEPTION 'app.audit_row_change: %.% row has no value in %, the column its entries are filed under',
      TG_TABLE_SCHEMA, TG_TABLE_NAME, entity_column;
  END IF;
  IF TG_OP = 'UPDATE'
     AND (old_row - 'updated_at' - 'updated_by')
         IS NOT DISTINCT FROM (new_row - 'updated_at' - 'updated_by') THEN
    RETURN NULL;
  END IF;
  row_tenant := (audited ->> 'tenant_id')::uuid;
  entity := (audited ->> entity_column)::uuid;
  actor := app.current_actor_id();
  addr := app.current_source_ip();
  sess := app.current_session_id();
  IF TG_OP = 'DELETE' THEN
    BEGIN
      INSERT INTO app.audit_log (tenant_id, actor_id, action, entity_type, entity_id,
                                 before, after, source_ip, session_id)
      VALUES (row_tenant, actor, TG_OP, TG_TABLE_NAME, entity, old_row, new_row, addr, sess);
    EXCEPTION WHEN foreign_key_violation THEN
      GET STACKED DIAGNOSTICS failed_key = CONSTRAINT_NAME;
      IF failed_key IS DISTINCT FROM 'audit_log_tenant_id_fkey' THEN
        RAISE;
      END IF;
    END;
  ELSE
    INSERT INTO app.audit_log (tenant_id, actor_id, action, entity_type, entity_id,
                               before, after, source_ip, session_id)
    VALUES (row_tenant, actor, TG_OP, TG_TABLE_NAME, entity, old_row, new_row, addr, sess);
  END IF;
  RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION app.check_odometer_plausible()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  f record;
BEGIN
  UPDATE app.vehicle v SET current_odometer = v.current_odometer WHERE v.id = NEW.vehicle_id;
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
END $function$;

CREATE OR REPLACE FUNCTION app.combination_member_in_order()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE unit text; other text; starts timestamptz; ended timestamptz; left_at timestamptz;
BEGIN
  SELECT c.effective_from, c.effective_to INTO starts, ended FROM app.combination c WHERE c.id = NEW.combination_id;
  IF ended IS NOT NULL THEN
    RAISE EXCEPTION USING
      ERRCODE = 'TY017',
      MESSAGE = 'an ended rig''s members are never changed';
  END IF;
  SELECT v.fleet_number, mv.fleet_number, c.effective_to INTO unit, other, left_at
    FROM app.combination_member cm
    JOIN app.combination c  ON c.id = cm.combination_id
    JOIN app.vehicle v      ON v.id = cm.vehicle_id
    JOIN app.vehicle mv     ON mv.id = c.motive_vehicle_id
   WHERE cm.vehicle_id = NEW.vehicle_id
     AND c.id <> NEW.combination_id
     AND (c.effective_to IS NULL OR c.effective_to > starts)
   ORDER BY c.effective_to IS NULL DESC, c.effective_to DESC
   LIMIT 1;
  IF FOUND AND left_at IS NULL THEN
    RAISE EXCEPTION USING
      ERRCODE = 'TY017',
      MESSAGE = format('%s is in the rig headed by %s; end that rig first', unit, other);
  ELSIF FOUND THEN
    RAISE EXCEPTION USING
      ERRCODE = 'TY017',
      MESSAGE = format('%s left the rig headed by %s on %s; this rig cannot start before that',
                       unit, other, app.tenant_ts_text(left_at));
  END IF;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION app.configuration_is_not_backdated()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
BEGIN
  IF NEW.effective_from = '-infinity' THEN
    IF EXISTS (SELECT 1 FROM app.configuration c
                WHERE c.tenant_id = NEW.tenant_id AND c.key = NEW.key) THEN
      RAISE EXCEPTION USING ERRCODE = 'TY023',
        MESSAGE = 'this fleet already has a configuration row for this key; only a key''s first row may be dated -infinity, so date this one now or later';
    END IF;
  ELSIF NEW.effective_from < now() THEN
    RAISE EXCEPTION USING ERRCODE = 'TY023',
      MESSAGE = 'a configuration row is never dated before the transaction that writes it; date it now or later';
  END IF;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION app.costed_rand_per_mm(p_retread_count integer, p_new_tread_mm numeric, p_current_rate numeric, p_price numeric, p_subject text)
 RETURNS numeric
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  price numeric(12,2) := p_price;
  thr   numeric;
  rate  numeric;
BEGIN
  IF p_retread_count <> 0 THEN
    RETURN p_current_rate;
  END IF;
  thr := app.current_removal_threshold_mm();
  IF thr IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY013',
      MESSAGE = format('this fleet has no removal threshold configured, so %s''s cost cannot be rated; configure the removal threshold first, then record the cost',
                       p_subject);
  END IF;
  IF p_new_tread_mm IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY013',
      MESSAGE = format('%s has no new tread recorded, so its cost cannot be rated; leave it awaiting its cost until its new tread is recorded',
                       p_subject);
  END IF;
  IF p_new_tread_mm <= thr THEN
    RAISE EXCEPTION USING ERRCODE = 'TY013',
      MESSAGE = format('%s''s new tread of %s mm does not exceed the removal threshold of %s mm, so its cost cannot be rated; check the removal threshold configured',
                       p_subject, p_new_tread_mm, thr);
  END IF;
  rate := app.rand_per_mm(price, p_new_tread_mm, thr);
  IF NOT app.rate_fits_register(rate) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY013',
      MESSAGE = format('%s''s price of %s over %s mm of usable tread is a rate above what the register carries; check the price and the new tread recorded for it',
                       p_subject, price, p_new_tread_mm - thr);
  END IF;
  RETURN rate;
END $function$;

CREATE OR REPLACE FUNCTION app.create_combination_at(p_motive uuid, p_towed jsonb, p_at timestamp with time zone)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  veh      app.vehicle;
  rig      uuid;
  m        record;
  ids      uuid[];
  other    text;
BEGIN
  IF p_towed IS NULL OR jsonb_typeof(p_towed) <> 'array' OR jsonb_array_length(p_towed) = 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'TY017',
      MESSAGE = 'a rig has at least one towed unit; a unit on its own needs no rig';
  END IF;
  IF p_at IS NULL OR p_at > now() THEN
    RAISE EXCEPTION USING ERRCODE = 'TY017',
      MESSAGE = 'a rig is set as at today or earlier, never in the future';
  END IF;
  ids := ARRAY[p_motive] || ARRAY(SELECT (e ->> 'vehicle_id')::uuid FROM jsonb_array_elements(p_towed) e);
  IF p_motive IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY017', MESSAGE = 'a rig names its motive unit';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(ids) u WHERE u IS NULL) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY017',
      MESSAGE = 'every towed unit names a vehicle';
  END IF;
  IF (SELECT count(*) FROM unnest(ids) u) <> (SELECT count(DISTINCT u) FROM unnest(ids) u) THEN
    SELECT v.fleet_number INTO other FROM app.vehicle v
     WHERE v.id = (SELECT u FROM unnest(ids) u GROUP BY u HAVING count(*) > 1 LIMIT 1);
    RAISE EXCEPTION USING ERRCODE = 'TY017',
      MESSAGE = format('%s is named twice in this rig', COALESCE(other, 'a unit'));
  END IF;
  PERFORM 1 FROM app.vehicle v WHERE v.id = ANY(ids) ORDER BY v.id FOR UPDATE;
  FOR m IN
    SELECT u.id, u.ord, (u.ord = 1) AS is_motive,
           CASE WHEN u.ord = 1 THEN NULL
                ELSE (p_towed -> (u.ord - 2)::int ->> 'descriptor') END AS descriptor
      FROM unnest(ids) WITH ORDINALITY AS u(id, ord)
     ORDER BY u.ord
  LOOP
    SELECT * INTO veh FROM app.vehicle v WHERE v.id = m.id;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such unit in this fleet';
    END IF;
    IF m.is_motive AND veh.unit_kind = 'TRAILER' THEN
      RAISE EXCEPTION USING ERRCODE = 'TY017',
        MESSAGE = format('a rig is headed by a horse, rigid or light vehicle; %s is a trailer', veh.fleet_number);
    END IF;
    IF NOT m.is_motive AND veh.unit_kind <> 'TRAILER' THEN
      RAISE EXCEPTION USING ERRCODE = 'TY017',
        MESSAGE = format('only a trailer is towed; %s is a %s', veh.fleet_number, lower(veh.unit_kind::text));
    END IF;
    IF veh.status IN ('DISPOSED', 'INACTIVE') THEN
      RAISE EXCEPTION USING ERRCODE = 'TY017',
        MESSAGE = format('%s is %s; a retired unit is not coupled', veh.fleet_number, lower(veh.status::text));
    END IF;
    IF length(btrim(m.descriptor)) > 200 THEN
      RAISE EXCEPTION USING ERRCODE = 'TY017', MESSAGE = 'a descriptor is at most 200 characters';
    END IF;
  END LOOP;

  INSERT INTO app.combination (tenant_id, motive_vehicle_id, effective_from, created_by)
  VALUES (app.current_tenant_id(), p_motive, p_at, app.current_actor_id())
  RETURNING id INTO rig;

  FOR m IN
    SELECT u.id, u.ord,
           CASE WHEN u.ord = 1 THEN NULL
                ELSE NULLIF(btrim(p_towed -> (u.ord - 2)::int ->> 'descriptor'), '') END AS descriptor
      FROM unnest(ids) WITH ORDINALITY AS u(id, ord)
     ORDER BY u.ord
  LOOP
    INSERT INTO app.combination_member (tenant_id, combination_id, vehicle_id, sequence, descriptor, created_by)
    VALUES (app.current_tenant_id(), rig, m.id, m.ord, m.descriptor, app.current_actor_id());
  END LOOP;
  RETURN rig;
END $function$;

REVOKE ALL ON FUNCTION app.create_combination_at FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.create_combination_at TO app_rw, app_writer;

CREATE OR REPLACE FUNCTION app.create_inspection_task(p_vehicle uuid, p_due_on date DEFAULT NULL::date, p_nominee uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  v_tenant uuid := app.current_tenant_id();
  veh      app.vehicle;
  tz       text;
  today    date;
  due_on   date;
  due_at   timestamptz;
  task     uuid;
BEGIN
  SELECT * INTO veh FROM app.vehicle v WHERE v.tenant_id = v_tenant AND v.id = p_vehicle;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such unit in this fleet';
  END IF;
  IF veh.status IN ('DISPOSED', 'INACTIVE') THEN
    RAISE EXCEPTION USING ERRCODE = 'TY018',
      MESSAGE = format('%s is %s; a retired unit is not inspected', veh.fleet_number, lower(veh.status::text));
  END IF;

  SELECT t.timezone INTO tz FROM app.tenant t WHERE t.id = v_tenant;
  today  := app.tenant_today(tz);
  due_on := COALESCE(p_due_on, today);
  IF due_on < today THEN
    RAISE EXCEPTION USING ERRCODE = 'TY018',
      MESSAGE = 'a task is due today or later, never in the past';
  END IF;
  due_at := app.tenant_day_end(tz, due_on);

  INSERT INTO app.inspection_task (tenant_id, vehicle_id, due_at, requested_by, state, created_by)
  VALUES (v_tenant, p_vehicle, due_at, app.current_actor_id(), 'OPEN', app.current_actor_id())
  RETURNING id INTO task;
  IF p_nominee IS NOT NULL THEN
    PERFORM app.nominate_for_task(task, p_nominee);
  END IF;
  RETURN task;
END $function$;

CREATE OR REPLACE FUNCTION app.current_session_id()
 RETURNS text
 LANGUAGE sql
 STABLE
AS $function$
  SELECT nullif(current_setting('app.session_id', true), '')
$function$;

GRANT EXECUTE ON FUNCTION app.current_session_id TO app_rw;

CREATE OR REPLACE FUNCTION app.dismiss_composition_observation(p_warning uuid, p_note text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  w_code   text;
  w_source app.warning_source;
  i_state  app.inspection_state;
  rig      app.combination;
  resolved app.composition_observation;
BEGIN
  IF p_note IS NULL OR btrim(p_note) = '' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY022',
      MESSAGE = 'a dismissal carries a reason',
      HINT    = 'say why the driver''s report is not being applied';
  END IF;
  SELECT w.warning_code, w.source, i.state INTO w_code, w_source, i_state
    FROM app.inspection_warning w
    JOIN app.inspection i ON i.id = w.inspection_id
   WHERE w.id = p_warning;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such observation in this fleet';
  END IF;
  IF w_code IS DISTINCT FROM 'FR-INS-063' OR w_source IS DISTINCT FROM 'SERVER' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY022',
      MESSAGE = 'this warning is not a composition report';
  END IF;
  IF i_state = 'VOIDED' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY022',
      MESSAGE = 'the inspection was voided; nothing to apply',
      HINT    = 'a voided capture is not evidence of a coupling (FR-INS-012)';
  END IF;

  SELECT c.* INTO rig
    FROM app.combination c
    JOIN app.inspection i ON i.combination_id = c.id
   WHERE i.id = (SELECT w.inspection_id FROM app.inspection_warning w WHERE w.id = p_warning)
     FOR UPDATE OF c;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY022',
      MESSAGE = 'the report names no rig; set the rig by hand';
  END IF;

  SELECT o.* INTO resolved FROM app.composition_observation o
   WHERE o.warning_id = p_warning;
  IF FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY022',
      MESSAGE = format('this report was already %s on %s',
                       lower(resolved.action::text), app.tenant_ts_text(resolved.created_at));
  END IF;

  INSERT INTO app.composition_observation
    (tenant_id, warning_id, combination_id, action, note)
  VALUES (app.current_tenant_id(), p_warning, rig.id, 'DISMISSED', btrim(p_note));
END $function$;

REVOKE ALL ON FUNCTION app.dismiss_composition_observation FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.dismiss_composition_observation TO app_rw;

CREATE OR REPLACE FUNCTION app.disposals_allowed(p_state app.tyre_state)
 RETURNS app.tyre_state[]
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT CASE p_state WHEN 'REMOVED'  THEN '{SCRAPPED,SOLD,LOST}'
                      WHEN 'IN_STOCK' THEN '{SCRAPPED,LOST}'
                      ELSE '{}' END::app.tyre_state[]
$function$;

CREATE OR REPLACE FUNCTION app.dispatch_tyre(p_tyre uuid, p_destination app.tyre_state, p_depot uuid, p_sent_on date DEFAULT NULL::date)
 RETURNS TABLE(retread_job_id uuid)
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  tz    text;
  ty    app.tyre;
  dep   app.depot;
  want  app.depot_type;
  sent    date;
  stamp   timestamptz;
  cap     int;
  job     uuid;
BEGIN
  IF p_destination NOT IN ('AT_RETREADER', 'AT_BREAKDOWN_SUPPLIER') THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012',
      MESSAGE = 'a dispatch is to the retreader or to the breakdown supplier';
  END IF;
  SELECT t.timezone INTO tz FROM app.tenant t WHERE t.id = app.current_tenant_id();
  SELECT * INTO ty FROM app.tyre t WHERE t.id = p_tyre FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such tyre in this fleet';
  END IF;
  IF ty.state <> 'REMOVED' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012',
      MESSAGE = format('this tyre is %s; a dispatch is from REMOVED only', ty.state);
  END IF;

  want := CASE WHEN p_destination = 'AT_RETREADER' THEN 'RETREADER' ELSE 'BREAKDOWN_SUPPLIER' END;
  SELECT * INTO dep FROM app.depot d WHERE d.id = p_depot;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY014', MESSAGE = 'no such depot in this fleet';
  END IF;
  IF dep.type <> want OR NOT dep.active THEN
    RAISE EXCEPTION USING ERRCODE = 'TY014',
      MESSAGE = format('%s is not an active %s', dep.name, want);
  END IF;
  sent := COALESCE(p_sent_on, app.tenant_today(tz));
  IF sent > app.tenant_today(tz) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY014',
      MESSAGE = 'a casing is sent on or before today, never on a future date';
  END IF;
  stamp := app.place_movement(p_sent_on, ARRAY[p_tyre]);

  IF p_destination = 'AT_RETREADER' THEN
    cap := (app.threshold_policy_in_force(app.current_tenant_id(), NULL, NULL)).max_retreads;
    IF cap IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'TY015',
        MESSAGE = 'no retread policy is configured for this fleet',
        HINT    = 'set max_retreads on the fleet-wide threshold policy (FR-CFG-044)';
    END IF;
    IF ty.retread_count >= cap THEN
      RAISE EXCEPTION USING ERRCODE = 'TY015',
        MESSAGE = format('this casing has been retreaded %s time(s), at a cap of %s; at its cap it is a purchase, not a retread candidate',
                         ty.retread_count, cap);
    END IF;
    INSERT INTO app.retread_job (tenant_id, tyre_id, retreader_depot_id, sent_at)
    VALUES (app.current_tenant_id(), p_tyre, p_depot, sent)
    RETURNING id INTO job;
  END IF;

  UPDATE app.tyre t SET state = p_destination, current_depot_id = p_depot WHERE t.id = p_tyre;
  INSERT INTO app.tyre_event (tenant_id, tyre_id, type, occurred_at,
                              from_state, to_state, payload)
  VALUES (app.current_tenant_id(), p_tyre,
          CASE WHEN p_destination = 'AT_RETREADER'
               THEN 'SENT_FOR_RETREAD' ELSE 'SENT_TO_BREAKDOWN_SUPPLIER' END,
          stamp, ty.state, p_destination,
          jsonb_build_object('depot_id', p_depot, 'retread_job_id', job));

  retread_job_id := job;
  RETURN NEXT;
END $function$;

CREATE OR REPLACE FUNCTION app.dispose_tyre(p_tyre uuid, p_disposal app.tyre_state, p_reason text, p_proceeds numeric, p_occurred timestamp with time zone DEFAULT now())
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  cur     app.tyre_state;
  last_at timestamptz;
  why     text := NULLIF(btrim(COALESCE(p_reason,'')), '');
  paid    numeric(12,2);
BEGIN
  IF p_disposal NOT IN ('SCRAPPED','SOLD','LOST') THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012',
      MESSAGE = 'a disposal is SCRAPPED, SOLD or LOST';
  END IF;
  SELECT state INTO cur FROM app.tyre WHERE id = p_tyre FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such tyre in this fleet';
  END IF;
  IF p_disposal <> ALL (app.disposals_allowed(cur)) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012',
      MESSAGE = CASE p_disposal
                  WHEN 'SOLD' THEN format('a tyre is sold from REMOVED only; this one is %s', cur)
                  ELSE format('this tyre is %s; close its fitment or log its retread return first', cur) END;
  END IF;
  IF p_disposal = 'SCRAPPED' AND why IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'a scrap records its reason';
  END IF;
  IF p_disposal = 'SOLD' AND p_proceeds IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'a sale records its proceeds';
  END IF;
  IF p_disposal <> 'SOLD' AND p_proceeds IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'only a sale carries proceeds';
  END IF;
  IF p_proceeds < 0 OR p_proceeds > 9999999999.99 THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012',
      MESSAGE = 'the proceeds of a sale are an amount from 0 to 9999999999.99';
  END IF;
  paid := p_proceeds;
  IF p_occurred > now() THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012',
      MESSAGE = 'a disposal is recorded as at now or earlier, never in the future';
  END IF;
  SELECT max(e.occurred_at) INTO last_at
    FROM app.tyre_event e WHERE e.tyre_id = p_tyre AND e.to_state IS NOT NULL;
  IF last_at IS NOT NULL AND p_occurred < last_at THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012',
      MESSAGE = format('this tyre''s last recorded movement is %s; a disposal cannot predate it',
                       app.tenant_ts_text(last_at));
  END IF;

  INSERT INTO app.tyre_event (tenant_id, tyre_id, type, occurred_at,
                              from_state, to_state, reason, proceeds)
  VALUES (app.current_tenant_id(), p_tyre, p_disposal::text, p_occurred,
          cur, p_disposal, why, paid);
  UPDATE app.tyre SET state = p_disposal WHERE id = p_tyre;
END $function$;

CREATE OR REPLACE FUNCTION app.end_combination_at(p_combination uuid, p_at timestamp with time zone)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE c app.combination;
BEGIN
  SELECT * INTO c FROM app.combination x WHERE x.id = p_combination FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such rig in this fleet';
  END IF;
  IF c.effective_to IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY017',
      MESSAGE = format('this rig ended on %s', app.tenant_ts_text(c.effective_to));
  END IF;
  -- NULL means a day the tenant has not reached.
  IF p_at IS NULL OR p_at > now() THEN
    RAISE EXCEPTION USING ERRCODE = 'TY017',
      MESSAGE = 'a rig is ended as at today or earlier, never in the future';
  END IF;
  IF p_at < c.effective_from THEN
    RAISE EXCEPTION USING ERRCODE = 'TY017',
      MESSAGE = format('this rig started on %s; it cannot end before that',
                       app.tenant_ts_text(c.effective_from));
  END IF;
  UPDATE app.combination SET effective_to = p_at WHERE id = p_combination;
END $function$;

REVOKE ALL ON FUNCTION app.end_combination_at FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.end_combination_at TO app_rw, app_writer;

CREATE OR REPLACE FUNCTION app.estate_valuation(p_as_at date, p_level text DEFAULT NULL::text, p_depot uuid DEFAULT NULL::uuid, p_own_depots boolean DEFAULT false)
 RETURNS TABLE(tenant_id uuid, level text, key_name text, location_class text, tyre_count bigint, actual_count bigint, estimated_count bigint, unvalued_count bigint, casing_unvalued_count bigint, tread_value numeric, casing_value numeric, total_value numeric, casing_actual_count bigint, casing_estimated_count bigint, casing_audit_count bigint)
 LANGUAGE sql
 STABLE
AS $function$
  SELECT e.*
    FROM (
      SELECT app.current_tenant_id() AS tenant_id,
             CASE WHEN GROUPING(t.fleet_number) = 0 THEN 'VEHICLE'
                  WHEN GROUPING(t.depot_name) = 0 THEN 'DEPOT'
                  WHEN GROUPING(t.size_name) = 0 THEN 'SIZE'
                  WHEN GROUPING(t.brand_name) = 0 THEN 'BRAND'
                  WHEN GROUPING(t.pattern_name) = 0 THEN 'PATTERN'
                  WHEN GROUPING(v.operating_group_id) = 0 THEN 'OPERATING_GROUP'
                  ELSE 'TENANT' END AS level,
             COALESCE(t.fleet_number, t.depot_name, t.size_name, t.brand_name, t.pattern_name, g.name),
             CASE WHEN GROUPING(t.state) = 1 THEN 'ALL' ELSE t.state::text END,
             count(*),
             count(*) FILTER (WHERE t.valuation_basis = 'ACTUAL'),
             count(*) FILTER (WHERE t.valuation_basis = 'ESTIMATED'),
             count(*) FILTER (WHERE t.tread_value IS NULL),
             count(*) FILTER (WHERE t.casing_value IS NULL),
             sum(t.tread_value),
             sum(t.casing_value),
             CASE WHEN sum(t.tread_value) IS NOT NULL OR sum(t.casing_value) IS NOT NULL
                  THEN COALESCE(sum(t.tread_value), 0) + COALESCE(sum(t.casing_value), 0) END,
             count(*) FILTER (WHERE t.casing_basis = 'ACTUAL'),
             count(*) FILTER (WHERE t.casing_basis = 'ESTIMATED'),
             count(*) FILTER (WHERE t.casing_basis = 'AUDIT')
        FROM app.tyre_valuation_asof(p_as_at) t
        LEFT JOIN app.vehicle v         ON v.tenant_id = t.tenant_id AND v.id = t.vehicle_id
        LEFT JOIN app.operating_group g ON g.tenant_id = v.tenant_id AND g.id = v.operating_group_id
       WHERE t.tenant_id = app.current_tenant_id()
         AND t.state NOT IN ('SCRAPPED', 'LOST', 'SOLD')
         AND (p_depot IS NULL OR t.depot_id = p_depot)
         AND (NOT p_own_depots OR t.depot_id IN (SELECT a.depot_id FROM app.v_actor_depot a))
       GROUP BY GROUPING SETS ((t.fleet_number), (t.depot_name), (t.size_name), (t.brand_name), (t.pattern_name),
                               (v.operating_group_id, g.name), ()),
                ROLLUP(t.state)
      HAVING app.current_tenant_id() IS NOT NULL) e
   WHERE p_level IS NULL OR e.level = p_level
$function$;

CREATE OR REPLACE FUNCTION app.fit_tyre(p_tyre uuid, p_vehicle uuid, p_position uuid, p_tread_mm numeric, p_mount_orientation app.mount_orientation, p_odometer bigint DEFAULT NULL::bigint, p_occurred_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_reason text DEFAULT NULL::text, p_occurred_on date DEFAULT NULL::date)
 RETURNS TABLE(fitment_id uuid, warnings jsonb)
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  stamp     timestamptz;
  ty        app.tyre;
  veh       app.vehicle;
  pos       app.position;
  warn      jsonb := '[]'::jsonb;
  permitted boolean;
  band      numeric;
  mate      numeric;
  prior     boolean;
  new_fit   uuid;
  at_unit   text;
  at_pos    text;
BEGIN
  SELECT * INTO ty FROM app.tyre t WHERE t.id = p_tyre FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such tyre in this fleet';
  END IF;
  IF p_occurred_at IS NOT NULL AND p_occurred_on IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY014',
      MESSAGE = 'a movement names a day or an instant, not both';
  END IF;
  IF ty.state = 'FITTED' THEN
    SELECT v.fleet_number, p.code INTO at_unit, at_pos
      FROM app.fitment f
      JOIN app.vehicle v  ON v.id = f.vehicle_id
      JOIN app.position p ON p.id = f.position_id
     WHERE f.tyre_id = p_tyre AND f.removed_at IS NULL;
    RAISE EXCEPTION USING ERRCODE = 'TY012',
      MESSAGE = format('this tyre is FITTED on %s position %s; remove it before fitting it again',
                       at_unit, at_pos);
  END IF;
  IF ty.state <> 'IN_STOCK' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012',
      MESSAGE = format('this tyre is %s; a tyre is fitted from IN_STOCK only', ty.state),
      HINT    = 'return it to stock first (Appendix C, FR-FIT-003)';
  END IF;

  SELECT * INTO veh FROM app.vehicle v WHERE v.id = p_vehicle FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such unit in this fleet';
  END IF;
  IF veh.status = 'DISPOSED' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012',
      MESSAGE = 'this unit is disposed; nothing is fitted to it';
  END IF;
  SELECT * INTO pos FROM app.position p
   WHERE p.id = p_position AND p.configuration_id = veh.configuration_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY014', MESSAGE = 'no such position on this unit';
  END IF;
  IF p_tread_mm IS NULL OR p_tread_mm <= 0 OR p_tread_mm > app.max_tread_mm() THEN
    RAISE EXCEPTION USING ERRCODE = 'TY014',
      MESSAGE = format('a fitment records its tread in millimetres, above 0 and at most %s',
                       app.max_tread_mm());
  END IF;
  PERFORM app.lock_position_pairs(ARRAY[p_vehicle], ARRAY[p_position]);
  PERFORM 1 FROM app.fitment f
   WHERE f.vehicle_id = p_vehicle AND f.position_id = p_position AND f.removed_at IS NULL
     FOR UPDATE;
  IF p_occurred_on IS NULL THEN
    stamp := COALESCE(p_occurred_at, now());
    PERFORM app.fitment_instant_ok(p_tyre, stamp, p_reason);
  ELSE
    PERFORM app.backdate_reason_ok(p_occurred_on, p_reason);
    stamp := app.place_movement(p_occurred_on, ARRAY[p_tyre], ARRAY[p_vehicle], ARRAY[p_position]);
  END IF;
  PERFORM app.positions_free_at(stamp, ARRAY[p_vehicle], ARRAY[p_position]);
  IF ty.size_id IS NOT NULL AND pos.axle_number IS NOT NULL
     AND EXISTS (SELECT 1
                   FROM app.fitment f
                   JOIN app.position p ON p.id = f.position_id
                   JOIN app.tyre o     ON o.id = f.tyre_id
                  WHERE f.vehicle_id = p_vehicle AND f.removed_at IS NULL
                    AND p.axle_number = pos.axle_number
                    AND o.size_id IS NOT NULL AND o.size_id <> ty.size_id) THEN
    warn := warn || jsonb_build_object(
      'code', 'SIZE_DIFFERS_ON_AXLE',
      'message', format('another tyre on axle %s is a different size', pos.axle_number));
  END IF;
  IF ty.status = 'RETREAD' THEN
    permitted := (app.threshold_policy_in_force(app.current_tenant_id(), NULL,
                                                pos.axle_class)).retreads_permitted;
    IF permitted IS FALSE THEN
      warn := warn || jsonb_build_object(
        'code', 'RETREAD_ON_NON_PERMITTED_AXLE',
        'message', format('this fleet does not run retreads on %s axles', pos.axle_class));
    END IF;
  END IF;
  IF pos.slot IN ('INNER', 'OUTER') THEN
    SELECT (c.value #>> '{}')::numeric INTO band
      FROM app.configuration c
     WHERE c.tenant_id = app.current_tenant_id()
       AND c.key = 'dual_mate_warn_mm'
       AND c.effective_from <= now()
     ORDER BY c.effective_from DESC
     LIMIT 1;
    IF band IS NOT NULL THEN
      SELECT COALESCE(lr.governing_tread_mm,
                      CASE WHEN o.last_tread_at IS NULL OR o.last_tread_at <= stamp THEN o.last_tread_mm END) INTO mate
        FROM app.fitment f
        JOIN app.position p ON p.id = f.position_id
        JOIN app.tyre o     ON o.id = f.tyre_id
        LEFT JOIN LATERAL (
             SELECT r.governing_tread_mm
               FROM app.reading r
               JOIN app.inspection i ON i.id = r.inspection_id
              WHERE r.tyre_id = o.id
                AND i.state <> 'VOIDED'
                AND r.governing_tread_mm IS NOT NULL
                AND i.submitted_at <= stamp
              ORDER BY i.submitted_at DESC, i.received_at DESC, i.id
              LIMIT 1) lr ON true
       WHERE f.vehicle_id = p_vehicle AND f.removed_at IS NULL
         AND p.axle_number = pos.axle_number AND p.side = pos.side
         AND p.slot <> pos.slot AND p.slot IN ('INNER', 'OUTER');
      IF mate IS NOT NULL AND abs(mate - p_tread_mm) > band THEN
        warn := warn || jsonb_build_object(
          'code', 'DUAL_MATE_TREAD_GAP',
          'message', format('its dual mate reads %smm against this %smm, over the %smm this fleet allows',
                            mate, p_tread_mm, band));
      END IF;
    END IF;
  END IF;
  prior := EXISTS (SELECT 1 FROM app.fitment f WHERE f.tyre_id = p_tyre);
  INSERT INTO app.fitment (tenant_id, tyre_id, vehicle_id, position_id, fitted_at,
                           fitted_odometer, fitted_tread_mm, mount_orientation)
  VALUES (app.current_tenant_id(), p_tyre, p_vehicle, p_position, stamp,
          p_odometer, p_tread_mm, p_mount_orientation)
  RETURNING id INTO new_fit;
  UPDATE app.tyre t
     SET state            = 'FITTED',
         current_depot_id = NULL,
         (last_tread_mm, last_tread_at) =
           (SELECT n.mm, n.at FROM app.newer_tread(t.last_tread_mm, t.last_tread_at, p_tread_mm, stamp) n)
   WHERE t.id = p_tyre;
  INSERT INTO app.tyre_event (tenant_id, tyre_id, type, occurred_at,
                              from_state, to_state, reason, payload)
  VALUES (app.current_tenant_id(), p_tyre,
          CASE WHEN prior THEN 'REFITTED' ELSE 'FITTED' END,
          stamp, ty.state, 'FITTED',
          NULLIF(btrim(COALESCE(p_reason, '')), ''),
          jsonb_build_object('fitment_id', new_fit,
                             'position_code', pos.code,
                             'vehicle_id', p_vehicle));

  fitment_id := new_fit;
  warnings   := warn;
  RETURN NEXT;
END $function$;

CREATE OR REPLACE FUNCTION app.fitment_is_written_once()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
BEGIN
  IF OLD.removed_at IS NOT NULL THEN
    RAISE EXCEPTION USING
      ERRCODE = 'TY014',
      MESSAGE = 'a closed fitment cannot be changed',
      HINT    = 'record a compensating event instead (FR-FIT-015)';
  END IF;
  IF NEW.id                IS DISTINCT FROM OLD.id
  OR NEW.tyre_id           IS DISTINCT FROM OLD.tyre_id
  OR NEW.vehicle_id        IS DISTINCT FROM OLD.vehicle_id
  OR NEW.position_id       IS DISTINCT FROM OLD.position_id
  OR NEW.fitted_at         IS DISTINCT FROM OLD.fitted_at
  OR NEW.fitted_odometer   IS DISTINCT FROM OLD.fitted_odometer
  OR NEW.fitted_tread_mm   IS DISTINCT FROM OLD.fitted_tread_mm
  OR NEW.mount_orientation IS DISTINCT FROM OLD.mount_orientation
  OR NEW.tenant_id         IS DISTINCT FROM OLD.tenant_id
  OR NEW.created_at        IS DISTINCT FROM OLD.created_at
  OR NEW.created_by        IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION USING
      ERRCODE = 'TY014',
      MESSAGE = 'an open fitment can only be closed, never edited',
      HINT    = 'close it with a reason and fit it again; a tyre turned on its rim is removed and fitted again';
  END IF;
  IF NEW.removed_at IS NULL
  AND (NEW.removed_odometer IS DISTINCT FROM OLD.removed_odometer
    OR NEW.removed_tread_mm IS DISTINCT FROM OLD.removed_tread_mm
    OR NEW.removal_reason   IS DISTINCT FROM OLD.removal_reason
    OR NEW.distance_km      IS DISTINCT FROM OLD.distance_km
    OR NEW.distance_source  IS DISTINCT FROM OLD.distance_source) THEN
    RAISE EXCEPTION USING
      ERRCODE = 'TY014',
      MESSAGE = 'an open fitment can only be closed, never edited',
      HINT    = 'a removal tread, distance or reason is part of the closure; set removed_at in the same statement (FR-FIT-014)';
  END IF;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION app.import_csv_records(p_text text)
 RETURNS TABLE(line_no integer, fields text[], fault text)
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  doc   text := replace(ltrim(COALESCE(p_text, ''), chr(65279)), E'\r\n', E'\n');
  ch    text;
  state text := 'FIELD_START';
  buf   text[] := '{}';
  flds  text[] := '{}';
  ln    int := 1;
  start int := 1;
  flt   text;
BEGIN
  FOR ch IN SELECT s.c FROM string_to_table(doc, NULL) WITH ORDINALITY AS s(c, n) ORDER BY s.n LOOP
    IF ch = E'\n' AND state <> 'QUOTED' THEN
      flds := flds || array_to_string(buf, '');
      IF flt IS NOT NULL OR EXISTS (SELECT 1 FROM unnest(flds) f WHERE f <> '') THEN
        line_no := start; fields := flds; fault := flt;
        RETURN NEXT;
      END IF;
      ln := ln + 1; start := ln; state := 'FIELD_START'; buf := '{}'; flds := '{}'; flt := NULL;
    ELSIF state = 'FAULTY_LINE' THEN
      NULL;
    ELSIF state = 'QUOTED' THEN
      IF ch = '"' THEN
        state := 'QUOTE_IN_QUOTED';
      ELSE
        IF ch = E'\n' THEN ln := ln + 1; END IF;
        buf := buf || ch;
      END IF;
    ELSIF ch = ',' AND state <> 'QUOTED' THEN
      flds := flds || array_to_string(buf, '');
      buf := '{}'; state := 'FIELD_START';
    ELSIF state = 'FIELD_START' AND ch = '"' THEN
      state := 'QUOTED';
    ELSIF state = 'QUOTE_IN_QUOTED' AND ch = '"' THEN
      buf := buf || ch; state := 'QUOTED';
    ELSIF state = 'QUOTE_IN_QUOTED' THEN
      flt := 'a closing quote is followed by more of the value; put the whole value inside the quotes';
      state := 'FAULTY_LINE';
    ELSIF ch = '"' THEN
      flt := 'a value that does not start with a quote holds one; quote the whole value and double each quote inside it';
      state := 'FAULTY_LINE';
    ELSE
      buf := buf || ch; state := 'UNQUOTED';
    END IF;
  END LOOP;
  IF state = 'QUOTED' THEN
    flt := 'a quote opened on this line is never closed, so the rest of the file reads as one value';
  END IF;
  flds := flds || array_to_string(buf, '');
  IF flt IS NOT NULL OR EXISTS (SELECT 1 FROM unnest(flds) f WHERE f <> '') THEN
    line_no := start; fields := flds; fault := flt;
    RETURN NEXT;
  END IF;
END $function$;

REVOKE ALL ON FUNCTION app.import_csv_records FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.import_csv_records TO app_rw;

CREATE OR REPLACE VIEW app.v_active_tyre_pattern WITH (security_invoker = true) AS
SELECT p.tenant_id,
    p.id,
    p.brand_id,
    p.name,
    p.applies_to,
    p.platform_catalogue_id
   FROM app.tyre_pattern p
     LEFT JOIN app.tyre_brand b ON b.tenant_id = p.tenant_id AND b.id = p.brand_id
  WHERE p.active AND (p.brand_id IS NULL OR b.active);

CREATE OR REPLACE FUNCTION app.inflation_compliance(p_from date, p_to date)
 RETURNS TABLE(tenant_id uuid, band_ordinal integer, band_key text, reading_count bigint, tyre_count bigint, pct_of_classified numeric, cold_count bigint, hot_count bigint, unknown_count bigint, total_readings bigint, total_tyres bigint, unclassified_count bigint)
 LANGUAGE sql
 STABLE
AS $function$
  WITH bound AS (SELECT (p_from::timestamp AT TIME ZONE 'UTC') AS fs,
                        (p_to::timestamp   AT TIME ZONE 'UTC') AS ts,
                        app.current_tenant_id() AS tid),
  readings AS (
    SELECT r.tyre_id,
           r.pressure_temperature,
           CASE WHEN (tgt.p).target_kpa > 0 AND r.pressure_kpa IS NOT NULL
                THEN r.pressure_kpa * 100.0 / (tgt.p).target_kpa END AS pct,
           (tgt.p).warn_under_pct, (tgt.p).critical_under_pct,
           (tgt.p).warn_over_pct, (tgt.p).critical_over_pct
      FROM app.reading r
      JOIN app.inspection i ON i.id = r.inspection_id
      JOIN app.position pos ON pos.id = r.position_id
      LEFT JOIN app.tyre t ON t.id = r.tyre_id
      CROSS JOIN bound b
      CROSS JOIN LATERAL (
           SELECT app.target_pressure_for(r.tenant_id, t.size_id, pos.axle_class, b.ts) AS p
            OFFSET 0) tgt
     WHERE i.state <> 'VOIDED'
       AND r.tenant_id = b.tid
       AND i.submitted_at >= b.fs
       AND i.submitted_at <  b.ts),
  banded AS (
    SELECT *,
           CASE WHEN pct IS NULL THEN NULL
                WHEN pct < 100 - critical_under_pct THEN 1
                WHEN pct < 100 - warn_under_pct     THEN 2
                WHEN pct < 100 + warn_over_pct      THEN 3
                WHEN pct < 100 + critical_over_pct  THEN 4
                ELSE 5 END AS ordinal
      FROM readings),
  totals AS (
    SELECT count(*) FILTER (WHERE pct IS NOT NULL)                AS total_readings,
           count(DISTINCT tyre_id) FILTER (WHERE pct IS NOT NULL) AS total_tyres,
           count(*) FILTER (WHERE pct IS NULL)                    AS unclassified
      FROM banded)
  SELECT b.tid,
         bands.ordinal,
         bands.key,
         count(bd.ordinal),
         count(DISTINCT bd.tyre_id),
         CASE WHEN t.total_readings > 0
              THEN round(count(bd.ordinal) * 100.0 / t.total_readings, 2) END,
         count(*) FILTER (WHERE bd.pressure_temperature = 'COLD'),
         count(*) FILTER (WHERE bd.pressure_temperature = 'HOT'),
         count(*) FILTER (WHERE bd.pressure_temperature = 'UNKNOWN'),
         t.total_readings,
         t.total_tyres,
         t.unclassified
    FROM bound b
    CROSS JOIN (VALUES (1,'dangerously_under'),(2,'under'),(3,'correct'),
                       (4,'over'),(5,'dangerously_over')) AS bands(ordinal, key)
    CROSS JOIN totals t
    LEFT JOIN banded bd ON bd.ordinal = bands.ordinal
   WHERE b.tid IS NOT NULL
   GROUP BY b.tid, bands.ordinal, bands.key,
            t.total_readings, t.total_tyres, t.unclassified
$function$;

CREATE OR REPLACE FUNCTION app.log_retread_return(p_job uuid, p_returned_on date, p_casing_accepted boolean, p_report_reference text, p_retread_cost numeric DEFAULT NULL::numeric, p_post_tread_mm numeric DEFAULT NULL::numeric, p_casing_value numeric DEFAULT NULL::numeric, p_new_pattern_id uuid DEFAULT NULL::uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  job     app.retread_job;
  ty      app.tyre;
  stamp   timestamptz;
  pol     app.threshold_policy;
  thr     numeric;
  cap     int;
  cost    numeric(12,2);
  tread   numeric(4,1);
  cval    numeric(12,2);
  rate    numeric;
  pt_use  text;
BEGIN
  SELECT * INTO job FROM app.retread_job j
   WHERE j.id = p_job AND j.tenant_id = app.current_tenant_id() AND j.returned_at IS NULL
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012',
      MESSAGE = 'no such open retread job in this fleet';
  END IF;
  SELECT * INTO ty FROM app.tyre t
   WHERE t.id = job.tyre_id AND t.tenant_id = app.current_tenant_id() FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such tyre in this fleet';
  END IF;
  IF ty.state <> 'AT_RETREADER' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012',
      MESSAGE = format('this tyre is %s; a retread return is logged against a casing at the retreader', ty.state);
  END IF;

  IF p_returned_on IS NULL OR p_returned_on < job.sent_at THEN
    RAISE EXCEPTION USING ERRCODE = 'TY014',
      MESSAGE = format('a casing returns on or after the day it was sent (%s)', job.sent_at);
  END IF;
  IF p_returned_on > app.tenant_today((SELECT t.timezone FROM app.tenant t WHERE t.id = app.current_tenant_id())) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY014',
      MESSAGE = 'a casing returns on or before today, never on a future date';
  END IF;
  stamp := app.place_movement(p_returned_on, ARRAY[ty.id]);
  IF p_casing_accepted IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY014',
      MESSAGE = 'a return records whether the retreader accepted the casing';
  END IF;
  IF abs(p_casing_value) > 9999999999.99 THEN
    RAISE EXCEPTION USING ERRCODE = 'TY014',
      MESSAGE = 'a casing value is an amount of at most 9999999999.99';
  END IF;
  cval := p_casing_value;

  IF p_casing_accepted THEN
    IF p_retread_cost IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'TY014',
        MESSAGE = 'a retread return records what the retread cost';
    END IF;
    IF p_post_tread_mm IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'TY014',
        MESSAGE = 'a retread return records the tread the casing came back on';
    END IF;
    IF cval IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'TY014',
        MESSAGE = 'a retread return records the casing value the retreader put on it';
    END IF;
    IF p_post_tread_mm <= 0 OR p_post_tread_mm > app.max_tread_mm() THEN
      RAISE EXCEPTION USING ERRCODE = 'TY014',
        MESSAGE = format('a retread return records its tread in millimetres, above 0 and at most %s',
                         app.max_tread_mm());
    END IF;
    IF p_retread_cost < 0 OR p_retread_cost > 9999999999.99 THEN
      RAISE EXCEPTION USING ERRCODE = 'TY014',
        MESSAGE = 'a retread cost is a non-negative amount of at most 9999999999.99';
    END IF;
    cost  := p_retread_cost;
    tread := p_post_tread_mm;
    IF cval <= 0 THEN
      RAISE EXCEPTION USING ERRCODE = 'TY014',
        MESSAGE = 'an accepted casing carries a value above zero; a zero belongs to a rejection';
    END IF;
    pol := app.threshold_policy_in_force_at(app.current_tenant_id(), NULL, NULL, stamp);
    thr := pol.retread_threshold_mm;
    IF thr IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'TY014',
        MESSAGE = format('no removal threshold is configured for this fleet on %s', p_returned_on),
        HINT    = 'this return predates the first fleet-wide threshold policy row and cannot be priced (FR-CFG-051)';
    END IF;
    IF tread <= thr THEN
      RAISE EXCEPTION USING ERRCODE = 'TY014',
        MESSAGE = format('post-retread tread must exceed the removal threshold of %s mm', thr);
    END IF;
    rate := app.rand_per_mm(cost, tread, thr);
    IF NOT app.rate_fits_register(rate) THEN
      RAISE EXCEPTION USING ERRCODE = 'TY014',
        MESSAGE = format('a retread cost of %s over %s mm of usable tread is a rate above what the register carries',
                         cost, tread - thr);
    END IF;
    cap := pol.max_retreads;
    IF ty.retread_count >= cap THEN
      RAISE EXCEPTION USING ERRCODE = 'TY015',
        MESSAGE = format('this casing has been retreaded %s time(s), at a cap of %s; at its cap it is a purchase, not a retread candidate',
                         ty.retread_count, cap);
    END IF;
    IF p_new_pattern_id IS NOT NULL THEN
      SELECT p.applies_to INTO pt_use FROM app.v_active_tyre_pattern p
       WHERE p.id = p_new_pattern_id AND p.tenant_id = app.current_tenant_id();
      IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'TY014',
          MESSAGE = 'that pattern is not in this fleet''s active catalogue; choose another, or ask an administrator to add it';
      END IF;
      IF pt_use NOT IN ('RETREAD', 'BOTH') THEN
        RAISE EXCEPTION USING ERRCODE = 'TY014',
          MESSAGE = 'that pattern is for new tyres only; a retreaded casing comes back on a retread pattern';
      END IF;
    ELSIF NOT EXISTS (SELECT 1 FROM app.v_active_tyre_pattern p
                       WHERE p.id = ty.pattern_id AND p.tenant_id = app.current_tenant_id()
                         AND p.applies_to IN ('RETREAD', 'BOTH')) THEN
      IF EXISTS (SELECT 1 FROM app.v_active_tyre_pattern p
                  WHERE p.tenant_id = app.current_tenant_id() AND p.applies_to IN ('RETREAD', 'BOTH')) THEN
        RAISE EXCEPTION USING ERRCODE = 'TY014',
          MESSAGE = 'choose the retread pattern this casing came back on; the pattern it went out on is not an active retread pattern';
      END IF;
      RAISE EXCEPTION USING ERRCODE = 'TY014',
        MESSAGE = 'this fleet has no retread pattern in its catalogue; ask an administrator to add the retreader''s patterns, then log the return';
    END IF;
    UPDATE app.tyre t
       SET retread_count    = t.retread_count + 1,
           status           = 'RETREAD',
           new_tread_mm     = tread,
           pattern_id       = COALESCE(p_new_pattern_id, t.pattern_id),
           rand_per_mm      = rate,
           state            = 'IN_STOCK',
           current_depot_id = NULL,
           (last_tread_mm, last_tread_at) =
             (SELECT n.mm, n.at FROM app.newer_tread(t.last_tread_mm, t.last_tread_at, tread, stamp) n)
     WHERE t.id = ty.id AND t.tenant_id = app.current_tenant_id();
    INSERT INTO app.casing_valuation (tenant_id, tyre_id, value, source,
                                      retread_job_id, effective_from)
    VALUES (app.current_tenant_id(), ty.id, cval, 'RETREADER',
            p_job, p_returned_on);
    INSERT INTO app.tyre_event (tenant_id, tyre_id, type, occurred_at,
                                from_state, to_state, payload)
    VALUES (app.current_tenant_id(), ty.id, 'RETURNED', stamp,
            'AT_RETREADER', 'IN_STOCK',
            jsonb_build_object('retread_job_id', p_job,
                               'retread_count', ty.retread_count + 1,
                               'pattern_id', COALESCE(p_new_pattern_id, ty.pattern_id),
                               'previous_pattern_id', ty.pattern_id));
  ELSE
    IF p_retread_cost IS NOT NULL OR COALESCE(cval, 0) <> 0 THEN
      RAISE EXCEPTION USING ERRCODE = 'TY014',
        MESSAGE = 'a rejected casing carries no retread cost and no casing value';
    END IF;
    UPDATE app.tyre t SET state = 'SCRAPPED' WHERE t.id = ty.id AND t.tenant_id = app.current_tenant_id();
    INSERT INTO app.casing_valuation (tenant_id, tyre_id, value, source,
                                      retread_job_id, effective_from)
    VALUES (app.current_tenant_id(), ty.id, 0, 'RETREADER', p_job, p_returned_on);
    INSERT INTO app.tyre_event (tenant_id, tyre_id, type, occurred_at,
                                from_state, to_state, reason, payload)
    VALUES (app.current_tenant_id(), ty.id, 'SCRAPPED', stamp,
            'AT_RETREADER', 'SCRAPPED', 'casing rejected by retreader',
            jsonb_build_object('retread_job_id', p_job));
  END IF;
  UPDATE app.retread_job j
     SET returned_at      = p_returned_on,
         casing_accepted  = p_casing_accepted,
         report_reference = p_report_reference,
         retread_cost     = cost,
         post_tread_mm    = CASE WHEN p_casing_accepted THEN tread END,
         casing_value     = CASE WHEN p_casing_accepted THEN cval ELSE 0 END,
         new_pattern_id   = CASE WHEN p_casing_accepted THEN p_new_pattern_id END
   WHERE j.id = p_job AND j.tenant_id = app.current_tenant_id();
END $function$;

CREATE OR REPLACE FUNCTION app.newer_tread(p_held_mm numeric, p_held_at timestamp with time zone, p_mm numeric, p_at timestamp with time zone)
 RETURNS TABLE(mm numeric, at timestamp with time zone)
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT CASE WHEN n.newer THEN p_mm ELSE p_held_mm END, CASE WHEN n.newer THEN p_at ELSE p_held_at END
    FROM (SELECT p_held_at IS NULL OR p_held_at < p_at AS newer) n
$function$;

CREATE OR REPLACE FUNCTION app.photo_asked(p_inspection uuid, p_reading uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
  SELECT EXISTS (SELECT 1 FROM app.inspection_warning w
                  WHERE w.inspection_id = p_inspection AND w.reading_id = p_reading
                    AND w.warning_code = 'FR-INS-039')
$function$;

CREATE OR REPLACE FUNCTION app.photo_is_held_to_its_reading()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  insp_id uuid;
  capturer uuid;
  lim int;
BEGIN
  SELECT i.id, i.user_id INTO insp_id, capturer
    FROM app.reading r
    JOIN app.inspection i ON i.tenant_id = r.tenant_id AND i.id = r.inspection_id
   WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.reading_id;
  IF NOT FOUND THEN
    IF NEW.reading_id IS NOT NULL AND NEW.tenant_id = app.current_tenant_id() THEN
      RAISE EXCEPTION USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'photo_reading_id_fkey',
        MESSAGE = 'a photograph names a reading this fleet does not hold';
    END IF;
    NEW.storage_key := NULL;
    RETURN NEW;
  END IF;
  NEW.storage_key := format('%s/%s/%s.jpg', NEW.tenant_id, insp_id, NEW.client_uuid);
  IF app.current_actor_id() IS DISTINCT FROM capturer THEN
    RAISE EXCEPTION USING ERRCODE = 'TY032',
      MESSAGE = 'a photograph is attached only by the user who captured its inspection';
  END IF;
  NEW.slot := (SELECT count(*) FROM app.photo p
                WHERE p.tenant_id = NEW.tenant_id AND p.reading_id = NEW.reading_id) + 1;
  lim := (app.required_setting(NEW.tenant_id, 'photo_max_per_position', now()) #>> '{}')::int;
  IF NEW.slot > lim THEN
    RAISE EXCEPTION USING ERRCODE = 'TY034',
      MESSAGE = 'this reading already carries as many photographs as the fleet allows on one tyre';
  END IF;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION app.photo_settings(p_tenant uuid, p_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
  SELECT jsonb_build_object(
    'requirement',    app.config_for(p_tenant, 'photo_requirement', p_at),
    'maxPerPosition', app.config_for(p_tenant, 'photo_max_per_position', p_at),
    'maxDimensionPx', app.config_for(p_tenant, 'photo_max_dimension_px', p_at),
    'jpegQualityPct', app.config_for(p_tenant, 'photo_jpeg_quality_pct', p_at))
$function$;

CREATE OR REPLACE FUNCTION app.rate_fits_register(p_rand_per_mm numeric)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT p_rand_per_mm < 100000000
$function$;

CREATE OR REPLACE FUNCTION app.receive_tyres(payload jsonb)
 RETURNS TABLE(tyre_id uuid, display_code text)
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  pol   app.display_code_policy;
  tz    text;
  qty   int  := CASE WHEN payload->>'quantity' IS NULL THEN 1 ELSE app.config_whole_number(payload->'quantity') END;
  hand  text := NULLIF(btrim(COALESCE(payload->>'display_code','')), '');
  raw   numeric := (payload->>'purchase_price')::numeric;
  price numeric(12,2);
  tread numeric(4,1)  := (payload->>'new_tread_mm')::numeric;
  src   app.cost_source := COALESCE(payload->>'cost_source', 'UNKNOWN')::app.cost_source;
  inv   text := NULLIF(btrim(COALESCE(payload->>'invoice_number','')), '');
  est   numeric;
  rcpt  uuid;
  sz       uuid;
  br       uuid;
  pt       uuid;
  pt_brand uuid;
  pt_use   text;
  dp       uuid := (payload->>'depot_id')::uuid;
  thr      numeric;
  rate     numeric;
  rcv   date;
  stamp timestamptz;
  code  text;
  new_id uuid;
BEGIN
  SELECT t.timezone, t.display_code_policy INTO tz, pol
    FROM app.tenant t WHERE t.id = app.current_tenant_id();
  rcv := COALESCE((payload->>'received_date')::date, app.tenant_today(tz));
  IF rcv > app.tenant_today(tz) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY011',
      MESSAGE = 'a tyre is received on or before today, never on a future date';
  END IF;
  stamp := least(rcv::timestamptz, now());

  IF qty IS NULL OR qty < 1 OR qty > 200 THEN
    RAISE EXCEPTION USING ERRCODE = 'TY011',
      MESSAGE = 'a receive is between 1 and 200 tyres';
  END IF;
  IF pol = 'GENERATED' AND hand IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY011',
      MESSAGE = 'this fleet''s display codes are issued by the platform; leave the code blank and the next one is assigned';
  END IF;
  IF pol = 'FREE' AND hand IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY011',
      MESSAGE = 'this fleet brands its own tyres; enter the code branded on the sidewall';
  END IF;
  IF hand IS NOT NULL AND qty > 1 THEN
    RAISE EXCEPTION USING ERRCODE = 'TY011',
      MESSAGE = 'a hand-typed display code names one tyre; bulk receives use issued codes';
  END IF;
  IF payload->>'size_id' IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY011',
      MESSAGE = 'a received tyre needs its size; choose one from the catalogue';
  END IF;
  IF payload->>'pattern_id' IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY011',
      MESSAGE = 'a received tyre needs its pattern; choose one from the catalogue';
  END IF;
  IF tread IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY011',
      MESSAGE = 'a received tyre needs its new tread depth in millimetres';
  END IF;
  IF tread <= 0 OR tread > app.max_tread_mm() THEN
    RAISE EXCEPTION USING ERRCODE = 'TY011',
      MESSAGE = format('a new tread is in millimetres, above 0 and at most %s; check the depth entered',
                       app.max_tread_mm());
  END IF;
  sz := (payload->>'size_id')::uuid;
  IF NOT EXISTS (SELECT 1 FROM app.tyre_size s
                  WHERE s.id = sz AND s.tenant_id = app.current_tenant_id() AND s.active) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY011',
      MESSAGE = 'that size is not in this fleet''s active catalogue; choose another, or ask an administrator to add it';
  END IF;
  pt := (payload->>'pattern_id')::uuid;
  SELECT p.brand_id, p.applies_to INTO pt_brand, pt_use
    FROM app.tyre_pattern p
   WHERE p.id = pt AND p.tenant_id = app.current_tenant_id() AND p.active;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY011',
      MESSAGE = 'that pattern is not in this fleet''s active catalogue; choose another, or ask an administrator to add it';
  END IF;
  IF pt_brand IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM app.tyre_brand b
                      WHERE b.id = pt_brand AND b.tenant_id = app.current_tenant_id() AND b.active) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY011',
      MESSAGE = 'that pattern''s brand is not in this fleet''s active catalogue; choose another pattern, or ask an administrator to restore the brand';
  END IF;
  br := (payload->>'brand_id')::uuid;
  IF br IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM app.tyre_brand b
                      WHERE b.id = br AND b.tenant_id = app.current_tenant_id() AND b.active) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY011',
      MESSAGE = 'that brand is not in this fleet''s active catalogue; choose another, leave it blank, or ask an administrator to add it';
  END IF;
  IF pt_use NOT IN ('NEW', 'BOTH') THEN
    RAISE EXCEPTION USING ERRCODE = 'TY011',
      MESSAGE = 'that pattern is for retreads only; a received tyre takes a new-tyre pattern';
  END IF;
  IF pt_brand IS NOT NULL THEN
    IF br IS NOT NULL AND br <> pt_brand THEN
      RAISE EXCEPTION USING ERRCODE = 'TY011',
        MESSAGE = 'that pattern belongs to a different brand; choose its own brand or leave the brand blank';
    END IF;
    br := pt_brand;
  END IF;
  IF dp IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM app.depot d
                    WHERE d.id = dp AND d.tenant_id = app.current_tenant_id() AND d.active
                      AND d.type IN ('DEPOT', 'STORE')) THEN
      RAISE EXCEPTION USING ERRCODE = 'TY011',
        MESSAGE = 'no such active depot or store in this fleet; choose the depot or store that takes the stock';
    END IF;
  ELSIF EXISTS (SELECT 1 FROM app.depot d
                 WHERE d.tenant_id = app.current_tenant_id() AND d.active
                   AND d.type IN ('DEPOT', 'STORE')) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY011',
      MESSAGE = 'a receive names the depot or store that takes the stock; choose one';
  END IF;
  thr := app.current_removal_threshold_mm();
  IF thr IS NOT NULL AND tread <= thr THEN
    RAISE EXCEPTION USING ERRCODE = 'TY011',
      MESSAGE = format('new tread must exceed the removal threshold of %s mm; check the depth entered', thr);
  END IF;
  IF raw = 'NaN' OR raw < 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'TY011',
      MESSAGE = format('a purchase price is an amount of zero or more, not %s', raw);
  END IF;
  price := raw;
  IF price IS NOT NULL AND payload->>'cost_source' IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY011',
      MESSAGE = 'a purchase price needs a cost source; choose invoice or price list estimate';
  END IF;
  IF price IS NOT NULL AND src = 'UNKNOWN' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY011',
      MESSAGE = 'a purchase price needs a known cost source; choose invoice or price list estimate';
  END IF;
  IF price IS NULL AND src <> 'UNKNOWN' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY011',
      MESSAGE = 'a cost source is recorded with its purchase price; enter the price, or leave the source out until it is known';
  END IF;
  IF inv IS NOT NULL AND src <> 'INVOICE' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY011',
      MESSAGE = 'an invoice number is recorded with an invoice price; enter the price from the invoice, or leave the invoice number blank';
  END IF;
  IF src = 'PRICE_LIST_ESTIMATE' THEN
    SELECT e.typical_price INTO est FROM app.price_list_estimate(sz, br, rcv, pt) e;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'TY011',
        MESSAGE = format('this size and brand have no price list entry in force on %s, so the tyres cannot be received at a price list estimate; enter the invoice price, or leave the price blank',
                         rcv);
    END IF;
    IF price <> est THEN
      RAISE EXCEPTION USING ERRCODE = 'TY011',
        MESSAGE = format('the price list estimate for this size and brand on %s is %s; a price list estimate is received at that figure, and any other figure is an invoice price',
                         rcv, est);
    END IF;
  END IF;
  IF price IS NOT NULL AND thr IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY011',
      MESSAGE = 'this fleet has no removal threshold configured, so a priced tyre cannot be rated; configure the removal threshold first, or receive the tyre without its price';
  END IF;
  rate := app.rand_per_mm(price, tread, thr);
  IF NOT app.rate_fits_register(rate) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY011',
      MESSAGE = format('a purchase price of %s over %s mm of usable tread is a rate above what the register carries; check the price and the new tread entered',
                       price, tread - thr);
  END IF;
  INSERT INTO app.tyre_receipt (tenant_id, size_id, brand_id, pattern_id, received_date, depot_id,
                                invoice_number, price_state)
  VALUES (app.current_tenant_id(), sz, br, pt, rcv, dp, inv,
          CASE src WHEN 'INVOICE' THEN 'INVOICED'
                   WHEN 'PRICE_LIST_ESTIMATE' THEN 'ESTIMATED'
                   ELSE 'UNPRICED' END::app.receipt_price_state)
  RETURNING id INTO rcpt;

  FOR i IN 1..qty LOOP
    IF pol = 'GENERATED' THEN
      UPDATE app.display_code_counter c
         SET next_number = c.next_number + 1
       WHERE c.tenant_id = app.current_tenant_id()
       RETURNING c.prefix || '-' || lpad((c.next_number - 1)::text, 5, '0') INTO code;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'display_code_counter has no row for this tenant; seed one before receiving under GENERATED';
      END IF;
    ELSE
      code := hand;
    END IF;
    INSERT INTO app.tyre (tenant_id, display_code, size_id, brand_id, pattern_id,
                          status, retread_count, purchase_date, purchase_price,
                          cost_source, new_tread_mm, rand_per_mm, state,
                          current_depot_id, received_date, receipt_id, brand_pending)
    VALUES (app.current_tenant_id(), code, sz, br, pt, 'NEW', 0,
            (payload->>'purchase_date')::date, price, src, tread, rate,
            'IN_STOCK', dp, rcv, rcpt, pol = 'GENERATED')
    RETURNING id INTO new_id;
    INSERT INTO app.tyre_event (tenant_id, tyre_id, type, occurred_at, to_state)
    VALUES (app.current_tenant_id(), new_id, 'RECEIVED', stamp, 'IN_STOCK');
    INSERT INTO app.tyre_event (tenant_id, tyre_id, type, occurred_at, payload)
    VALUES (app.current_tenant_id(), new_id, 'BRANDED', stamp,
            jsonb_build_object('display_code', code));

    tyre_id := new_id; display_code := code;
    RETURN NEXT;
  END LOOP;
END $function$;

CREATE OR REPLACE FUNCTION app.record_consent(p_purpose text, p_granted boolean, p_notice_version text, p_occurred_at timestamp with time zone DEFAULT now(), p_given_on date DEFAULT NULL::date)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  tid    uuid := app.current_tenant_id();
  tz     text;
  given  timestamptz;
  latest timestamptz;
  new_id uuid;
BEGIN
  IF tid IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY027',
      MESSAGE = 'a consent record needs app.tenant_id bound to the fleet it records for';
  END IF;
  SELECT t.timezone INTO tz FROM app.tenant t WHERE t.id = tid;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY027',
      MESSAGE = format('app.tenant_id %s names no fleet', tid);
  END IF;
  IF p_purpose IS NULL OR p_purpose <> ALL (app.consent_purposes()) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY027',
      MESSAGE = format('%L is not a consent purpose; the purposes are %s',
                       p_purpose, array_to_string(app.consent_purposes(), ' and '));
  END IF;
  IF p_granted IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY027',
      MESSAGE = 'a consent record states whether consent was granted or withdrawn';
  END IF;
  IF p_notice_version IS NULL OR btrim(p_notice_version) = '' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY027',
      MESSAGE = 'a consent record names the notice version the client signed';
  END IF;
  IF p_given_on IS NULL THEN
    given := p_occurred_at;
  ELSIF p_occurred_at <> now() THEN
    RAISE EXCEPTION USING ERRCODE = 'TY027',
      MESSAGE = 'a consent record names a day or an instant, not both';
  ELSE
    given := p_given_on::timestamp AT TIME ZONE tz;
  END IF;
  IF given IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY027',
      MESSAGE = 'a consent record states when consent was given';
  END IF;
  IF given > now() THEN
    RAISE EXCEPTION USING ERRCODE = 'TY027',
      MESSAGE = 'consent is recorded as given now or earlier, never at a future time';
  END IF;
  SELECT max(c.occurred_at) INTO latest FROM app.tenant_consent c
   WHERE c.tenant_id = tid AND c.purpose_code = p_purpose;
  IF given <= latest THEN
    RAISE EXCEPTION USING ERRCODE = 'TY027',
      MESSAGE = format('the latest %s consent record is dated %s %s; a new one is dated after it',
                       p_purpose, to_char(latest AT TIME ZONE tz, 'YYYY-MM-DD HH24:MI:SS'), tz);
  END IF;

  INSERT INTO app.tenant_consent (tenant_id, purpose_code, granted, notice_version, actor_id, occurred_at)
  VALUES (tid, p_purpose, p_granted, p_notice_version, app.current_actor_id(), given)
  RETURNING id INTO new_id;
  RETURN new_id;
END $function$;

CREATE OR REPLACE FUNCTION app.record_photo(p_inspection_client_uuid uuid, p_vehicle_id uuid, p_position_id uuid, p_photo_client_uuid uuid, p_captured_at timestamp with time zone, p_size_bytes integer)
 RETURNS TABLE(photo_id uuid, storage_key text, created boolean)
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  rd uuid;
  prior record;
BEGIN
  SELECT r.id INTO rd
    FROM app.inspection i
    JOIN app.reading r ON r.tenant_id = i.tenant_id AND r.inspection_id = i.id
   WHERE i.tenant_id = app.current_tenant_id()
     AND i.client_uuid = p_inspection_client_uuid
     AND i.user_id = app.current_actor_id()
     AND r.vehicle_id = p_vehicle_id
     AND r.position_id = p_position_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY032',
      MESSAGE = 'no reading of an inspection you captured matches this photograph';
  END IF;

  SELECT p.id, p.storage_key, p.reading_id INTO prior
    FROM app.photo p
   WHERE p.tenant_id = app.current_tenant_id() AND p.client_uuid = p_photo_client_uuid;
  IF FOUND THEN
    IF prior.reading_id <> rd THEN
      RAISE EXCEPTION USING ERRCODE = 'TY033',
        MESSAGE = 'this photograph''s id is already recorded on another reading';
    END IF;
    RETURN QUERY SELECT prior.id, prior.storage_key, false;
    RETURN;
  END IF;

  RETURN QUERY
    INSERT INTO app.photo AS p (tenant_id, reading_id, client_uuid, captured_at, size_bytes)
    VALUES (app.current_tenant_id(), rd, p_photo_client_uuid, p_captured_at, p_size_bytes)
    RETURNING p.id, p.storage_key, true;
END $function$;

REVOKE ALL ON FUNCTION app.record_photo FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_photo TO app_rw;

CREATE OR REPLACE FUNCTION app.record_session_start()
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  bound_session text := app.current_session_id();
  bound_actor   uuid := app.current_actor_id();
BEGIN
  IF bound_session IS NULL OR bound_actor IS NULL OR app.current_tenant_id() IS NULL THEN
    RAISE EXCEPTION 'app.record_session_start needs app.tenant_id, app.session_id and app.actor_id bound';
  END IF;
  INSERT INTO app.audit_log (tenant_id, actor_id, action, entity_type, entity_id,
                             session_id, source_ip)
  VALUES (app.current_tenant_id(), bound_actor, 'SESSION_START', 'app_user', bound_actor,
          bound_session, app.current_source_ip())
  ON CONFLICT (tenant_id, session_id) WHERE action = 'SESSION_START' DO NOTHING;
END $function$;

CREATE OR REPLACE FUNCTION app.reject_configuration_change_with_history()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
BEGIN
  IF NEW.configuration_id IS NOT DISTINCT FROM OLD.configuration_id
     AND NEW.unit_kind IS NOT DISTINCT FROM OLD.unit_kind THEN
    RETURN NEW;
  END IF;

  IF app.unit_has_history(OLD.id) THEN
    IF NEW.configuration_id IS DISTINCT FROM OLD.configuration_id THEN
      RAISE EXCEPTION USING
        ERRCODE  = 'TY008',
        MESSAGE  = 'axle configuration cannot change once the unit has history',
        HINT     = 'correct a wrong configuration by retiring the unit and re-adding it, or by a dated migration that moves the history with it, never by an edit';
    END IF;
    RAISE EXCEPTION USING
      ERRCODE  = 'TY008',
      MESSAGE  = 'unit kind cannot change once the unit has history',
      HINT     = 'correct a wrong kind by retiring the unit and adding it again';
  END IF;

  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION app.removal_forecast_within(p_from date, p_horizon_days integer, p_include_spares boolean DEFAULT true, p_include_due boolean DEFAULT true)
 RETURNS SETOF app.v_removal_forecast
 LANGUAGE sql
 STABLE
AS $function$
  SELECT * FROM app.v_removal_forecast
   WHERE earliest_removal_date - p_from <= p_horizon_days
     AND (p_include_spares OR NOT is_spare)
     AND (p_include_due OR forecast_status = 'FORECAST')
$function$;

CREATE OR REPLACE FUNCTION app.remove_tyre(p_fitment uuid, p_reason text, p_tread_mm numeric, p_odometer bigint DEFAULT NULL::bigint, p_occurred_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_backdate_reason text DEFAULT NULL::text, p_occurred_on date DEFAULT NULL::date)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  stamp   timestamptz;
  fit     app.fitment;
  ty      app.tyre;
  home    uuid;
  reasons jsonb;
  km      bigint;
  src     app.distance_provenance;
BEGIN
  SELECT * INTO fit FROM app.fitment f WHERE f.id = p_fitment;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such fitment in this fleet';
  END IF;
  IF p_occurred_at IS NOT NULL AND p_occurred_on IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY014',
      MESSAGE = 'a movement names a day or an instant, not both';
  END IF;
  SELECT * INTO ty  FROM app.tyre t    WHERE t.id = fit.tyre_id FOR UPDATE;
  PERFORM app.lock_position_pairs(ARRAY[fit.vehicle_id], ARRAY[fit.position_id]);
  SELECT * INTO fit FROM app.fitment f WHERE f.id = p_fitment   FOR UPDATE;
  IF fit.removed_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012',
      MESSAGE = 'this fitment is already closed',
      HINT    = 'record a compensating event instead (FR-FIT-015)';
  END IF;
  SELECT c.value INTO reasons
    FROM app.configuration c
   WHERE c.tenant_id = app.current_tenant_id()
     AND c.key = 'removal_reasons'
     AND c.effective_from <= now()
   ORDER BY c.effective_from DESC
   LIMIT 1;
  IF reasons IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY014',
      MESSAGE = 'no removal reasons are configured for this fleet',
      HINT    = 'configure removal_reasons before recording a removal (FR-FIT-008)';
  END IF;
  IF p_reason IS NULL OR NOT (reasons ? p_reason) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY014',
      MESSAGE = format('%L is not one of this fleet''s removal reasons', COALESCE(p_reason, '')),
      HINT    = 'the list is tenant configuration (FR-FIT-008)';
  END IF;
  IF p_tread_mm IS NULL OR p_tread_mm <= 0 OR p_tread_mm > app.max_tread_mm() THEN
    RAISE EXCEPTION USING ERRCODE = 'TY014',
      MESSAGE = format('a removal records its tread in millimetres, above 0 and at most %s',
                       app.max_tread_mm());
  END IF;
  IF p_occurred_on IS NULL THEN
    stamp := COALESCE(p_occurred_at, now());
    PERFORM app.fitment_instant_ok(fit.tyre_id, stamp, p_backdate_reason);
  ELSE
    PERFORM app.backdate_reason_ok(p_occurred_on, p_backdate_reason);
    stamp := app.place_movement(p_occurred_on, ARRAY[fit.tyre_id]);
  END IF;
  IF p_odometer IS NOT NULL AND fit.fitted_odometer IS NOT NULL THEN
    IF p_odometer < fit.fitted_odometer THEN
      RAISE EXCEPTION USING ERRCODE = 'TY014',
        MESSAGE = format('this unit read %s at fitment and %s at removal; a distance cannot run backwards',
                         fit.fitted_odometer, p_odometer);
    END IF;
    km  := p_odometer - fit.fitted_odometer;
    src := 'MEASURED';
  ELSE
    km  := NULL;
    src := 'UNAVAILABLE';
  END IF;
  UPDATE app.fitment f
     SET removed_at       = stamp,
         removed_odometer = p_odometer,
         removed_tread_mm = p_tread_mm,
         removal_reason   = p_reason,
         distance_km      = km,
         distance_source  = src
   WHERE f.id = p_fitment;
  SELECT v.home_depot_id INTO home FROM app.vehicle v WHERE v.id = fit.vehicle_id;
  UPDATE app.tyre t
     SET state            = 'REMOVED',
         current_depot_id = home,
         (last_tread_mm, last_tread_at) =
           (SELECT n.mm, n.at FROM app.newer_tread(t.last_tread_mm, t.last_tread_at, p_tread_mm, stamp) n)
   WHERE t.id = fit.tyre_id;
  INSERT INTO app.tyre_event (tenant_id, tyre_id, type, occurred_at,
                              from_state, to_state, reason, payload)
  VALUES (app.current_tenant_id(), fit.tyre_id, 'REMOVED', stamp,
          ty.state, 'REMOVED', p_reason,
          jsonb_build_object('fitment_id', p_fitment,
                             'distance_km', km,
                             'distance_source', src,
                             'backdate_reason', NULLIF(btrim(COALESCE(p_backdate_reason, '')), '')));
END $function$;

CREATE OR REPLACE FUNCTION app.require_odometer_where_unit_has_one()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE k app.unit_kind;
BEGIN
  SELECT v.unit_kind INTO k FROM app.vehicle v
   WHERE v.id = NEW.vehicle_id AND v.tenant_id = NEW.tenant_id;

  IF NOT app.unit_has_odometer(k) THEN
    RETURN NEW;
  END IF;

  IF NEW.fitted_odometer IS NULL
     AND NOT (TG_OP = 'UPDATE'
              AND OLD.fitted_odometer IS NULL
              AND NEW.vehicle_id = OLD.vehicle_id) THEN
    RAISE EXCEPTION USING
      ERRCODE = 'TY009',
      MESSAGE = 'fitment odometer is required for a unit that has one',
      HINT    = 'record the reading shown on this unit at fitment; only a trailer may omit it';
  END IF;
  IF NEW.removed_at IS NOT NULL AND NEW.removed_odometer IS NULL THEN
    RAISE EXCEPTION USING
      ERRCODE = 'TY009',
      MESSAGE = 'fitment odometer is required for a unit that has one',
      HINT    = 'record the reading shown on this unit at removal; without it the distance this tyre ran is unrecoverable';
  END IF;

  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION app.required_setting(p_tenant uuid, p_key text, p_before timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE setting jsonb := app.config_for(p_tenant, p_key, p_before);
BEGIN
  IF COALESCE(jsonb_typeof(setting), 'null') = 'null' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY005',
      MESSAGE = format('the setting %s has no value for this fleet; call support to have it set', p_key);
  END IF;
  RETURN setting;
END $function$;

CREATE OR REPLACE FUNCTION app.rotate_tyres(p_vehicle uuid, p_moves jsonb, p_odometers jsonb DEFAULT NULL::jsonb, p_occurred_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_backdate_reason text DEFAULT NULL::text, p_occurred_on date DEFAULT NULL::date)
 RETURNS TABLE(tyre_id uuid, fitment_id uuid)
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  stamp      timestamptz;
  to_vids    uuid[];
  to_pids    uuid[];
  from_vids  uuid[];
  from_pids  uuid[];
  veh        app.vehicle;
  dest       app.vehicle;
  m          jsonb;
  mv         record;
  un         record;
  kv         record;
  befores    jsonb;
  moved      uuid[];
  rig_units  uuid[];
  allowed    uuid[];
  named      uuid[];
  touched    uuid[];
  to_vehicle uuid;
  to_cfg     uuid;
  src_unit   uuid;
  odo        bigint;
  n_moves    int;
  n_uniq     int;
  n_closed   int;
  new_fit    uuid;
  to_code    text;
  to_fleet   text;
  bad        text;
BEGIN
  SELECT * INTO veh FROM app.vehicle v WHERE v.id = p_vehicle FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such unit in this fleet';
  END IF;
  IF veh.status = 'DISPOSED' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012',
      MESSAGE = 'this unit is disposed; nothing is fitted to it';
  END IF;
  IF p_occurred_at IS NOT NULL AND p_occurred_on IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY014',
      MESSAGE = 'a movement names a day or an instant, not both';
  END IF;
  IF p_moves IS NULL OR jsonb_typeof(p_moves) <> 'array' OR jsonb_array_length(p_moves) < 2 THEN
    RAISE EXCEPTION USING ERRCODE = 'TY014',
      MESSAGE = 'a rotation is two or more moves',
      HINT    = 'one tyre changing position is a remove and a fit (FR-FIT-010)';
  END IF;

  SELECT array_agg((e.value->>'tyre_id')::uuid) INTO moved
    FROM jsonb_array_elements(p_moves) e;
  PERFORM 1 FROM app.tyre t WHERE t.id = ANY (moved) ORDER BY t.id FOR UPDATE;
  to_vids := ARRAY(SELECT COALESCE((e.value->>'to_vehicle_id')::uuid, p_vehicle)
                     FROM jsonb_array_elements(p_moves) WITH ORDINALITY e(value, n) ORDER BY e.n);
  to_pids := ARRAY(SELECT (e.value->>'to_position_id')::uuid
                     FROM jsonb_array_elements(p_moves) WITH ORDINALITY e(value, n) ORDER BY e.n);
  SELECT array_agg(f.vehicle_id ORDER BY f.id), array_agg(f.position_id ORDER BY f.id)
    INTO from_vids, from_pids
    FROM app.fitment f
   WHERE f.tyre_id = ANY (moved) AND f.removed_at IS NULL;
  PERFORM app.lock_position_pairs(to_vids || from_vids, to_pids || from_pids);
  IF p_occurred_on IS NULL THEN
    stamp := COALESCE(p_occurred_at, now());
  ELSE
    PERFORM app.backdate_reason_ok(p_occurred_on, p_backdate_reason);
    stamp := app.place_movement(p_occurred_on, moved, to_vids, to_pids);
  END IF;
  PERFORM 1
     FROM app.combination c
     JOIN app.combination_member cm ON cm.combination_id = c.id
    WHERE cm.vehicle_id = p_vehicle
      AND c.effective_from <= stamp
      AND (c.effective_to IS NULL OR stamp < c.effective_to)
      FOR SHARE OF c;

  SELECT COALESCE(array_agg(DISTINCT cm2.vehicle_id), ARRAY[]::uuid[])
    INTO rig_units
    FROM app.combination c
    JOIN app.combination_member cm  ON cm.combination_id = c.id
                                   AND cm.vehicle_id = p_vehicle
    JOIN app.combination_member cm2 ON cm2.combination_id = c.id
   WHERE c.effective_from <= stamp
     AND (c.effective_to IS NULL OR stamp < c.effective_to);
  allowed := ARRAY(SELECT DISTINCT u FROM unnest(rig_units || p_vehicle) u);
  named   := ARRAY(SELECT DISTINCT COALESCE((e.value->>'to_vehicle_id')::uuid, p_vehicle)
                     FROM jsonb_array_elements(p_moves) e);
  PERFORM 1 FROM app.vehicle v
   WHERE v.id = ANY (named) AND v.id = ANY (allowed)
   ORDER BY v.id FOR SHARE;
  SELECT v.fleet_number INTO bad FROM app.vehicle v
   WHERE v.id = ANY (named) AND v.id = ANY (allowed) AND v.status = 'DISPOSED'
   ORDER BY v.id LIMIT 1;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012',
      MESSAGE = format('%s is disposed; nothing is fitted to it', bad);
  END IF;
  FOR m IN SELECT e.value FROM jsonb_array_elements(p_moves) e LOOP
    to_vehicle := COALESCE((m->>'to_vehicle_id')::uuid, p_vehicle);
    SELECT * INTO dest FROM app.vehicle v WHERE v.id = to_vehicle FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such unit in this fleet';
    END IF;
    IF to_vehicle <> ALL (allowed) THEN
      RAISE EXCEPTION USING ERRCODE = 'TY014',
        MESSAGE = format('%s is not in this unit''s rig at that time', dest.fleet_number),
        HINT    = 'a rotation moves casings within one rig (FR-VEH-031, BR-FIT-005)';
    END IF;
    SELECT f.vehicle_id INTO src_unit FROM app.fitment f
     WHERE f.tyre_id = (m->>'tyre_id')::uuid AND f.removed_at IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'TY012',
        MESSAGE = format('tyre %s is not on this unit or its rig', m->>'tyre_id');
    END IF;
    IF src_unit <> ALL (allowed) THEN
      RAISE EXCEPTION USING ERRCODE = 'TY014',
        MESSAGE = format('tyre %s is on %s, which is not in this unit''s rig at that time',
                         m->>'tyre_id',
                         (SELECT v.fleet_number FROM app.vehicle v WHERE v.id = src_unit));
    END IF;
  END LOOP;

  FOR m IN SELECT e.value FROM jsonb_array_elements(p_moves) e LOOP
    to_vehicle := COALESCE((m->>'to_vehicle_id')::uuid, p_vehicle);
    SELECT v.configuration_id INTO to_cfg FROM app.vehicle v WHERE v.id = to_vehicle;
    IF NOT EXISTS (SELECT 1 FROM app.position p
                    WHERE p.id = (m->>'to_position_id')::uuid
                      AND p.configuration_id = to_cfg) THEN
      RAISE EXCEPTION USING ERRCODE = 'TY014', MESSAGE = 'no such position on this unit';
    END IF;
    IF (m->>'tread_mm')::numeric IS NULL
       OR (m->>'tread_mm')::numeric <= 0
       OR (m->>'tread_mm')::numeric > app.max_tread_mm() THEN
      RAISE EXCEPTION USING ERRCODE = 'TY014',
        MESSAGE = format('every move records its tread in millimetres, above 0 and at most %s',
                         app.max_tread_mm());
    END IF;
    IF EXISTS (SELECT 1 FROM app.fitment f
                WHERE f.vehicle_id = to_vehicle AND f.removed_at IS NULL
                  AND f.position_id = (m->>'to_position_id')::uuid
                  AND NOT (f.tyre_id = ANY (moved))) THEN
      RAISE EXCEPTION USING ERRCODE = 'TY014',
        MESSAGE = format('position %s carries a tyre this rotation does not move',
                         (SELECT p.code FROM app.position p WHERE p.id = (m->>'to_position_id')::uuid));
    END IF;
    IF p_occurred_on IS NULL THEN
      PERFORM app.fitment_instant_ok((m->>'tyre_id')::uuid, stamp, p_backdate_reason);
    END IF;
  END LOOP;
  SELECT count(DISTINCT (COALESCE((e.value->>'to_vehicle_id')::uuid, p_vehicle),
                         (e.value->>'to_position_id')::uuid)),
         count(*)
    INTO n_uniq, n_moves
    FROM jsonb_array_elements(p_moves) e;
  IF n_uniq <> n_moves THEN
    RAISE EXCEPTION USING ERRCODE = 'TY014', MESSAGE = 'two moves cannot target the same position';
  END IF;
  IF array_length(ARRAY(SELECT DISTINCT unnest(moved)), 1) <> n_moves THEN
    RAISE EXCEPTION USING ERRCODE = 'TY014', MESSAGE = 'a tyre appears twice in this rotation';
  END IF;
  PERFORM app.positions_free_at(stamp, to_vids, to_pids);
  IF p_odometers IS NOT NULL THEN
    IF jsonb_typeof(p_odometers) <> 'object' THEN
      RAISE EXCEPTION USING ERRCODE = 'TY014',
        MESSAGE = 'odometer readings are given per unit, as an object of unit id to reading';
    END IF;
    touched := ARRAY(SELECT DISTINCT s.u FROM (
                       SELECT COALESCE((e.value->>'to_vehicle_id')::uuid, p_vehicle) AS u
                         FROM jsonb_array_elements(p_moves) e
                       UNION ALL
                       SELECT f.vehicle_id
                         FROM app.fitment f
                        WHERE f.removed_at IS NULL AND f.tyre_id = ANY (moved)
                          AND f.vehicle_id = ANY (allowed)) s);
    FOR kv IN SELECT j.key AS k, j.value AS v FROM jsonb_each(p_odometers) j LOOP
      IF kv.k <> ALL (SELECT u::text FROM unnest(touched) u) THEN
        RAISE EXCEPTION USING ERRCODE = 'TY014',
          MESSAGE = format('%s is not a unit this rotation touches', kv.k);
      END IF;
      IF jsonb_typeof(kv.v) <> 'number' OR (kv.v #>> '{}') !~ '^[0-9]+$' THEN
        RAISE EXCEPTION USING ERRCODE = 'TY014',
          MESSAGE = format('%s reads %s; an odometer is a whole number of kilometres',
                           kv.k, kv.v #>> '{}');
      END IF;
    END LOOP;
  END IF;
  FOR un IN SELECT DISTINCT f.vehicle_id AS vid
              FROM app.fitment f
             WHERE f.removed_at IS NULL AND f.tyre_id = ANY (moved)
               AND f.vehicle_id = ANY (allowed)
             ORDER BY f.vehicle_id LOOP
    odo := (p_odometers ->> un.vid::text)::bigint;
    IF odo IS NOT NULL AND EXISTS (
         SELECT 1 FROM app.fitment f
          WHERE f.vehicle_id = un.vid AND f.removed_at IS NULL
            AND f.tyre_id = ANY (moved)
            AND f.fitted_odometer IS NOT NULL AND f.fitted_odometer > odo) THEN
      RAISE EXCEPTION USING ERRCODE = 'TY014',
        MESSAGE = format('%s reads %s, below the odometer of a fitment being rotated out',
                         (SELECT v.fleet_number FROM app.vehicle v WHERE v.id = un.vid), odo);
    END IF;
  END LOOP;
  SELECT jsonb_object_agg(f.tyre_id::text,
                          jsonb_build_object('code', p.code,
                                             'orientation', f.mount_orientation::text,
                                             'vehicle_id', f.vehicle_id,
                                             'fleet_number', v.fleet_number))
    INTO befores
    FROM app.fitment f
    JOIN app.position p ON p.id = f.position_id
    JOIN app.vehicle v  ON v.id = f.vehicle_id
   WHERE f.removed_at IS NULL AND f.tyre_id = ANY (moved) AND f.vehicle_id = ANY (allowed);
  UPDATE app.fitment f
     SET removed_at       = stamp,
         removed_odometer = (p_odometers ->> f.vehicle_id::text)::bigint,
         removed_tread_mm = (SELECT (e.value->>'tread_mm')::numeric
                               FROM jsonb_array_elements(p_moves) e
                              WHERE (e.value->>'tyre_id')::uuid = f.tyre_id),
         removal_reason   = 'rotation',
         distance_km      = CASE WHEN (p_odometers ->> f.vehicle_id::text) IS NOT NULL
                                  AND f.fitted_odometer IS NOT NULL
                                 THEN (p_odometers ->> f.vehicle_id::text)::bigint
                                      - f.fitted_odometer END,
         distance_source  = CASE WHEN (p_odometers ->> f.vehicle_id::text) IS NOT NULL
                                  AND f.fitted_odometer IS NOT NULL
                                 THEN 'MEASURED'::app.distance_provenance
                                 ELSE 'UNAVAILABLE'::app.distance_provenance END
   WHERE f.removed_at IS NULL AND f.tyre_id = ANY (moved)
     AND f.vehicle_id = ANY (allowed);
  GET DIAGNOSTICS n_closed = ROW_COUNT;
  IF n_closed <> n_moves THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012',
      MESSAGE = 'a fitment in this rotation was changed by another action; reload the unit and try again';
  END IF;

  FOR mv IN SELECT (e.value->>'tyre_id')::uuid                            AS tid,
                   (e.value->>'to_position_id')::uuid                     AS pid,
                   (e.value->>'tread_mm')::numeric                        AS tread,
                   COALESCE((e.value->>'to_vehicle_id')::uuid, p_vehicle) AS vid
              FROM jsonb_array_elements(p_moves) e LOOP
    INSERT INTO app.fitment (tenant_id, tyre_id, vehicle_id, position_id, fitted_at,
                             fitted_odometer, fitted_tread_mm, mount_orientation)
    VALUES (app.current_tenant_id(), mv.tid, mv.vid, mv.pid, stamp,
            (p_odometers ->> mv.vid::text)::bigint, mv.tread,
            (befores->(mv.tid::text)->>'orientation')::app.mount_orientation)
    RETURNING id INTO new_fit;

    UPDATE app.tyre t
       SET (last_tread_mm, last_tread_at) =
             (SELECT n.mm, n.at FROM app.newer_tread(t.last_tread_mm, t.last_tread_at, mv.tread, stamp) n)
     WHERE t.id = mv.tid;

    SELECT p.code INTO to_code FROM app.position p WHERE p.id = mv.pid;
    SELECT v.fleet_number INTO to_fleet FROM app.vehicle v WHERE v.id = mv.vid;
    INSERT INTO app.tyre_event (tenant_id, tyre_id, type, occurred_at,
                                from_state, to_state, reason, payload)
    VALUES (app.current_tenant_id(), mv.tid, 'ROTATED', stamp,
            'FITTED', 'FITTED', 'rotation',
            jsonb_build_object('from_position_code', befores->(mv.tid::text)->>'code',
                               'to_position_code', to_code,
                               'from_vehicle_id', befores->(mv.tid::text)->>'vehicle_id',
                               'to_vehicle_id', mv.vid,
                               'from_fleet_number', befores->(mv.tid::text)->>'fleet_number',
                               'to_fleet_number', to_fleet,
                               'fitment_id', new_fit,
                               'backdate_reason',
                               NULLIF(btrim(COALESCE(p_backdate_reason, '')), '')));

    tyre_id    := mv.tid;
    fitment_id := new_fit;
    RETURN NEXT;
  END LOOP;
END $function$;

CREATE OR REPLACE FUNCTION app.submit_inspection(p_payload jsonb)
 RETURNS TABLE(inspection_id uuid, created boolean)
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  v_tenant     uuid := app.current_tenant_id();
  v_actor      uuid := app.current_actor_id();
  v_cu         uuid := (p_payload ->> 'client_uuid')::uuid;
  v_vehicle    uuid := (p_payload ->> 'vehicle_id')::uuid;
  v_task       uuid := (p_payload ->> 'task_id')::uuid;
  v_combination uuid := (p_payload ->> 'combination_id')::uuid;
  v_insp       uuid;
  v_found      uuid;
  v_reading    uuid;
  v_hours      int;
  v_skew       int;
  v_want       int;
  v_side       app.side;
  v_spare      boolean;
  v_fitted     uuid;
  v_odo        bigint;
  v_ord        int;
  v_n          int;
  v_gran       numeric;
  v_rg         numeric;
  v_press      int;
  v_tz         text;
  a            jsonb;
  r            jsonb;
  w            jsonb;
  t            jsonb;
BEGIN
  IF v_tenant IS NULL OR v_actor IS NULL THEN
    RAISE EXCEPTION 'submit_inspection called with no tenant or actor bound'
      USING ERRCODE = 'TY010';
  END IF;
  IF v_cu IS NULL THEN
    RAISE EXCEPTION 'the payload carries no client_uuid' USING ERRCODE = 'TY005';
  END IF;
  IF (p_payload ->> 'submitted_at') IS NULL THEN
    RAISE EXCEPTION 'the payload carries no submitted_at' USING ERRCODE = 'TY005';
  END IF;
  v_skew := (app.required_setting(v_tenant, 'submitted_at_future_skew_minutes', now()) #>> '{}')::int;
  IF (p_payload ->> 'submitted_at')::timestamptz > now() + make_interval(mins => v_skew) THEN
    RAISE EXCEPTION 'submitted_at % is more than % minutes ahead of the server clock; check the device time and resubmit',
      p_payload ->> 'submitted_at', v_skew USING ERRCODE = 'TY021';
  END IF;
  IF jsonb_typeof(p_payload -> 'readings') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'the payload carries no readings array' USING ERRCODE = 'TY005';
  END IF;
  IF jsonb_array_length(p_payload -> 'readings') = 0 THEN
    RAISE EXCEPTION 'the payload carries an empty readings array' USING ERRCODE = 'TY005';
  END IF;
  SELECT i.id INTO v_found FROM app.inspection i
   WHERE i.tenant_id = v_tenant AND i.client_uuid = v_cu;
  IF FOUND THEN
    inspection_id := v_found; created := false; RETURN NEXT; RETURN;
  END IF;
  PERFORM app.capture_start_ok(p_payload);
  v_hours := (app.required_setting(v_tenant, 'duplicate_inspection_min_hours', now()) #>> '{}')::int;
  IF EXISTS (
    SELECT 1 FROM app.reading rd
      JOIN app.inspection i ON i.id = rd.inspection_id
     WHERE rd.tenant_id = v_tenant
       AND i.state <> 'VOIDED'
       AND i.submitted_at > (p_payload ->> 'submitted_at')::timestamptz - make_interval(hours => v_hours)
       AND i.submitted_at < (p_payload ->> 'submitted_at')::timestamptz + make_interval(hours => v_hours)
       AND rd.vehicle_id IN (
             SELECT DISTINCT (e ->> 'vehicle_id')::uuid
               FROM jsonb_array_elements(p_payload -> 'readings') e))
  THEN
    RAISE EXCEPTION 'a unit in this submit was already inspected within % hours', v_hours
      USING ERRCODE = 'TY003';
  END IF;
  PERFORM 1 FROM app.vehicle WHERE id = v_vehicle;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'vehicle not visible' USING ERRCODE = 'TY007';
  END IF;

  INSERT INTO app.inspection (
    tenant_id, vehicle_id, combination_id, user_id, client_uuid,
    started_at, submitted_at, odometer, duration_seconds,
    comment, defect_report, device_id, app_version, completeness_pct, state)
  VALUES (
    v_tenant, v_vehicle, v_combination, v_actor, v_cu,
    (p_payload ->> 'started_at')::timestamptz, (p_payload ->> 'submitted_at')::timestamptz,
    (p_payload ->> 'odometer_km')::bigint, (p_payload ->> 'duration_seconds')::int,
    p_payload ->> 'comment', p_payload ->> 'defect_report',
    p_payload ->> 'device_id', p_payload ->> 'app_version',
    (p_payload ->> 'completeness_pct')::numeric, 'SYNCED')
  ON CONFLICT (tenant_id, client_uuid) DO NOTHING
  RETURNING id INTO v_insp;
  IF v_insp IS NULL THEN
    SELECT i.id INTO v_found FROM app.inspection i
     WHERE i.tenant_id = v_tenant AND i.client_uuid = v_cu;
    IF NOT FOUND THEN
      RAISE unique_violation USING CONSTRAINT = 'inspection_tenant_id_client_uuid_key',
        MESSAGE = 'this capture is already stored and cannot be read back';
    END IF;
    inspection_id := v_found; created := false; RETURN NEXT; RETURN;
  END IF;
  IF v_combination IS NOT NULL AND jsonb_array_length(
       COALESCE(p_payload -> 'observed_member_vehicle_ids', '[]'::jsonb)) > 0 THEN
    IF EXISTS (
      SELECT 1
        FROM (SELECT jsonb_array_elements_text(p_payload -> 'observed_member_vehicle_ids')::uuid AS id) obs
        FULL JOIN (SELECT vehicle_id FROM app.combination_member
                    WHERE combination_id = v_combination) cm
               ON cm.vehicle_id = obs.id
       WHERE obs.id IS NULL OR cm.vehicle_id IS NULL)
    THEN
      INSERT INTO app.inspection_warning (
        tenant_id, inspection_id, warning_code, entered_value, response, source)
      VALUES (v_tenant, v_insp, 'FR-INS-063',
              (p_payload ->> 'observed_member_vehicle_ids'), NULL, 'SERVER');
    END IF;
  END IF;
  v_want := (app.config_for(v_tenant, 'tread_reading_count', now()) #>> '{}')::int;
  v_gran := (app.config_for(v_tenant, 'tread_capture_granularity_mm', now()) #>> '{}')::numeric;
  IF v_want IS NULL OR v_want NOT IN (1, 3) THEN
    RAISE EXCEPTION 'the tenant configures tread_reading_count = %, which is neither 1 nor 3',
      COALESCE(v_want::text, 'nothing') USING ERRCODE = 'TY005';
  END IF;

  FOR r IN SELECT * FROM jsonb_array_elements(p_payload -> 'readings') LOOP
    IF r ? 'governing_tread_mm' THEN
      RAISE EXCEPTION 'governing_tread_mm is derived and must not be submitted'
        USING ERRCODE = 'TY006';
    END IF;
    SELECT p.side, p.is_spare INTO v_side, v_spare
      FROM app.position p
      JOIN app.axle_configuration ac ON ac.id = p.configuration_id
     WHERE p.id = (r ->> 'position_id')::uuid
       AND p.tenant_id = v_tenant
       AND (ac.tenant_id, ac.code) = (
             SELECT a2.tenant_id, a2.code
               FROM app.vehicle v JOIN app.axle_configuration a2 ON a2.id = v.configuration_id
              WHERE v.id = (r ->> 'vehicle_id')::uuid AND v.tenant_id = v_tenant);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'position % is not on any version of vehicle %''s configuration',
        r ->> 'position_id', r ->> 'vehicle_id' USING ERRCODE = 'TY004';
    END IF;
    IF jsonb_typeof(r -> 'treads') IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'position % is missing its tread readings', r ->> 'position_id'
        USING ERRCODE = 'TY005';
    END IF;

    SELECT jsonb_array_length(r -> 'treads') INTO v_n;
    IF v_n <> v_want THEN
      RAISE EXCEPTION 'position % carried % tread readings, the tenant configures %',
        r ->> 'position_id', v_n, v_want USING ERRCODE = 'TY005';
    END IF;
    v_press := (r ->> 'pressure_kpa')::int;
    IF v_press IS NOT NULL AND (v_press < 0 OR v_press > app.max_pressure_kpa()) THEN
      RAISE EXCEPTION 'position %''s pressure of % kPa is outside the accepted range',
        r ->> 'position_id', v_press USING ERRCODE = 'TY005';
    END IF;
    v_rg := COALESCE((r ->> 'granularity_mm')::numeric, v_gran);
    IF app.gauge_step_ok(v_rg) IS NOT TRUE THEN
      RAISE EXCEPTION 'position % claims a gauge granularity of %, which is not 1.0, 0.5 or 0.1',
        r ->> 'position_id', COALESCE(v_rg::text, 'nothing') USING ERRCODE = 'TY005';
    END IF;

    INSERT INTO app.reading (
      tenant_id, inspection_id, vehicle_id, position_id, tyre_id,
      pressure_kpa, pressure_temperature, damage_flag, damage_type,
      wear_pattern, note, source, capture_seconds)
    VALUES (
      v_tenant, v_insp, (r ->> 'vehicle_id')::uuid, (r ->> 'position_id')::uuid,
      (r ->> 'tyre_id')::uuid, (r ->> 'pressure_kpa')::int,
      COALESCE((r ->> 'pressure_temperature')::app.temperature_state, 'UNKNOWN'),
      COALESCE((r ->> 'damage_flag')::boolean, false),
      r ->> 'damage_type', r ->> 'wear_pattern', r ->> 'note', 'MANUAL',
      (r ->> 'seconds')::int)
    RETURNING id INTO v_reading;
    IF (r ->> 'tyre_id') IS NOT NULL THEN
      SELECT f.tyre_id INTO v_fitted FROM app.fitment f
       WHERE f.tenant_id = v_tenant
         AND f.vehicle_id = (r ->> 'vehicle_id')::uuid
         AND f.position_id = (r ->> 'position_id')::uuid
         AND f.removed_at IS NULL
       LIMIT 1;
      IF FOUND AND v_fitted IS DISTINCT FROM (r ->> 'tyre_id')::uuid THEN
        INSERT INTO app.inspection_warning (
          tenant_id, inspection_id, reading_id, warning_code, entered_value, response, source)
        VALUES (v_tenant, v_insp, v_reading, 'FR-OFF-016', (r ->> 'tyre_id'), NULL, 'SERVER');
      END IF;
    END IF;
    IF (r -> 'tyre_differs') = 'true'::jsonb AND (r ->> 'tyre_id') IS NOT NULL THEN
      INSERT INTO app.inspection_warning (
        tenant_id, inspection_id, reading_id, warning_code, entered_value, response, source)
      VALUES (v_tenant, v_insp, v_reading, 'FR-INS-027', (r ->> 'tyre_id'), NULL, 'SERVER');
    END IF;
    v_ord := 0;
    FOR t IN SELECT * FROM jsonb_array_elements(r -> 'treads') LOOP
      v_ord := v_ord + 1;
      IF jsonb_typeof(t) <> 'number' THEN
        RAISE EXCEPTION 'position %, tread reading %, is not a number',
          r ->> 'position_id', v_ord USING ERRCODE = 'TY005';
      END IF;
      IF (t #>> '{}')::numeric < 0 OR (t #>> '{}')::numeric > app.max_tread_mm() THEN
        RAISE EXCEPTION 'position %, tread reading % of % mm, is outside the accepted range of 0 to % mm',
          r ->> 'position_id', v_ord, (t #>> '{}')::numeric, trunc(app.max_tread_mm()) USING ERRCODE = 'TY005';
      END IF;
      INSERT INTO app.reading_measurement (
        tenant_id, reading_id, ordinal, tread_mm, position, orientation_known, granularity_mm)
      VALUES (
        v_tenant, v_reading, v_ord, (t #>> '{}')::numeric,
        CASE
          WHEN v_n = 1 THEN 'CENTRE'::app.tread_position
          WHEN v_side = 'RIGHT' THEN (ARRAY['INNER','CENTRE','OUTER']::app.tread_position[])[v_ord]
          ELSE (ARRAY['OUTER','CENTRE','INNER']::app.tread_position[])[v_ord]
        END,
        NOT v_spare,
        v_rg);
    END LOOP;

    FOR w IN SELECT * FROM jsonb_array_elements(COALESCE(r -> 'warnings', '[]'::jsonb)) LOOP
      INSERT INTO app.inspection_warning (
        tenant_id, inspection_id, reading_id, warning_code, entered_value, response, source)
      VALUES (v_tenant, v_insp, v_reading, w ->> 'code', w ->> 'entered_value',
              w ->> 'response', 'CLIENT');
    END LOOP;
  END LOOP;
  FOR a IN SELECT * FROM jsonb_array_elements(COALESCE(p_payload -> 'absent_spares', '[]'::jsonb)) LOOP
    SELECT p.is_spare INTO v_spare
      FROM app.position p
      JOIN app.axle_configuration ac ON ac.id = p.configuration_id
     WHERE p.id = (a ->> 'position_id')::uuid
       AND p.tenant_id = v_tenant
       AND (ac.tenant_id, ac.code) = (
             SELECT a2.tenant_id, a2.code
               FROM app.vehicle v JOIN app.axle_configuration a2 ON a2.id = v.configuration_id
              WHERE v.id = (a ->> 'vehicle_id')::uuid AND v.tenant_id = v_tenant);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'position % is not on any version of vehicle %''s configuration',
        a ->> 'position_id', a ->> 'vehicle_id' USING ERRCODE = 'TY004';
    END IF;
    IF NOT v_spare THEN
      RAISE EXCEPTION 'position % is not a spare; only a spare can be reported absent',
        a ->> 'position_id' USING ERRCODE = 'TY005';
    END IF;
    IF EXISTS (SELECT 1 FROM app.reading r
                WHERE r.inspection_id = v_insp
                  AND r.vehicle_id = (a ->> 'vehicle_id')::uuid
                  AND r.position_id = (a ->> 'position_id')::uuid) THEN
      RAISE EXCEPTION 'position % carries a reading and cannot also be absent',
        a ->> 'position_id' USING ERRCODE = 'TY005';
    END IF;
    INSERT INTO app.inspection_absent_spare (tenant_id, inspection_id, vehicle_id, position_id)
    VALUES (v_tenant, v_insp, (a ->> 'vehicle_id')::uuid, (a ->> 'position_id')::uuid);
  END LOOP;

  FOR w IN SELECT * FROM jsonb_array_elements(COALESCE(p_payload -> 'warnings', '[]'::jsonb)) LOOP
    INSERT INTO app.inspection_warning (
      tenant_id, inspection_id, warning_code, entered_value, response, source)
    VALUES (v_tenant, v_insp, w ->> 'code', w ->> 'entered_value', w ->> 'response', 'CLIENT');
  END LOOP;
  v_odo := (p_payload ->> 'odometer_km')::bigint;
  IF v_odo IS NOT NULL THEN
    BEGIN
      INSERT INTO app.vehicle_odometer_reading (
        tenant_id, vehicle_id, reading_date, odometer_km, source, inspection_id)
      VALUES (
        v_tenant, v_vehicle,
        ((p_payload ->> 'submitted_at')::timestamptz AT TIME ZONE 'UTC')::date,
        v_odo, 'INSPECTION', v_insp);
    EXCEPTION
      WHEN SQLSTATE 'TY001' OR SQLSTATE 'TY002' OR unique_violation THEN
        INSERT INTO app.inspection_warning (
          tenant_id, inspection_id, warning_code, entered_value, response, source)
        VALUES (v_tenant, v_insp, 'DR-020', v_odo::text, NULL, 'SERVER');
    END;
  END IF;
  IF v_task IS NOT NULL THEN
    UPDATE app.inspection_task k
       SET state = 'COMPLETED', completed_inspection_id = v_insp
     WHERE k.tenant_id = v_tenant AND k.id = v_task AND k.state = 'OPEN'
       AND app.inspection_read_unit(v_tenant, v_insp, k.vehicle_id);
  END IF;
  SELECT t.timezone INTO v_tz FROM app.tenant t WHERE t.id = v_tenant;
  UPDATE app.inspection_task k
     SET state = 'COMPLETED', completed_inspection_id = v_insp
   WHERE k.tenant_id = v_tenant AND k.state = 'OPEN'
     AND k.vehicle_id IN (SELECT r.vehicle_id FROM app.reading r
                           WHERE r.tenant_id = v_tenant AND r.inspection_id = v_insp)
     AND k.created_at <= (p_payload ->> 'submitted_at')::timestamptz
     AND (k.due_at AT TIME ZONE v_tz)::date
         <= ((p_payload ->> 'submitted_at')::timestamptz AT TIME ZONE v_tz)::date;

  inspection_id := v_insp; created := true; RETURN NEXT;
END $function$;

REVOKE ALL ON FUNCTION app.submit_inspection FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.submit_inspection TO app_rw;

CREATE OR REPLACE FUNCTION app.target_pressure_is_not_backdated()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
BEGIN
  IF NEW.effective_from = '-infinity' THEN
    IF EXISTS (SELECT 1 FROM app.target_pressure p
                WHERE p.tenant_id = NEW.tenant_id
                  AND (p.size_id IS NULL OR NEW.size_id IS NULL OR p.size_id = NEW.size_id)
                  AND (p.axle_class IS NULL OR NEW.axle_class IS NULL OR p.axle_class = NEW.axle_class)) THEN
      RAISE EXCEPTION USING ERRCODE = 'TY023',
        MESSAGE = 'a target_pressure row of this fleet already covers part of this scope; only a row no other overlaps may be dated -infinity, so date this one now or later';
    END IF;
  ELSIF NEW.effective_from < now() THEN
    RAISE EXCEPTION USING ERRCODE = 'TY023',
      MESSAGE = 'a target_pressure row is never dated before the transaction that writes it; date it now or later';
  END IF;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION app.tenant_day_end(p_timezone text, p_on date)
 RETURNS timestamp with time zone
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT ((p_on + 1)::timestamp AT TIME ZONE p_timezone) - interval '1 microsecond'
$function$;

CREATE OR REPLACE FUNCTION app.tenant_ts_text(p_at timestamp with time zone, p_exact boolean DEFAULT false)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  tz  text;
  off interval;
  fmt text;
BEGIN
  IF NOT isfinite(p_at) THEN
    RETURN p_at::text;
  END IF;
  SELECT t.timezone INTO tz FROM app.tenant t WHERE t.id = app.current_tenant_id();
  IF p_exact THEN
    off := (p_at AT TIME ZONE tz) - (p_at AT TIME ZONE 'UTC');
    -- An offset can hold seconds, as Africa/Monrovia's did until 1972, so they are
    -- printed where present.
    fmt := CASE WHEN extract(second FROM off) = 0 THEN 'HH24:MI' ELSE 'HH24:MI:SS' END;
    RETURN rtrim(rtrim(to_char(p_at AT TIME ZONE tz, 'YYYY-MM-DD HH24:MI:SS.US'), '0'), '.')
        || CASE WHEN off < interval '0' THEN '-' || to_char(-off, fmt)
                ELSE '+' || to_char(off, fmt) END;
  END IF;
  RETURN to_char(p_at AT TIME ZONE tz, 'YYYY-MM-DD HH24:MI');
END $function$;

REVOKE ALL ON FUNCTION app.tenant_ts_text FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.tenant_ts_text TO app_rw, app_writer;

CREATE OR REPLACE FUNCTION app.threshold_policy_is_not_backdated()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
BEGIN
  IF NEW.effective_from = '-infinity' THEN
    IF EXISTS (SELECT 1 FROM app.threshold_policy p
                WHERE p.tenant_id = NEW.tenant_id
                  AND p.operating_group_id IS NOT DISTINCT FROM NEW.operating_group_id
                  AND p.axle_class IS NOT DISTINCT FROM NEW.axle_class) THEN
      RAISE EXCEPTION USING ERRCODE = 'TY023',
        MESSAGE = 'this scope already has a threshold policy; only its first row may be the -infinity baseline';
    END IF;
  ELSIF NEW.effective_from < now() THEN
    RAISE EXCEPTION USING ERRCODE = 'TY023',
      MESSAGE = 'a threshold policy row takes effect when it is written or later, never earlier';
  END IF;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION app.tread_value(governing_mm numeric, removal_threshold_mm numeric, rand_per_mm numeric)
 RETURNS numeric
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT CASE WHEN governing_mm IS NOT NULL AND removal_threshold_mm IS NOT NULL AND rand_per_mm IS NOT NULL
              THEN round(GREATEST(0, (governing_mm - removal_threshold_mm) * rand_per_mm), 2) END
$function$;

CREATE OR REPLACE FUNCTION app.trip_start_blockers(p_motive uuid, p_add_trailers uuid[] DEFAULT '{}'::uuid[])
 RETURNS TABLE(task_id uuid, vehicle_id uuid, fleet_number text, due_at timestamp with time zone, due_on date, walk_order integer)
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
  WITH zone AS (
    SELECT t.timezone AS tz FROM app.tenant t WHERE t.id = app.current_tenant_id()),
  rig AS (
    SELECT cm.vehicle_id, cm.sequence
      FROM app.combination c
      JOIN app.combination_member cm ON cm.tenant_id = c.tenant_id AND cm.combination_id = c.id
     WHERE c.tenant_id = app.current_tenant_id() AND c.motive_vehicle_id = p_motive
       AND c.effective_to IS NULL AND cm.vehicle_id <> p_motive),
  units AS (
    SELECT DISTINCT ON (x.vehicle_id) x.vehicle_id, x.walk_order
      FROM (SELECT p_motive AS vehicle_id, 1 AS walk_order
            UNION ALL
            SELECT r.vehicle_id, r.sequence FROM rig r
            UNION ALL
            SELECT a.id, (SELECT COALESCE(max(r.sequence), 1) FROM rig r) + a.ord::int
              FROM unnest(COALESCE(p_add_trailers, '{}'::uuid[])) WITH ORDINALITY a(id, ord)
              JOIN app.vehicle av ON av.tenant_id = app.current_tenant_id() AND av.id = a.id
             WHERE av.unit_kind = 'TRAILER'
               AND NOT EXISTS (SELECT 1
                                 FROM app.combination_member cm
                                 JOIN app.combination c ON c.tenant_id = cm.tenant_id AND c.id = cm.combination_id
                                WHERE cm.tenant_id = app.current_tenant_id() AND cm.vehicle_id = a.id
                                  AND cm.vehicle_id <> c.motive_vehicle_id AND c.effective_to IS NULL)) x
     ORDER BY x.vehicle_id, x.walk_order)
  SELECT k.id, k.vehicle_id, v.fleet_number, k.due_at, (k.due_at AT TIME ZONE z.tz)::date, u.walk_order
    FROM units u
    CROSS JOIN zone z
    JOIN app.inspection_task k ON k.tenant_id = app.current_tenant_id()
     AND k.vehicle_id = u.vehicle_id AND k.state = 'OPEN'
    JOIN app.vehicle v ON v.tenant_id = k.tenant_id AND v.id = k.vehicle_id
   WHERE (app.required_setting(app.current_tenant_id(), 'due_inspection_blocks_trip', now()) #>> '{}')::boolean
     AND (k.due_at AT TIME ZONE z.tz)::date <= app.tenant_today(z.tz)
   ORDER BY u.walk_order, k.due_at, k.id
$function$;

CREATE OR REPLACE FUNCTION app.tyre_valuation_asof(p_as_at date)
 RETURNS TABLE(tenant_id uuid, tyre_id uuid, display_code text, size_name text, brand_name text, pattern_name text, status app.tyre_status, retread_count integer, state app.tyre_state, vehicle_id uuid, fleet_number text, position_code text, depot_id uuid, depot_name text, current_tread_mm numeric, tread_source text, read_at timestamp with time zone, rand_per_mm numeric, removal_threshold_mm numeric, cost_source app.cost_source, valuation_basis text, tread_value numeric, casing_value numeric, casing_basis text, total_value numeric, stale boolean)
 LANGUAGE sql
 STABLE
AS $function$
  SELECT t.tenant_id,
         t.id,
         t.display_code,
         sz.name,
         b.name,
         pt.name,
         t.status,
         t.retread_count,
         t.state,
         f.vehicle_id,
         v.fleet_number,
         pos.code,
         COALESCE(v.home_depot_id, t.current_depot_id),
         d.name,
         COALESCE(lr.governing_tread_mm, fb.mm),
         CASE WHEN lr.governing_tread_mm IS NOT NULL THEN 'READING'
              WHEN fb.mm                 IS NOT NULL THEN 'AUDIT' END,
         lr.submitted_at,
         t.rand_per_mm,
         thr.mm,
         t.cost_source,
         CASE WHEN tv.val IS NULL THEN 'UNVALUED'
              WHEN t.cost_source = 'INVOICE' THEN 'ACTUAL'
              ELSE 'ESTIMATED' END,
         tv.val,
         cas.value,
         cas.basis,
         tv.val + cas.value,
         CASE WHEN lr.submitted_at IS NOT NULL AND st.days IS NOT NULL
              THEN (p_as_at - (lr.submitted_at AT TIME ZONE 'UTC')::date) > st.days END
    FROM app.tyre t
    CROSS JOIN LATERAL (SELECT ((p_as_at + 1)::timestamp AT TIME ZONE 'UTC') AS ts) bound
    CROSS JOIN LATERAL (
         SELECT CASE WHEN t.last_tread_at IS NULL OR t.last_tread_at < bound.ts
                     THEN t.last_tread_mm END AS mm) fb
    CROSS JOIN LATERAL (SELECT app.removal_threshold_mm_for(t.tenant_id, bound.ts) AS mm OFFSET 0) thr
    LEFT JOIN LATERAL (
         SELECT (c.value #>> '{}')::int AS days
           FROM app.configuration c
          WHERE c.tenant_id = t.tenant_id
            AND c.key = 'reading_staleness_days'
            AND c.effective_from < bound.ts
          ORDER BY c.effective_from DESC
          LIMIT 1) st ON true
    LEFT JOIN app.tyre_size    sz ON sz.id = t.size_id
    LEFT JOIN app.tyre_brand   b  ON b.id  = t.brand_id
    LEFT JOIN app.tyre_pattern pt ON pt.id = t.pattern_id
    LEFT JOIN app.fitment f ON f.tenant_id = t.tenant_id AND f.tyre_id = t.id AND f.fitted_at < bound.ts
                           AND (f.removed_at IS NULL OR f.removed_at >= bound.ts)
    LEFT JOIN app.vehicle  v   ON v.id   = f.vehicle_id
    LEFT JOIN app.position pos ON pos.id = f.position_id
    LEFT JOIN app.depot    d   ON d.id   = COALESCE(v.home_depot_id, t.current_depot_id)
    LEFT JOIN LATERAL (
         SELECT r.governing_tread_mm, i.submitted_at
           FROM app.reading r
           JOIN app.inspection i ON i.id = r.inspection_id
          WHERE r.tenant_id = t.tenant_id
            AND r.tyre_id = t.id
            AND i.state <> 'VOIDED'
            AND r.governing_tread_mm IS NOT NULL
            AND i.submitted_at < bound.ts
          ORDER BY i.submitted_at DESC, i.received_at DESC, i.id
          LIMIT 1) lr ON true
    CROSS JOIN LATERAL (
         SELECT app.tread_value(COALESCE(lr.governing_tread_mm, fb.mm), thr.mm, t.rand_per_mm) AS val) tv
    LEFT JOIN LATERAL (
         SELECT c.value, c.source
           FROM app.casing_valuation c
          WHERE c.tenant_id = t.tenant_id
            AND c.tyre_id = t.id
            AND c.effective_from <= p_as_at
          ORDER BY c.effective_from DESC, c.recorded_at DESC
          LIMIT 1) cv ON true
    LEFT JOIN LATERAL (
         SELECT e.estimated_value
           FROM app.casing_estimate_by_size e
          WHERE e.tenant_id = t.tenant_id
            AND e.size_id = t.size_id
            AND e.effective_from <= p_as_at
          ORDER BY e.effective_from DESC
          LIMIT 1) est ON true
    CROSS JOIN LATERAL (
         SELECT COALESCE(cv.value, est.estimated_value, t.casing_value) AS value,
                CASE WHEN cv.value IS NOT NULL THEN
                       CASE WHEN cv.source = 'RETREADER' THEN 'ACTUAL' ELSE 'ESTIMATED' END
                     WHEN est.estimated_value IS NOT NULL THEN 'ESTIMATED'
                     WHEN t.casing_value IS NOT NULL THEN 'AUDIT'
                     ELSE 'UNVALUED' END AS basis) cas
$function$;

CREATE OR REPLACE FUNCTION app.unit_has_history(p_vehicle uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
  SELECT EXISTS (SELECT 1 FROM app.fitment    f WHERE f.vehicle_id = p_vehicle)
      OR EXISTS (SELECT 1 FROM app.inspection i WHERE i.vehicle_id = p_vehicle)
      OR EXISTS (SELECT 1 FROM app.reading    r WHERE r.vehicle_id = p_vehicle)
$function$;

CREATE OR REPLACE VIEW app.v_dual_mate_ranking WITH (security_invoker = true) AS
SELECT dm.tenant_id,
    dm.vehicle_id,
    v.fleet_number,
    dm.inspection_id,
    dm.axle_number,
    dm.side,
    dm.outer_position,
    dm.inner_position,
    dm.outer_mm,
    dm.inner_mm,
    dm.difference_mm,
    rank() OVER (PARTITION BY dm.tenant_id ORDER BY dm.difference_mm DESC)::integer AS rank
   FROM app.v_dual_mate_difference dm
     JOIN app.v_latest_unit_inspection l ON l.tenant_id = dm.tenant_id AND l.vehicle_id = dm.vehicle_id AND l.inspection_id = dm.inspection_id
     JOIN app.vehicle v ON v.id = dm.vehicle_id;

CREATE OR REPLACE VIEW app.v_estate_valuation WITH (security_invoker = true) AS
SELECT tenant_id,
    level,
    key_name,
    location_class,
    tyre_count,
    actual_count,
    estimated_count,
    unvalued_count,
    casing_unvalued_count,
    tread_value,
    casing_value,
    total_value,
    casing_actual_count,
    casing_estimated_count,
    casing_audit_count
   FROM app.estate_valuation((now() AT TIME ZONE 'UTC'::text)::date) e;

CREATE OR REPLACE VIEW app.v_latest_reading WITH (security_invoker = true) AS
SELECT d.reading_id,
    d.tenant_id,
    d.inspection_id,
    d.submitted_at,
    d.odometer,
    d.vehicle_id,
    d.fleet_number,
    d.registration,
    d.position_code,
    d.sequence,
    d.axle_number,
    d.axle_class,
    d.side,
    d.slot,
    d.is_spare,
    d.unit_label,
    d.tyre_id,
    d.governing_tread_mm,
    d.width_spread_mm,
    d.measurements,
    d.pressure_kpa,
    d.damage_flag,
    d.note,
    d.orientation_known,
    r.pressure_temperature,
    t.size_id,
    v.home_depot_id AS depot_id,
    r.damage_type
   FROM app.v_reading_detail d
     JOIN app.v_latest_unit_inspection l ON l.tenant_id = d.tenant_id AND l.vehicle_id = d.vehicle_id AND l.inspection_id = d.inspection_id
     JOIN app.reading r ON r.id = d.reading_id
     JOIN app.vehicle v ON v.id = d.vehicle_id
     LEFT JOIN app.tyre t ON t.id = d.tyre_id;

CREATE OR REPLACE VIEW app.v_exception WITH (security_invoker = true) AS
WITH lr AS (
         SELECT d.reading_id,
            d.tenant_id,
            d.inspection_id,
            d.submitted_at,
            d.odometer,
            d.vehicle_id,
            d.fleet_number,
            d.registration,
            d.position_code,
            d.sequence,
            d.axle_number,
            d.axle_class,
            d.side,
            d.slot,
            d.is_spare,
            d.unit_label,
            d.tyre_id,
            d.governing_tread_mm,
            d.width_spread_mm,
            d.measurements,
            d.pressure_kpa,
            d.damage_flag,
            d.note,
            d.orientation_known,
            d.pressure_temperature,
            d.size_id,
            d.depot_id,
            d.damage_type,
            (thr.p).retread_threshold_mm AS retread_threshold_mm,
            (thr.p).warning_threshold_mm AS warning_threshold_mm,
            (tgt.p).target_kpa AS target_kpa,
            (tgt.p).warn_under_pct AS warn_under_pct,
            (tgt.p).critical_under_pct AS critical_under_pct,
                CASE
                    WHEN (tgt.p).target_kpa > 0 AND d.pressure_kpa IS NOT NULL THEN d.pressure_kpa::numeric * 100.0 / (tgt.p).target_kpa::numeric
                    ELSE NULL::numeric
                END AS pct,
            (app.config_for(d.tenant_id, 'width_spread_warn_mm'::text, d.submitted_at) #>> '{}'::text[])::numeric AS spread_warn_mm
           FROM app.v_latest_reading d
             CROSS JOIN LATERAL ( SELECT app.threshold_policy_for(d.tenant_id, NULL::uuid, NULL::app.axle_class, d.submitted_at) AS p
                 OFFSET 0) thr
             CROSS JOIN LATERAL ( SELECT app.target_pressure_for(d.tenant_id, d.size_id, d.axle_class, d.submitted_at) AS p
                 OFFSET 0) tgt
        ), found AS (
         SELECT l.tenant_id,
            'FR-EXC-020'::text AS rule_code,
            'TYRE'::text AS subject_type,
            l.tyre_id AS subject_id,
            l.vehicle_id,
            l.fleet_number,
            l.unit_label,
            l.depot_id,
            l.axle_class,
            l.position_code,
            NULL::text AS position_code_2,
            l.is_spare,
            l.tyre_id,
            l.inspection_id,
            l.submitted_at AS observed_at,
            l.governing_tread_mm AS measure_mm,
            NULL::numeric AS measure_pct,
            l.retread_threshold_mm AS threshold_mm,
            NULL::numeric AS threshold_pct,
            jsonb_build_object('measurements', l.measurements, 'pressure_kpa', l.pressure_kpa, 'target_kpa', l.target_kpa, 'pressure_temperature', l.pressure_temperature) AS detail
           FROM lr l
          WHERE NOT l.is_spare AND l.tyre_id IS NOT NULL AND l.governing_tread_mm <= l.retread_threshold_mm
        UNION ALL
         SELECT l.tenant_id,
            'FR-EXC-038'::text,
            'TYRE'::text,
            l.tyre_id,
            l.vehicle_id,
            l.fleet_number,
            l.unit_label,
            l.depot_id,
            l.axle_class,
            l.position_code,
            NULL::text,
            l.is_spare,
            l.tyre_id,
            l.inspection_id,
            l.submitted_at,
            l.governing_tread_mm,
            NULL::numeric,
            l.retread_threshold_mm,
            NULL::numeric,
            jsonb_build_object('measurements', l.measurements, 'pressure_kpa', l.pressure_kpa, 'target_kpa', l.target_kpa, 'pressure_temperature', l.pressure_temperature) AS jsonb_build_object
           FROM lr l
          WHERE l.is_spare AND l.tyre_id IS NOT NULL AND l.governing_tread_mm <= l.retread_threshold_mm
        UNION ALL
         SELECT l.tenant_id,
            'FR-EXC-021'::text,
            'TYRE'::text,
            l.tyre_id,
            l.vehicle_id,
            l.fleet_number,
            l.unit_label,
            l.depot_id,
            l.axle_class,
            l.position_code,
            NULL::text,
            l.is_spare,
            l.tyre_id,
            l.inspection_id,
            l.submitted_at,
            l.governing_tread_mm,
            NULL::numeric,
            l.warning_threshold_mm,
            NULL::numeric,
            jsonb_build_object('measurements', l.measurements, 'removal_threshold_mm', l.retread_threshold_mm) AS jsonb_build_object
           FROM lr l
          WHERE NOT l.is_spare AND l.tyre_id IS NOT NULL AND l.governing_tread_mm > l.retread_threshold_mm AND l.governing_tread_mm < l.warning_threshold_mm
        UNION ALL
         SELECT l.tenant_id,
            'FR-EXC-022'::text,
            'TYRE'::text,
            l.tyre_id,
            l.vehicle_id,
            l.fleet_number,
            l.unit_label,
            l.depot_id,
            l.axle_class,
            l.position_code,
            NULL::text,
            l.is_spare,
            l.tyre_id,
            l.inspection_id,
            l.submitted_at,
            NULL::numeric,
            l.pct,
            NULL::numeric,
            100::numeric - l.critical_under_pct,
            jsonb_build_object('pressure_kpa', l.pressure_kpa, 'target_kpa', l.target_kpa, 'pressure_temperature', l.pressure_temperature) AS jsonb_build_object
           FROM lr l
          WHERE l.tyre_id IS NOT NULL AND l.pct < (100::numeric - l.critical_under_pct)
        UNION ALL
         SELECT l.tenant_id,
            'FR-EXC-023'::text,
            'TYRE'::text,
            l.tyre_id,
            l.vehicle_id,
            l.fleet_number,
            l.unit_label,
            l.depot_id,
            l.axle_class,
            l.position_code,
            NULL::text,
            l.is_spare,
            l.tyre_id,
            l.inspection_id,
            l.submitted_at,
            NULL::numeric,
            l.pct,
            NULL::numeric,
            100::numeric - l.warn_under_pct,
            jsonb_build_object('pressure_kpa', l.pressure_kpa, 'target_kpa', l.target_kpa, 'pressure_temperature', l.pressure_temperature) AS jsonb_build_object
           FROM lr l
          WHERE l.tyre_id IS NOT NULL AND l.pct >= (100::numeric - l.critical_under_pct) AND l.pct < (100::numeric - l.warn_under_pct)
        UNION ALL
         SELECT l.tenant_id,
            'FR-EXC-035'::text,
            'TYRE'::text,
            l.tyre_id,
            l.vehicle_id,
            l.fleet_number,
            l.unit_label,
            l.depot_id,
            l.axle_class,
            l.position_code,
            NULL::text,
            l.is_spare,
            l.tyre_id,
            l.inspection_id,
            l.submitted_at,
            l.width_spread_mm,
            NULL::numeric,
            l.spread_warn_mm,
            NULL::numeric,
            jsonb_build_object('measurements', l.measurements, 'orientation_known', l.orientation_known) AS jsonb_build_object
           FROM lr l
          WHERE l.tyre_id IS NOT NULL AND l.width_spread_mm >= l.spread_warn_mm
        UNION ALL
         SELECT l.tenant_id,
            'FR-EXC-028'::text,
            'TYRE'::text,
            l.tyre_id,
            l.vehicle_id,
            l.fleet_number,
            l.unit_label,
            l.depot_id,
            l.axle_class,
            l.position_code,
            NULL::text,
            l.is_spare,
            l.tyre_id,
            l.inspection_id,
            l.submitted_at,
            NULL::numeric,
            NULL::numeric,
            NULL::numeric,
            NULL::numeric,
            jsonb_build_object('damage_type', l.damage_type, 'note', l.note) AS jsonb_build_object
           FROM lr l
          WHERE l.tyre_id IS NOT NULL AND l.damage_flag
        UNION ALL
         SELECT o.tenant_id,
            'FR-EXC-036'::text,
            'POSITION_PAIR'::text,
            o.tyre_id,
            o.vehicle_id,
            o.fleet_number,
            o.unit_label,
            o.depot_id,
            o.axle_class,
            o.position_code,
            i2.position_code,
            false,
            o.tyre_id,
            o.inspection_id,
            o.submitted_at,
            diff.mm,
            NULL::numeric,
            cfg.warn_mm,
            NULL::numeric,
            jsonb_build_object('outer_mm', o.governing_tread_mm, 'inner_mm', i2.governing_tread_mm, 'tyre_id_2', i2.tyre_id) AS jsonb_build_object
           FROM lr o
             JOIN lr i2 ON i2.inspection_id = o.inspection_id AND i2.vehicle_id = o.vehicle_id AND i2.axle_number = o.axle_number AND i2.side = o.side AND i2.slot = 'INNER'::app.fitment_slot
             CROSS JOIN LATERAL ( SELECT abs(o.governing_tread_mm - i2.governing_tread_mm) AS mm) diff
             CROSS JOIN LATERAL ( SELECT (app.config_for(o.tenant_id, 'dual_mate_warn_mm'::text, o.submitted_at) #>> '{}'::text[])::numeric AS warn_mm
                 OFFSET 0) cfg
          WHERE o.slot = 'OUTER'::app.fitment_slot AND o.tyre_id IS NOT NULL AND diff.mm >= cfg.warn_mm
        UNION ALL
         SELECT i.tenant_id,
            'FR-EXC-039'::text,
            'VEHICLE'::text,
            i.vehicle_id,
            i.vehicle_id,
            v.fleet_number,
            NULL::text,
            v.home_depot_id,
            NULL::app.axle_class,
            NULL::text,
            NULL::text,
            false,
            NULL::uuid,
            i.id,
            i.submitted_at,
            NULL::numeric,
            NULL::numeric,
            NULL::numeric,
            NULL::numeric,
            jsonb_build_object('readings_with_pressure', a.readings_with_pressure, 'distinct_values', a.distinct_values) AS jsonb_build_object
           FROM app.v_pressure_uniformity_anomaly a
             JOIN app.inspection i ON i.id = a.inspection_id
             JOIN app.v_latest_unit_inspection l ON l.tenant_id = i.tenant_id AND l.vehicle_id = i.vehicle_id AND l.inspection_id = i.id
             JOIN app.vehicle v ON v.id = i.vehicle_id
          WHERE a.suspected_transcription
        )
 SELECT f.tenant_id,
    f.rule_code,
    er.name AS rule_name,
    er.severity,
    er.severity = 'CRITICAL'::app.severity AS urgent,
    f.subject_type,
    f.subject_id,
    f.vehicle_id,
    f.fleet_number,
    f.unit_label,
    f.depot_id,
    f.axle_class,
    f.position_code,
    f.position_code_2,
    f.is_spare,
    f.tyre_id,
    t.display_code,
    f.inspection_id,
    f.observed_at,
    f.measure_mm,
    f.measure_pct,
    f.threshold_mm,
    f.threshold_pct,
    f.detail,
    f.tyre_id IS NOT NULL AND NOT (EXISTS ( SELECT 1
           FROM app.fitment ft
             JOIN app."position" p ON p.id = ft.position_id
          WHERE ft.tyre_id = f.tyre_id AND ft.vehicle_id = f.vehicle_id AND ft.removed_at IS NULL AND p.code = f.position_code)) AS resolved_by_fitment
   FROM found f
     JOIN app.exception_rule er ON er.tenant_id = f.tenant_id AND er.code = f.rule_code AND er.enabled
     LEFT JOIN app.tyre t ON t.id = f.tyre_id;

CREATE OR REPLACE VIEW app.v_fitted_tread WITH (security_invoker = true) AS
SELECT t.tenant_id,
    t.id AS tyre_id,
    t.display_code,
    t.status,
    v.id AS vehicle_id,
    v.fleet_number,
    d.id AS depot_id,
    d.name AS depot_name,
    pos.code AS position_code,
    pos.is_spare,
    lr.governing_tread_mm AS current_tread_mm,
    lr.submitted_at AS read_at
   FROM app.tyre t
     JOIN app.fitment f ON f.tyre_id = t.id AND f.removed_at IS NULL
     JOIN app.vehicle v ON v.id = f.vehicle_id
     JOIN app."position" pos ON pos.id = f.position_id
     LEFT JOIN app.depot d ON d.id = v.home_depot_id
     LEFT JOIN LATERAL ( SELECT r.governing_tread_mm,
            i.submitted_at
           FROM app.reading r
             JOIN app.inspection i ON i.id = r.inspection_id
          WHERE r.tyre_id = t.id AND i.state <> 'VOIDED'::app.inspection_state AND r.governing_tread_mm IS NOT NULL
          ORDER BY i.submitted_at DESC, i.received_at DESC, i.id
         LIMIT 1) lr ON true;

CREATE OR REPLACE VIEW app.v_irregular_wear_ranking WITH (security_invoker = true) AS
SELECT f.tenant_id,
    f.tyre_id,
    f.display_code,
    f.vehicle_id,
    f.fleet_number,
    f.position_code,
    f.is_spare,
    lr.inspection_id,
    lr.submitted_at,
    lr.width_spread_mm,
    lr.measurements,
    lr.orientation_known,
    rank() OVER (PARTITION BY f.tenant_id ORDER BY lr.width_spread_mm DESC)::integer AS rank
   FROM app.v_fitted_tread f
     JOIN LATERAL ( SELECT rd.inspection_id,
            rd.submitted_at,
            rd.width_spread_mm,
            rd.measurements,
            rd.orientation_known
           FROM app.v_reading_detail rd
             JOIN app.inspection i ON i.id = rd.inspection_id
          WHERE rd.tyre_id = f.tyre_id
          ORDER BY i.submitted_at DESC, i.received_at DESC, i.id
         LIMIT 1) lr ON true
  WHERE lr.width_spread_mm IS NOT NULL;

CREATE OR REPLACE VIEW app.v_spare_tyre_age WITH (security_invoker = true) AS
SELECT t.tenant_id,
    t.id AS tyre_id,
    t.display_code,
    f.vehicle_id,
    v.fleet_number,
    p.code AS position_code,
    t.received_date,
    app.tenant_today(tn.timezone) - t.received_date AS age_days,
    COALESCE(lr.measured_at, t.last_tread_at) AS last_measured_at,
        CASE
            WHEN lr.measured_at IS NOT NULL THEN 'READING'::text
            WHEN t.last_tread_at IS NOT NULL THEN 'AUDIT'::text
            ELSE NULL::text
        END AS measured_source,
    app.tenant_today(tn.timezone) - app.tenant_today(tn.timezone, COALESCE(lr.measured_at, t.last_tread_at)) AS days_since_measured,
    COALESCE(lr.governing_tread_mm, t.last_tread_mm) AS current_tread_mm
   FROM app.tyre t
     JOIN app.tenant tn ON tn.id = t.tenant_id
     JOIN app.fitment f ON f.tyre_id = t.id AND f.removed_at IS NULL
     JOIN app."position" p ON p.id = f.position_id
     JOIN app.vehicle v ON v.id = f.vehicle_id
     LEFT JOIN LATERAL ( SELECT i.submitted_at AS measured_at,
            r.governing_tread_mm
           FROM app.reading r
             JOIN app.inspection i ON i.id = r.inspection_id
          WHERE r.tyre_id = t.id AND i.state <> 'VOIDED'::app.inspection_state AND r.governing_tread_mm IS NOT NULL
          ORDER BY i.submitted_at DESC, i.received_at DESC, i.id
         LIMIT 1) lr ON true
  WHERE p.is_spare;

CREATE OR REPLACE VIEW app.v_tenant_consent_current WITH (security_invoker = true) AS
SELECT DISTINCT ON (tenant_id, purpose_code) tenant_id,
    purpose_code,
    granted,
    notice_version,
    actor_id,
    occurred_at,
    created_at
   FROM app.tenant_consent c
  ORDER BY tenant_id, purpose_code, occurred_at DESC;

CREATE OR REPLACE VIEW app.v_tread_summary WITH (security_invoker = true) AS
SELECT tenant_id,
        CASE
            WHEN GROUPING(fleet_number) = 0 THEN 'VEHICLE'::text
            WHEN GROUPING(depot_name) = 0 THEN 'DEPOT'::text
            ELSE 'TENANT'::text
        END AS level,
    COALESCE(fleet_number, depot_name) AS key_name,
        CASE
            WHEN GROUPING(is_spare) = 1 THEN 'ALL'::text
            WHEN is_spare THEN 'SPARE'::text
            ELSE 'RUNNING'::text
        END AS position_class,
    count(*)::integer AS tyre_count,
    sum(current_tread_mm) AS total_tread_mm,
    round(avg(current_tread_mm), 2) AS avg_tread_mm,
    depot_id
   FROM app.v_fitted_tread
  WHERE current_tread_mm IS NOT NULL
  GROUP BY tenant_id, GROUPING SETS ((fleet_number), (depot_id, depot_name), ()), ROLLUP(is_spare);

CREATE OR REPLACE VIEW app.v_tyre_register WITH (security_invoker = true) AS
SELECT t.tenant_id,
    t.id AS tyre_id,
    t.display_code,
    t.state,
    app.disposals_allowed(t.state) AS disposals,
    t.status,
    t.retread_count,
    s.name AS size_name,
    b.name AS brand_name,
    p.name AS pattern_name,
    t.received_date,
    aw.tyre_id IS NOT NULL AS awaiting_cost,
    m.tyre_id IS NOT NULL AS code_to_mark,
    t.purchase_price,
    t.rand_per_mm,
    tv.casing_value,
    t.cost_source,
        CASE
            WHEN (EXISTS ( SELECT 1
               FROM app.retread_job j
              WHERE j.tyre_id = t.id AND j.returned_at IS NOT NULL AND j.casing_accepted)) THEN 'RETREAD_COST'::text
            ELSE t.cost_source::text
        END AS rate_basis,
    tv.casing_basis,
    t.receipt_id,
    d.id AS depot_id,
    d.name AS depot_name
   FROM app.tyre t
     LEFT JOIN app.tyre_size s ON s.id = t.size_id
     LEFT JOIN app.tyre_brand b ON b.id = t.brand_id
     LEFT JOIN app.tyre_pattern p ON p.id = t.pattern_id
     LEFT JOIN app.v_tyre_awaiting_cost aw ON aw.tyre_id = t.id
     LEFT JOIN app.v_tyre_code_to_mark m ON m.tyre_id = t.id
     LEFT JOIN app.v_tyre_valuation tv ON tv.tyre_id = t.id
     LEFT JOIN app.depot d ON d.id = t.current_depot_id AND (t.state <> ALL (ARRAY['SCRAPPED'::app.tyre_state, 'SOLD'::app.tyre_state, 'LOST'::app.tyre_state])) AND (t.state <> 'IN_STOCK'::app.tyre_state OR (d.type = ANY (ARRAY['DEPOT'::app.depot_type, 'STORE'::app.depot_type])));

CREATE OR REPLACE FUNCTION app.capture_start_ok(p_payload jsonb)
 RETURNS void
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
BEGIN
  IF (p_payload ->> 'started_at') IS NULL THEN
    RAISE EXCEPTION 'the payload carries no started_at' USING ERRCODE = 'TY005';
  END IF;
END $function$;

CREATE OR REPLACE FUNCTION app.capture_window(p_payload jsonb)
 RETURNS tstzrange
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
BEGIN
  PERFORM app.capture_start_ok(p_payload);
  IF (p_payload ->> 'submitted_at') IS NULL THEN
    RAISE EXCEPTION 'the payload carries no submitted_at' USING ERRCODE = 'TY005';
  END IF;
  RETURN app.capture_window_between((p_payload ->> 'started_at')::timestamptz,
                                    (p_payload ->> 'submitted_at')::timestamptz);
END $function$;

CREATE OR REPLACE FUNCTION app.capture_window_between(p_started timestamp with time zone, p_until timestamp with time zone)
 RETURNS tstzrange
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
  SELECT tstzrange(least(greatest(p_started, p_until - make_interval(hours => h.hours)), p_until),
                   p_until, '[]')
    FROM (SELECT (app.required_setting(app.current_tenant_id(), 'inspection_max_duration_hours', now())
                  #>> '{}')::int AS hours) h
$function$;

CREATE OR REPLACE VIEW app.v_tread_distribution WITH (security_invoker = true) AS
WITH counted AS (
         SELECT f.tenant_id,
                CASE
                    WHEN GROUPING(f.fleet_number) = 0 THEN 'VEHICLE'::text
                    WHEN GROUPING(f.depot_name) = 0 THEN 'DEPOT'::text
                    ELSE 'TENANT'::text
                END AS level,
            COALESCE(f.fleet_number, f.depot_name) AS key_name,
                CASE
                    WHEN GROUPING(f.is_spare) = 1 THEN 'ALL'::text
                    WHEN f.is_spare THEN 'SPARE'::text
                    ELSE 'RUNNING'::text
                END AS position_class,
            bnd_1.ordinal AS band_ordinal,
            count(*)::integer AS tyre_count
           FROM app.v_fitted_tread f
             CROSS JOIN LATERAL app.tread_band_list(app.config_for(f.tenant_id, 'tread_bands'::text, (((now() AT TIME ZONE 'UTC'::text)::date + 1)::timestamp without time zone AT TIME ZONE 'UTC'::text))) bnd_1(ordinal, lower_mm, upper_exclusive_mm, label)
          WHERE f.current_tread_mm IS NOT NULL AND f.current_tread_mm >= bnd_1.lower_mm AND (bnd_1.upper_exclusive_mm IS NULL OR f.current_tread_mm < bnd_1.upper_exclusive_mm)
          GROUP BY f.tenant_id, GROUPING SETS ((f.fleet_number), (f.depot_id, f.depot_name), ()), ROLLUP(f.is_spare), bnd_1.ordinal
        )
 SELECT s.tenant_id,
    s.level,
    s.key_name,
    s.position_class,
    bnd.ordinal AS band_ordinal,
    bnd.label AS band_label,
    bnd.lower_mm,
    bnd.upper_exclusive_mm,
    COALESCE(c.tyre_count, 0) AS tyre_count,
    round(COALESCE(c.tyre_count, 0)::numeric * 100.0 / s.tyre_count::numeric, 2) AS pct_of_group,
    s.depot_id
   FROM app.v_tread_summary s
     CROSS JOIN LATERAL app.tread_band_list(app.config_for(s.tenant_id, 'tread_bands'::text, (((now() AT TIME ZONE 'UTC'::text)::date + 1)::timestamp without time zone AT TIME ZONE 'UTC'::text))) bnd(ordinal, lower_mm, upper_exclusive_mm, label)
     LEFT JOIN counted c ON c.tenant_id = s.tenant_id AND c.level = s.level AND NOT c.key_name IS DISTINCT FROM s.key_name AND c.position_class = s.position_class AND c.band_ordinal = bnd.ordinal;
