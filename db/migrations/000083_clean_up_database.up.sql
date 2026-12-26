DO $$
DECLARE
  rule record;
  n bigint;
  broken text[] := '{}';
BEGIN
  PERFORM set_config('row_security', 'off', true);
  FOR rule IN SELECT * FROM (VALUES
      ('casing_estimate_by_size', 'estimated_value'),
      ('casing_valuation',        'value'),
      ('retread_job',             'casing_value'),
      ('retread_job',             'retread_cost'),
      ('tyre',                    'casing_value'),
      ('tyre',                    'purchase_price'),
      ('tyre',                    'rand_per_mm'),
      ('tyre_event',              'proceeds'),
      ('tyre_price_list',         'typical_price'),
      ('valuation_snapshot',      'casing_value'),
      ('valuation_snapshot',      'total_value'),
      ('valuation_snapshot',      'tread_value')) r(tbl, col) LOOP
    EXECUTE format('SELECT count(*) FROM app.%I WHERE %I = ''NaN''', rule.tbl, rule.col) INTO n;
    IF n > 0 THEN
      broken := broken || format('%s rows of app.%s hold NaN in %s', n, rule.tbl, rule.col);
    END IF;
  END LOOP;
  SELECT count(*) INTO n FROM app.fitment
   WHERE (distance_source = 'UNAVAILABLE') <> (distance_km IS NULL);
  IF n > 0 THEN
    broken := broken || format('%s rows of app.fitment hold a distance and a source that disagree', n);
  END IF;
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
      ('photo_jpeg_quality_pct',           '70')) k(key, value)
   WHERE NOT EXISTS (SELECT 1 FROM app.configuration c WHERE c.tenant_id = t.id AND c.key = k.key);
  SELECT count(*) INTO n
    FROM (SELECT c.tenant_id, c.key FROM app.configuration c
           WHERE c.key IN ('submitted_at_future_skew_minutes', 'duplicate_inspection_min_hours',
                           'inspection_max_duration_hours', 'due_inspection_blocks_trip', 'photo_requirement',
                           'photo_max_per_position', 'photo_max_dimension_px', 'photo_jpeg_quality_pct')
           GROUP BY c.tenant_id, c.key
          HAVING min(c.effective_from) >= now()) later;
  IF n > 0 THEN
    RAISE EXCEPTION 'nothing was changed, because % settings of a fleet start only later and have no value today', n;
  END IF;
  PERFORM set_config('row_security', 'on', true);
END $$;

ALTER TABLE app.casing_estimate_by_size
  ADD CONSTRAINT casing_estimate_by_size_estimated_value_not_nan CHECK (estimated_value <> 'NaN');
ALTER TABLE app.casing_valuation
  ADD CONSTRAINT casing_valuation_value_not_nan CHECK (value <> 'NaN');
ALTER TABLE app.retread_job
  ADD CONSTRAINT retread_job_casing_value_not_nan CHECK (casing_value <> 'NaN'),
  ADD CONSTRAINT retread_job_retread_cost_not_nan CHECK (retread_cost <> 'NaN');
ALTER TABLE app.tyre
  ADD CONSTRAINT tyre_casing_value_not_nan CHECK (casing_value <> 'NaN'),
  ADD CONSTRAINT tyre_purchase_price_not_nan CHECK (purchase_price <> 'NaN'),
  ADD CONSTRAINT tyre_rand_per_mm_not_nan CHECK (rand_per_mm <> 'NaN');
ALTER TABLE app.tyre_event
  ADD CONSTRAINT tyre_event_proceeds_not_nan CHECK (proceeds <> 'NaN');
ALTER TABLE app.tyre_price_list
  ADD CONSTRAINT tyre_price_list_typical_price_not_nan CHECK (typical_price <> 'NaN');
ALTER TABLE app.valuation_snapshot
  ADD CONSTRAINT valuation_snapshot_casing_value_not_nan CHECK (casing_value <> 'NaN'),
  ADD CONSTRAINT valuation_snapshot_total_value_not_nan CHECK (total_value <> 'NaN'),
  ADD CONSTRAINT valuation_snapshot_tread_value_not_nan CHECK (tread_value <> 'NaN');

ALTER TABLE app.fitment
  ADD CONSTRAINT distance_is_null_only_when_unavailable
  CHECK ((distance_source = 'UNAVAILABLE') = (distance_km IS NULL));

ALTER TABLE app.display_code_counter
  DROP CONSTRAINT display_code_counter_tenant_id_fkey,
  ADD CONSTRAINT display_code_counter_tenant_id_fkey
  FOREIGN KEY (tenant_id) REFERENCES app.tenant(id) ON DELETE CASCADE;

REVOKE UPDATE ON app.position, app.axle_configuration FROM app_rw;

ALTER TABLE app.inspection
  ALTER COLUMN completeness_pct DROP DEFAULT,
  ALTER COLUMN completeness_pct DROP NOT NULL;

DROP FUNCTION app.removal_forecast_within(date, integer);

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

CREATE OR REPLACE FUNCTION app.disposals_allowed(p_state app.tyre_state)
 RETURNS app.tyre_state[]
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT CASE p_state WHEN 'REMOVED'  THEN '{SCRAPPED,SOLD,LOST}'
                      WHEN 'IN_STOCK' THEN '{SCRAPPED,LOST}'
                      ELSE '{}' END::app.tyre_state[]
$function$;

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
      MESSAGE = format('this tyre''s last recorded movement is %s; a disposal cannot predate it', last_at);
  END IF;

  INSERT INTO app.tyre_event (tenant_id, tyre_id, type, occurred_at,
                              from_state, to_state, reason, proceeds)
  VALUES (app.current_tenant_id(), p_tyre, p_disposal::text, p_occurred,
          cur, p_disposal, why, paid);
  UPDATE app.tyre SET state = p_disposal WHERE id = p_tyre;
END $function$;

CREATE OR REPLACE FUNCTION app.estate_valuation(p_as_at date, p_level text DEFAULT NULL::text, p_depot uuid DEFAULT NULL::uuid, p_own_depots boolean DEFAULT false)
 RETURNS TABLE(tenant_id uuid, level text, key_name text, location_class text, tyre_count bigint, actual_count bigint, estimated_count bigint, unvalued_count bigint, casing_unvalued_count bigint, tread_value numeric, casing_value numeric, total_value numeric, casing_actual_count bigint, casing_estimated_count bigint, casing_audit_count bigint)
 LANGUAGE sql
 STABLE
AS $function$
  SELECT e.*
    FROM (
      SELECT t.tenant_id,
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
       WHERE t.state NOT IN ('SCRAPPED', 'LOST', 'SOLD')
         AND (p_depot IS NULL OR t.depot_id = p_depot)
         AND (NOT p_own_depots OR t.depot_id IN (SELECT a.depot_id FROM app.v_actor_depot a))
       GROUP BY t.tenant_id,
                GROUPING SETS ((t.fleet_number), (t.depot_name), (t.size_name), (t.brand_name), (t.pattern_name),
                               (v.operating_group_id, g.name), ()),
                ROLLUP(t.state)) e
   WHERE p_level IS NULL OR e.level = p_level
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
  stamp := app.tenant_day_instant(p_returned_on);
  IF stamp IS NULL THEN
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
    IF rate >= 100000000 THEN
      RAISE EXCEPTION USING ERRCODE = 'TY014',
        MESSAGE = format('a retread cost of %s over %s mm of usable tread is a rate above what the register carries',
                         cost, tread - thr);
    END IF;
    cap := pol.max_retreads;
    IF cap IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'TY015',
        MESSAGE = format('no retread policy is configured for this fleet on %s', p_returned_on),
        HINT    = 'set max_retreads on the fleet-wide threshold policy (FR-CFG-044)';
    END IF;
    IF ty.retread_count >= cap THEN
      RAISE EXCEPTION USING ERRCODE = 'TY015',
        MESSAGE = format('this casing has been retreaded %s time(s), at a cap of %s; at its cap it is a purchase, not a retread candidate',
                         ty.retread_count, cap);
    END IF;
    IF p_new_pattern_id IS NOT NULL THEN
      SELECT p.applies_to INTO pt_use FROM app.tyre_pattern p
       WHERE p.id = p_new_pattern_id AND p.tenant_id = app.current_tenant_id() AND p.active
         AND (p.brand_id IS NULL
              OR EXISTS (SELECT 1 FROM app.tyre_brand b
                          WHERE b.tenant_id = app.current_tenant_id() AND b.id = p.brand_id AND b.active));
      IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'TY014',
          MESSAGE = 'that pattern is not in this fleet''s active catalogue; choose another, or ask an administrator to add it';
      END IF;
      IF pt_use NOT IN ('RETREAD', 'BOTH') THEN
        RAISE EXCEPTION USING ERRCODE = 'TY014',
          MESSAGE = 'that pattern is for new tyres only; a retreaded casing comes back on a retread pattern';
      END IF;
    ELSIF NOT EXISTS (SELECT 1 FROM app.tyre_pattern p
                       WHERE p.id = ty.pattern_id AND p.tenant_id = app.current_tenant_id() AND p.active
                         AND p.applies_to IN ('RETREAD', 'BOTH')
                         AND (p.brand_id IS NULL
                              OR EXISTS (SELECT 1 FROM app.tyre_brand b
                                          WHERE b.tenant_id = app.current_tenant_id() AND b.id = p.brand_id
                                            AND b.active))) THEN
      IF EXISTS (SELECT 1 FROM app.tyre_pattern p
                  WHERE p.tenant_id = app.current_tenant_id() AND p.active
                    AND p.applies_to IN ('RETREAD', 'BOTH')
                    AND (p.brand_id IS NULL
                         OR EXISTS (SELECT 1 FROM app.tyre_brand b
                                     WHERE b.tenant_id = app.current_tenant_id() AND b.id = p.brand_id
                                       AND b.active))) THEN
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
           last_tread_mm    = CASE WHEN t.last_tread_at IS NULL OR t.last_tread_at < stamp
                                   THEN tread ELSE t.last_tread_mm END,
           last_tread_at    = CASE WHEN t.last_tread_at IS NULL OR t.last_tread_at < stamp
                                   THEN stamp ELSE t.last_tread_at END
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
  lim := (app.photo_settings(NEW.tenant_id, now()) ->> 'maxPerPosition')::int;
  IF NEW.slot > lim THEN
    RAISE EXCEPTION USING ERRCODE = 'TY034',
      MESSAGE = 'this reading already carries as many photographs as the fleet allows on one tyre';
  END IF;
  RETURN NEW;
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

CREATE OR REPLACE FUNCTION app.required_setting(p_tenant uuid, p_key text, p_before timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE setting jsonb := app.config_for(p_tenant, p_key, p_before);
BEGIN
  IF setting IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY005',
      MESSAGE = format('the setting %s has no value for this fleet; call support to have it set', p_key);
  END IF;
  RETURN setting;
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
  v_constraint text;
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
  PERFORM app.capture_window(p_payload);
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
  BEGIN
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
    RETURNING id INTO v_insp;
  EXCEPTION WHEN unique_violation THEN
    GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
    IF v_constraint IS DISTINCT FROM 'inspection_tenant_id_client_uuid_key' THEN
      RAISE;
    END IF;
    SELECT i.id INTO v_found FROM app.inspection i
     WHERE i.tenant_id = v_tenant AND i.client_uuid = v_cu;
    IF NOT FOUND THEN
      RAISE;
    END IF;
    inspection_id := v_found; created := false; RETURN NEXT; RETURN;
  END;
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
    IF v_n < 1 THEN
      RAISE EXCEPTION 'position % carried no tread readings', r ->> 'position_id'
        USING ERRCODE = 'TY005';
    END IF;
    v_press := (r ->> 'pressure_kpa')::int;
    IF v_press IS NOT NULL AND (v_press < 0 OR v_press > 1200) THEN
      RAISE EXCEPTION 'position %''s pressure of % kPa is outside the accepted range',
        r ->> 'position_id', v_press USING ERRCODE = 'TY005';
    END IF;
    v_rg := COALESCE((r ->> 'granularity_mm')::numeric, v_gran);
    IF v_rg IS NULL OR v_rg NOT IN (1.0, 0.5, 0.1) THEN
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
  SET CONSTRAINTS ALL IMMEDIATE;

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
     LEFT JOIN app.depot d ON d.id = t.current_depot_id AND (t.state <> ALL (ARRAY['FITTED'::app.tyre_state, 'SCRAPPED'::app.tyre_state, 'SOLD'::app.tyre_state, 'LOST'::app.tyre_state])) AND (t.state <> 'IN_STOCK'::app.tyre_state OR (d.type = ANY (ARRAY['DEPOT'::app.depot_type, 'STORE'::app.depot_type])));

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
