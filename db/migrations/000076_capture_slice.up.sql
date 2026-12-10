-- ============================================================================
--  The capture slice: damage types, the driver's tyre report and the
--  FR-EXC-028 detail (TYRE-448)
--  Implements: FR-INS-024, FR-INS-027, FR-EXC-028, FR-EXC-029, E-57, E-59,
--  E-61. Design:
--  docs/superpowers/specs/2026-12-10-capture-slice-damage-tyre-flag-photos-today-design.md
-- ============================================================================
-- Every routine here is written as db/CLAUDE.md, Adding a function, says.
-- Suite section 92 pins it.

-- Each provisioned tenant gets a first damage_types row at -infinity, the
-- list seed_policy.py ships (FR-INS-024 as revised by E-57; U287 item 4(a)).
-- As 000070 writes its keys: the migrating role bypasses row security, and a
-- tenant that holds the key is skipped, since 000069 admits a -infinity row
-- only as a key's first.
INSERT INTO app.configuration (tenant_id, key, value, effective_from)
SELECT t.tenant_id, 'damage_types', '["Cut", "Bulge", "Puncture", "Uneven wear", "Other"]'::jsonb,
       '-infinity'::timestamptz
  FROM (SELECT DISTINCT c.tenant_id FROM app.configuration c) t
 WHERE NOT EXISTS (SELECT 1 FROM app.configuration h
                    WHERE h.tenant_id = t.tenant_id AND h.key = 'damage_types');

-- ----------------------------------------------------------------------------
-- The submit (spec D1). The body is 000060's (000060:815-1339) with one block
-- added after FR-OFF-016's and marked "TYRE-448 addition", so a diff against
-- 000060 shows only it.
CREATE OR REPLACE FUNCTION app.submit_inspection(p_payload jsonb)
RETURNS TABLE (inspection_id uuid, created boolean)
LANGUAGE plpgsql SET search_path = app, pg_temp AS $$
DECLARE
  v_tenant     uuid := app.current_tenant_id();
  v_actor      uuid := app.current_actor_id();
  v_cu         uuid := (p_payload ->> 'client_uuid')::uuid;
  v_vehicle    uuid := (p_payload ->> 'vehicle_id')::uuid;
  v_task       uuid := (p_payload ->> 'task_id')::uuid;
  -- D5 / FR-INS-063: the composition the driver was offered. Recorded
  -- against the observed set, never used to create a combination itself.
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

  -- Preconditions, refused by name before anything reads them. Each of the
  -- three is a body that can only ever fail, and ADR-0009's outbox retries a
  -- 5xx to a 30-minute ceiling and never gives up, so a shape that reached
  -- its column's own not-null violation instead would be retried forever
  -- (FR-OFF-013 needs a permanent refusal it can surface to the driver).
  -- Both keys are also load-bearing for the guards immediately below: the
  -- FR-OFF-011 replay lookup keys on client_uuid and the FR-INS-038 window
  -- compares against submitted_at, so an absent key does not fail there, it
  -- silently stands the guard down.
  IF v_cu IS NULL THEN
    RAISE EXCEPTION 'the payload carries no client_uuid' USING ERRCODE = 'TY005';
  END IF;
  IF (p_payload ->> 'submitted_at') IS NULL THEN
    RAISE EXCEPTION 'the payload carries no submitted_at' USING ERRCODE = 'TY005';
  END IF;

  -- TYRE-166 (owner, 6 Sep 2026). The past side stays open: ADR-0009's outbox
  -- delivers a capture hours or days after the device stamped it. The future
  -- side is bounded, because submitted_at is BR-VAL-007's ordering key and
  -- the as-at register's cut-off (000036): a reading a wrong device clock
  -- stamps a year ahead is invisible to every register until that day, an
  -- older reading prices the tyre meanwhile, and DR-011 means nothing can
  -- retract it. A phone a few minutes fast is not a wrong clock, so the
  -- bound carries an allowance that is tenant configuration (rule 5); the
  -- five-minute fallback is the value the owner seeded and applies only to a
  -- tenant with no row, as the four hours below do for FR-INS-038.
  v_skew := COALESCE(
    (app.config_for(v_tenant, 'submitted_at_future_skew_minutes', now()) #>> '{}')::int, 5);
  IF (p_payload ->> 'submitted_at')::timestamptz > now() + make_interval(mins => v_skew) THEN
    -- TYRE-215: its own SQLSTATE, because this is the one refusal in the
    -- system that time cures: the identical payload lands once the server
    -- clock passes the stamped instant, and the outbox must retry it rather
    -- than hand it to the office (TY005 is permanent by contract, ADR-0012).
    RAISE EXCEPTION 'submitted_at % is more than % minutes ahead of the server clock; check the device time and resubmit',
      p_payload ->> 'submitted_at', v_skew USING ERRCODE = 'TY021';
  END IF;

  -- FR-INS-020: an inspection is its readings. jsonb_array_elements over an
  -- absent key yields the empty set rather than an error, so without this an
  -- empty submit lands a SYNCED inspection at the default 100% completeness
  -- (see completeness_pct below) recording nothing, closes the driver's task,
  -- and never arms FR-INS-038, whose window keys on readings[].vehicle_id,
  -- not on the header. jsonb_typeof screens the missing key, the JSON null
  -- and the non-array in one: only the last two would otherwise reach
  -- jsonb_array_elements, and they reach it as "cannot extract elements from
  -- a scalar" rather than as anything a client could act on.
  IF jsonb_typeof(p_payload -> 'readings') IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'the payload carries no readings array' USING ERRCODE = 'TY005';
  END IF;
  IF jsonb_array_length(p_payload -> 'readings') = 0 THEN
    RAISE EXCEPTION 'the payload carries an empty readings array' USING ERRCODE = 'TY005';
  END IF;

  -- FR-OFF-011. A lookup, never an upsert: readings are append-only, so a
  -- replay that "corrected" the first submit would be an edit by another name.
  SELECT i.id INTO v_found FROM app.inspection i
   WHERE i.tenant_id = v_tenant AND i.client_uuid = v_cu;
  IF FOUND THEN
    inspection_id := v_found; created := false; RETURN NEXT; RETURN;
  END IF;

  -- FR-OFF-015 as amended (U148): past the replay lookup, so a replay still
  -- answers as one. The window itself is judged by app.actor_could_capture,
  -- which the route asks first; this refuses an absent started_at by name.
  PERFORM app.capture_window(p_payload);

  -- FR-INS-038, per UNIT rather than per rig, so a superlink's member units
  -- are each protected. Reached only past the replay check above: resubmitting
  -- one capture is not a second inspection and must never trip this.
  -- FR-INS-038 states the default in the requirement itself: "a
  -- configurable minimum interval, defaulting to four hours". So a tenant
  -- with no configured row still gets the window. Failing open here would
  -- stand a Must down silently, which is not the same trade DR-020's
  -- configurable ceiling makes (migration 000021: there, no configured
  -- policy means no claim to test).
  v_hours := COALESCE(
    (app.config_for(v_tenant, 'duplicate_inspection_min_hours', now()) #>> '{}')::int, 4);
  -- The window compares capture-clock against capture-clock, not
  -- capture-clock against the server's now(). ADR-0009's outbox means a
  -- capture can queue offline for hours before it syncs: a driver who
  -- genuinely double-captures unit X at 08:00 and 09:00, both draining from
  -- the outbox at 18:00, must still be caught at submit time regardless of
  -- when the sync happened to land. Anchoring on real now() would silently
  -- stand the window down for every queued submit, exactly the case
  -- FR-INS-038 exists to catch, because the device-claimed submitted_at
  -- drifts further from the server clock the longer the outbox held it. The
  -- rest of this function trusts the device's own clock for everything else
  -- it stores (duration_seconds, the odometer's reading_date, NFR-OBS-007's
  -- capture_seconds); the one bound on that clock is the future-side check
  -- above, and it does not touch this window, which compares capture-clock
  -- against capture-clock.
  --
  -- Bounded on BOTH sides, and for the same reason: FR-INS-038 asks whether
  -- two captures of one unit are within v_hours OF EACH OTHER, which is a
  -- symmetric question, and the outbox is exactly what makes the payload
  -- arrive out of order. A capture held offline on Monday and drained on
  -- Friday meets a Wednesday capture that is already stored. One bound alone
  -- refuses that Monday walk-around no matter how far apart the two are, and
  -- the outbox reads TY003's 409 as permanent, so a completed inspection
  -- would be discarded rather than retried (FR-OFF-014). Both bounds are
  -- strict, so two captures exactly v_hours apart are accepted in either
  -- order: the requirement sets a MINIMUM interval, and an interval that
  -- meets the minimum has not breached it.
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

  -- TY007 exists because the alternative is a 500. Without it an unknown or
  -- cross-tenant vehicle_id reaches the composite FK
  -- inspection_vehicle_id_fkey (tenant_id, vehicle_id) and arrives as
  -- SQLSTATE 23503, which is not in submitStatus and therefore surfaces as a
  -- server fault, telling the outbox to retry forever something that will
  -- never succeed.
  --
  -- RLS-scoped, so this answers "visible to this tenant" and not "exists".
  -- FR-AUT-005's own-units narrowing is the HTTP handler's, because the Scope
  -- table lives in auth and role names do not belong in SQL.
  PERFORM 1 FROM app.vehicle WHERE id = v_vehicle;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'vehicle not visible' USING ERRCODE = 'TY007';
  END IF;

  -- FR-OFF-011 under concurrency. Two drains of the same outbox entry can
  -- both pass the lookup above before either commits; the loser then blocks
  -- on inspection_tenant_id_client_uuid_key and surfaces as a 23505. That is
  -- still a replay, not a conflict, so it must answer the replay contract.
  -- Reporting it as an error would have the outbox raise FR-OFF-013 over an
  -- inspection that is already safely stored. The re-read is correct because
  -- the transaction is READ COMMITTED: this statement takes a fresh snapshot
  -- and therefore sees the winner's now-committed row.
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
      COALESCE((p_payload ->> 'completeness_pct')::numeric, 100), 'SYNCED')
    RETURNING id INTO v_insp;
  EXCEPTION WHEN unique_violation THEN
    -- Narrowed to the one index that means "already submitted". Any other
    -- unique violation is a different fault and must not be dressed up as a
    -- successful replay.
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

  -- FR-INS-063: the composition the driver confirmed, against the one they
  -- were offered. Recorded, never enforced and never used to create a
  -- combination: a queued submit can arrive days late, and writing fleet
  -- state from stale evidence would rewrite coupling history. The
  -- reconciliation surface is TYRE-55's.
  IF v_combination IS NOT NULL AND jsonb_array_length(
       COALESCE(p_payload -> 'observed_member_vehicle_ids', '[]'::jsonb)) > 0 THEN
    -- The members of THIS combination, narrowed before the join. Joining the
    -- whole table and filtering afterwards makes every other combination's
    -- rows look like unmatched members, so a tenant with two rigs would get a
    -- spurious FR-INS-063 warning on every submit, and the fixture, which
    -- has exactly one combination, could never reveal it.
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

  -- Rule 5, read once for the whole submit: both the width of a capture and
  -- the gauge precision it claims are tenant configuration, never a literal.
  v_want := (app.config_for(v_tenant, 'tread_reading_count', now()) #>> '{}')::int;
  v_gran := (app.config_for(v_tenant, 'tread_capture_granularity_mm', now()) #>> '{}')::numeric;

  -- CR-011's screen-order-to-anatomy map below is total only for 1 or 3
  -- readings, and neither app.configuration nor anything above constrains the
  -- key. 4 subscripts past the end of the width array and lands a NOT NULL
  -- violation on position, so every submit that tenant makes fails with no
  -- client bug involved; 2 raises nothing at all and records the far edge of
  -- the tread as the CENTRE, permanently, because DR-014a revokes UPDATE, so
  -- it is compensable but never correctable. Refusing the configuration is
  -- smaller and safer than inventing a width convention the SRS has not
  -- settled. The IS NULL half is load-bearing: NULL NOT IN (1,3) is NULL, not
  -- true, so a guard without it would still admit an unconfigured tenant and
  -- land readings carrying no tread at all, which is rule 4 inverted. No
  -- configured width means no capture. Unlike the FR-INS-038 window above,
  -- whose default the requirement itself states, nothing states this one.
  IF v_want IS NULL OR v_want NOT IN (1, 3) THEN
    RAISE EXCEPTION 'the tenant configures tread_reading_count = %, which is neither 1 nor 3',
      COALESCE(v_want::text, 'nothing') USING ERRCODE = 'TY005';
  END IF;

  FOR r IN SELECT * FROM jsonb_array_elements(p_payload -> 'readings') LOOP
    IF r ? 'governing_tread_mm' THEN
      -- CR-011/DR-017: the MIN is derived. Refusing rather than ignoring the
      -- field is what stops a client believing it was honoured.
      RAISE EXCEPTION 'governing_tread_mm is derived and must not be submitted'
        USING ERRCODE = 'TY006';
    END IF;

    -- FR-VEH-016 versions configurations so amending one does not alter the
    -- position meaning of historical inspections. A completed capture can wait
    -- days in the outbox, so validate against the whole lineage: refusing it
    -- because an admin revised the configuration meanwhile would throw away a
    -- finished walk-around, which is the adoption wound ADR-0009 exists to
    -- prevent.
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

    -- jsonb_array_length(NULL) is NULL, not an error, so an absent treads key
    -- or an explicit JSON null would otherwise slide past "v_n <> v_want"
    -- (NULL <> 3 is NULL, not true) and land a reading with zero measurements
    -- and a NULL governing_tread_mm. jsonb_typeof catches both: it returns
    -- NULL for a missing key and 'null' for a JSON null, neither of which is
    -- 'array'.
    IF jsonb_typeof(r -> 'treads') IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'position % is missing its tread readings', r ->> 'position_id'
        USING ERRCODE = 'TY005';
    END IF;

    SELECT jsonb_array_length(r -> 'treads') INTO v_n;
    IF v_n <> v_want THEN
      RAISE EXCEPTION 'position % carried % tread readings, the tenant configures %',
        r ->> 'position_id', v_n, v_want USING ERRCODE = 'TY005';
    END IF;
    -- Belt to the configuration guard's braces. The width map subscripts its
    -- array with v_ord, so a count of zero would make CR-011's "ordered set
    -- of width-wise readings" an empty one and leave governing_tread_mm null.
    IF v_n < 1 THEN
      RAISE EXCEPTION 'position % carried no tread readings', r ->> 'position_id'
        USING ERRCODE = 'TY005';
    END IF;

    -- FR-INS-031's hard range. reading_pressure_kpa_check (000001) stays the
    -- authority for the numbers; echoing it here is what turns a generic
    -- 23514 into a refusal naming the position, which is what FR-OFF-013
    -- gives the driver to act on. NULL stays legal on purpose: an unclassified
    -- spare pressure is recorded as absent, never as a zero (BR-RPT-001,
    -- NFR-PRO-003).
    v_press := (r ->> 'pressure_kpa')::int;
    IF v_press IS NOT NULL AND (v_press < 0 OR v_press > 1200) THEN
      RAISE EXCEPTION 'position %''s pressure of % kPa is outside the accepted range',
        r ->> 'position_id', v_press USING ERRCODE = 'TY005';
    END IF;

    -- ADR-0010 provenance: granularity_mm is a claim about the gauge that
    -- produced the reading, on an append-only table, so a wrong one is
    -- permanent and silently degrades every later analysis that trusts it.
    -- The payload's value if it sent one, else the tenant's configured
    -- capture granularity. A literal fallback here would stamp 1.0 mm
    -- precision on a tenant capturing at 0.1 the moment a client omitted the
    -- field, which is easy to omit because it is session reference data
    -- rather than per-reading input. reading_measurement_granularity_mm_check
    -- (000011) is the authority for the accepted set; refusing here names the
    -- value and also catches a tenant whose configured granularity is not in
    -- it, which is otherwise the same unmapped-500 hole as the width count.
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
      -- NFR-OBS-007. Nullable, so an absent value is absent rather than a
      -- zero that would drag the median down (NFR-PRO-002).
      (r ->> 'seconds')::int)
    RETURNING id INTO v_reading;

    -- FR-OFF-016: fitment can move between capture and submit. The driver's
    -- eyes are the record of what was on the vehicle, so accept and flag.
    -- Rejecting the inspection is the one response the requirement forbids.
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

    -- TYRE-448 addition, the one change from 000060's body.
    -- FR-INS-027 as revised by E-59 (U147 B6): the driver says the tyre at
    -- this position is not the one the app named. Recorded beside the
    -- reading and never refused; no fitment opens or closes (U62). Only a
    -- JSON true counts, so a malformed flag records nothing rather than
    -- failing a finished capture (FR-OFF-013).
    IF (r -> 'tyre_differs') = 'true'::jsonb AND (r ->> 'tyre_id') IS NOT NULL THEN
      INSERT INTO app.inspection_warning (
        tenant_id, inspection_id, reading_id, warning_code, entered_value, response, source)
      VALUES (v_tenant, v_insp, v_reading, 'FR-INS-027', (r ->> 'tyre_id'), NULL, 'SERVER');
    END IF;
    -- End of the TYRE-448 addition.

    -- FR-INS-029a. The driver enters left to right in the plan view, which is
    -- the frame BR-VEH-001 numbers positions in, and never sees these words;
    -- OUTER is away from the centreline (CHG-010), so the order reverses
    -- between sides. A spare has no vehicle-relative geometry,
    -- so its orientation is recorded as unknown rather than invented. Such
    -- rows still count toward MIN but are excluded from directional diagnosis.
    v_ord := 0;
    FOR t IN SELECT * FROM jsonb_array_elements(r -> 'treads') LOOP
      v_ord := v_ord + 1;
      -- FR-INS-030's hard range, plus the null element the count check cannot
      -- see: jsonb_array_length counts a JSON null as an entry, so
      -- [7.0, null, 7.0] is three readings by that measure and reaches
      -- tread_mm NOT NULL instead. reading_measurement_tread_mm_check (000001,
      -- re-declared in 000040 against app.max_tread_mm()) stays the authority
      -- for the numbers, as for pressure above.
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

  -- TYRE-155 / FR-INS-066: spares the driver said the unit does not carry.
  -- Validated against the configuration lineage the same way a reading is,
  -- and only a spare may be reported so. A running position with no tyre
  -- is a fitment fact for the register, not an observation for this table.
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

  -- DR-016's contiguity guard is DEFERRABLE INITIALLY DEFERRED, so left alone
  -- it fires at COMMIT, after the handler has returned, where the API can
  -- only call it a 500. Forcing it here makes a malformed position a refusal
  -- the client can act on.
  SET CONSTRAINTS ALL IMMEDIATE;

  FOR w IN SELECT * FROM jsonb_array_elements(COALESCE(p_payload -> 'warnings', '[]'::jsonb)) LOOP
    INSERT INTO app.inspection_warning (
      tenant_id, inspection_id, warning_code, entered_value, response, source)
    VALUES (v_tenant, v_insp, w ->> 'code', w ->> 'entered_value', w ->> 'response', 'CLIENT');
  END LOOP;

  -- FR-INS-020: the odometer never blocks the inspection, and FR-INS-064 puts
  -- only the motive unit's reading on a timeline. DR-020 still refuses a value
  -- that would corrupt the vehicle's rates, and DR-018 makes that refusal the
  -- only safe answer. The timeline is append-only, so an accepted implausible
  -- reading is permanent. Containing it here is what lets both hold at once.
  --
  -- Only the timeline's own SQLSTATEs are trapped. A generic WHEN OTHERS would
  -- turn an FK violation or a serialisation failure into a quiet "warning".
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
        -- FR-OFF-014's standard: the number is not discarded. A controller who
        -- checks it against the fuel records can re-enter it (FR-IMP-015).
        INSERT INTO app.inspection_warning (
          tenant_id, inspection_id, warning_code, entered_value, response, source)
        VALUES (v_tenant, v_insp, 'DR-020', v_odo::text, NULL, 'SERVER');
    END;
  END IF;

  -- FR-INS-052: a completed task cites the inspection that completed it. The
  -- driver launched from a specific task (FR-INS-048 shows them) and a unit can
  -- carry several at once (FR-INS-051), so the payload names which.
  --
  -- A named task closes only where app.inspection_read_unit holds, so a rig
  -- capture closes a trailer's task named through its motive. One the submit
  -- did not read closes nothing, silently, since inspection_task_closes_once
  -- would refuse its close and the capture with it. CANCELLED and COMPLETED
  -- stay as they are (inspection_task_closes_once).
  IF v_task IS NOT NULL THEN
    UPDATE app.inspection_task k
       SET state = 'COMPLETED', completed_inspection_id = v_insp
     WHERE k.tenant_id = v_tenant AND k.id = v_task AND k.state = 'OPEN'
       AND app.inspection_read_unit(v_tenant, v_insp, k.vehicle_id);
  END IF;

  -- U150: an inspection covers the configuration as a whole, so each unit
  -- that carries a reading here has every OPEN task due by the tenant day of
  -- submitted_at completed by it, whether or not one was named. A task
  -- created after the capture was taken asks for a new look, so a capture
  -- the outbox delivers late does not answer it. A task due on a later day
  -- stays open, and so does an unread unit's.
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
END $$;

REVOKE ALL ON FUNCTION app.submit_inspection(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.submit_inspection(jsonb) TO app_rw;

-- ----------------------------------------------------------------------------
-- The exception detail (spec D1). 000045's view (000045:239-401), its columns
-- unchanged, so CREATE OR REPLACE applies (Lead's call 8); only the
-- FR-EXC-028 branch's detail and its join differ. The pass refreshes an open
-- record's detail, so no backfill (000068).
-- detail is a rule-specific payload, not a common shape: each branch builds
-- only the keys its own rule explains (020 and 038 the measurements and the
-- pressure, 021 the measurements and the removal threshold, 022 and 023 the
-- pressure, 028 the damage type and the note, 035 the measurements and the orientation, 036 the
-- two ends, 039 the pressure spread). A consumer reads the keys its
-- rule_code names and must not assume any one of them is present.
CREATE OR REPLACE VIEW app.v_exception WITH (security_invoker = true) AS
WITH lr AS (
  SELECT d.*,
         (thr.p).retread_threshold_mm,
         (thr.p).warning_threshold_mm,
         (tgt.p).target_kpa,
         (tgt.p).warn_under_pct,
         (tgt.p).critical_under_pct,
         CASE WHEN (tgt.p).target_kpa > 0 AND d.pressure_kpa IS NOT NULL
              THEN d.pressure_kpa * 100.0 / (tgt.p).target_kpa END AS pct,
         (app.config_for(d.tenant_id, 'width_spread_warn_mm', d.submitted_at) #>> '{}')::numeric AS spread_warn_mm
    FROM app.v_latest_reading d
    -- OFFSET 0 is the pullup fence the file header describes: two fields are
    -- read off (thr.p) and five off (tgt.p).
    CROSS JOIN LATERAL (
         SELECT app.threshold_policy_for(d.tenant_id, NULL, NULL, d.submitted_at) AS p
          OFFSET 0) thr
    CROSS JOIN LATERAL (
         SELECT app.target_pressure_for(d.tenant_id, d.size_id, d.axle_class, d.submitted_at) AS p
          OFFSET 0) tgt
),
found AS (
  -- FR-EXC-020
  SELECT l.tenant_id, 'FR-EXC-020' AS rule_code, 'TYRE' AS subject_type, l.tyre_id AS subject_id,
         l.vehicle_id, l.fleet_number, l.unit_label, l.depot_id, l.axle_class,
         l.position_code, NULL::text AS position_code_2, l.is_spare, l.tyre_id,
         l.inspection_id, l.submitted_at AS observed_at,
         l.governing_tread_mm AS measure_mm, NULL::numeric AS measure_pct,
         l.retread_threshold_mm AS threshold_mm, NULL::numeric AS threshold_pct,
         jsonb_build_object('measurements', l.measurements, 'pressure_kpa', l.pressure_kpa,
                            'target_kpa', l.target_kpa, 'pressure_temperature', l.pressure_temperature) AS detail
    FROM lr l
   WHERE NOT l.is_spare AND l.tyre_id IS NOT NULL
     AND l.governing_tread_mm <= l.retread_threshold_mm
  UNION ALL
  -- FR-EXC-038
  SELECT l.tenant_id, 'FR-EXC-038', 'TYRE', l.tyre_id,
         l.vehicle_id, l.fleet_number, l.unit_label, l.depot_id, l.axle_class,
         l.position_code, NULL, l.is_spare, l.tyre_id,
         l.inspection_id, l.submitted_at,
         l.governing_tread_mm, NULL, l.retread_threshold_mm, NULL,
         jsonb_build_object('measurements', l.measurements, 'pressure_kpa', l.pressure_kpa,
                            'target_kpa', l.target_kpa, 'pressure_temperature', l.pressure_temperature)
    FROM lr l
   WHERE l.is_spare AND l.tyre_id IS NOT NULL
     AND l.governing_tread_mm <= l.retread_threshold_mm
  UNION ALL
  -- FR-EXC-021
  SELECT l.tenant_id, 'FR-EXC-021', 'TYRE', l.tyre_id,
         l.vehicle_id, l.fleet_number, l.unit_label, l.depot_id, l.axle_class,
         l.position_code, NULL, l.is_spare, l.tyre_id,
         l.inspection_id, l.submitted_at,
         l.governing_tread_mm, NULL, l.warning_threshold_mm, NULL,
         jsonb_build_object('measurements', l.measurements, 'removal_threshold_mm', l.retread_threshold_mm)
    FROM lr l
   WHERE NOT l.is_spare AND l.tyre_id IS NOT NULL
     AND l.governing_tread_mm > l.retread_threshold_mm
     AND l.governing_tread_mm < l.warning_threshold_mm
  UNION ALL
  -- FR-EXC-022
  SELECT l.tenant_id, 'FR-EXC-022', 'TYRE', l.tyre_id,
         l.vehicle_id, l.fleet_number, l.unit_label, l.depot_id, l.axle_class,
         l.position_code, NULL, l.is_spare, l.tyre_id,
         l.inspection_id, l.submitted_at,
         NULL, l.pct, NULL, 100 - l.critical_under_pct,
         jsonb_build_object('pressure_kpa', l.pressure_kpa, 'target_kpa', l.target_kpa,
                            'pressure_temperature', l.pressure_temperature)
    FROM lr l
   WHERE l.tyre_id IS NOT NULL AND l.pct < 100 - l.critical_under_pct
  UNION ALL
  -- FR-EXC-023
  SELECT l.tenant_id, 'FR-EXC-023', 'TYRE', l.tyre_id,
         l.vehicle_id, l.fleet_number, l.unit_label, l.depot_id, l.axle_class,
         l.position_code, NULL, l.is_spare, l.tyre_id,
         l.inspection_id, l.submitted_at,
         NULL, l.pct, NULL, 100 - l.warn_under_pct,
         jsonb_build_object('pressure_kpa', l.pressure_kpa, 'target_kpa', l.target_kpa,
                            'pressure_temperature', l.pressure_temperature)
    FROM lr l
   WHERE l.tyre_id IS NOT NULL
     AND l.pct >= 100 - l.critical_under_pct AND l.pct < 100 - l.warn_under_pct
  UNION ALL
  -- FR-EXC-035
  SELECT l.tenant_id, 'FR-EXC-035', 'TYRE', l.tyre_id,
         l.vehicle_id, l.fleet_number, l.unit_label, l.depot_id, l.axle_class,
         l.position_code, NULL, l.is_spare, l.tyre_id,
         l.inspection_id, l.submitted_at,
         l.width_spread_mm, NULL, l.spread_warn_mm, NULL,
         jsonb_build_object('measurements', l.measurements, 'orientation_known', l.orientation_known)
    FROM lr l
   WHERE l.tyre_id IS NOT NULL AND l.width_spread_mm >= l.spread_warn_mm
  UNION ALL
  -- FR-EXC-028
  SELECT l.tenant_id, 'FR-EXC-028', 'TYRE', l.tyre_id,
         l.vehicle_id, l.fleet_number, l.unit_label, l.depot_id, l.axle_class,
         l.position_code, NULL, l.is_spare, l.tyre_id,
         l.inspection_id, l.submitted_at,
         NULL, NULL, NULL, NULL,
         jsonb_build_object('damage_type', rd.damage_type, 'note', l.note)
    FROM lr l
    -- v_latest_reading does not carry the type, and other views read it,
    -- so this branch alone reads it from the reading (spec, Lead's call 19).
    JOIN app.reading rd ON rd.id = l.reading_id
   WHERE l.tyre_id IS NOT NULL AND l.damage_flag
  UNION ALL
  -- FR-EXC-036: both tyres of one axle end from ONE inspection, which
  -- v_dual_mate_difference guarantees by joining on inspection_id; lr scopes
  -- it to the latest one
  SELECT o.tenant_id, 'FR-EXC-036', 'POSITION_PAIR', o.tyre_id,
         o.vehicle_id, o.fleet_number, o.unit_label, o.depot_id, o.axle_class,
         o.position_code, i2.position_code, false, o.tyre_id,
         o.inspection_id, o.submitted_at,
         dm.difference_mm, NULL, cfg.warn_mm, NULL,
         jsonb_build_object('outer_mm', dm.outer_mm, 'inner_mm', dm.inner_mm, 'tyre_id_2', i2.tyre_id)
    FROM app.v_dual_mate_difference dm
    JOIN lr o  ON o.inspection_id = dm.inspection_id AND o.vehicle_id = dm.vehicle_id AND o.position_code = dm.outer_position
    JOIN lr i2 ON i2.inspection_id = dm.inspection_id AND i2.vehicle_id = dm.vehicle_id AND i2.position_code = dm.inner_position
    -- fenced for the same reason as lr's resolvers: the margin is read twice
    CROSS JOIN LATERAL (
         SELECT (app.config_for(o.tenant_id, 'dual_mate_warn_mm', o.submitted_at) #>> '{}')::numeric AS warn_mm
          OFFSET 0) cfg
   WHERE o.tyre_id IS NOT NULL
     AND dm.difference_mm >= cfg.warn_mm
  UNION ALL
  -- FR-EXC-039: an inspection-level rule, subject the MOTIVE unit, joined once
  -- per inspection (a rig inspection resolves three units in
  -- v_latest_unit_inspection and must not raise three times)
  SELECT i.tenant_id, 'FR-EXC-039', 'VEHICLE', i.vehicle_id,
         i.vehicle_id, v.fleet_number, NULL, v.home_depot_id, NULL,
         NULL, NULL, false, NULL,
         i.id, i.submitted_at,
         NULL, NULL, NULL, NULL,
         jsonb_build_object('readings_with_pressure', a.readings_with_pressure, 'distinct_values', a.distinct_values)
    FROM app.v_pressure_uniformity_anomaly a
    JOIN app.inspection i ON i.id = a.inspection_id
    JOIN app.v_latest_unit_inspection l
      ON l.tenant_id = i.tenant_id AND l.vehicle_id = i.vehicle_id AND l.inspection_id = i.id
    JOIN app.vehicle v ON v.id = i.vehicle_id
   WHERE a.suspected_transcription
)
SELECT f.tenant_id,
       f.rule_code,
       er.name AS rule_name,
       er.severity,
       (er.severity = 'CRITICAL') AS urgent,
       f.subject_type, f.subject_id,
       f.vehicle_id, f.fleet_number, f.unit_label, f.depot_id, f.axle_class,
       f.position_code, f.position_code_2, f.is_spare,
       f.tyre_id, t.display_code,
       f.inspection_id,
       -- FR-EXC-015 last seen: the sheet's submitted_at, not the clock, so a
       -- row is exactly as old as the inspection it was judged on (U18).
       f.observed_at,
       f.measure_mm, f.measure_pct, f.threshold_mm, f.threshold_pct,
       f.detail,
       -- FR-EXC-010 computed (U14): true when no open fitment holds the row's
       -- tyre at that position, so a replacement stops the row shouting
       -- without any write path
       (f.tyre_id IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM app.fitment ft
          JOIN app.position p ON p.id = ft.position_id
         WHERE ft.tyre_id = f.tyre_id AND ft.vehicle_id = f.vehicle_id
           AND ft.removed_at IS NULL AND p.code = f.position_code)) AS resolved_by_fitment
  FROM found f
  JOIN app.exception_rule er ON er.tenant_id = f.tenant_id AND er.code = f.rule_code AND er.enabled
  LEFT JOIN app.tyre t ON t.id = f.tyre_id;

-- ----------------------------------------------------------------------------
-- The tyre report's decision record (spec D1; FR-INS-027 and FR-EXC-029 as
-- revised by E-59; U287 item 2). A table and an invoker function, not the
-- write list: ADR-0024 leaves the inspection family until after the pilot,
-- and a raw row that cites some other warning is inert, since the view joins
-- on the code and the source (spec, Lead's call 5).
CREATE TABLE app.tyre_difference_dismissal (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES app.tenant(id) ON DELETE CASCADE,
  warning_id  uuid NOT NULL,
  note        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  -- A decision without its decider is not a record, and app_rw holds INSERT,
  -- so an explicit NULL would pass the default by (TYRE-75).
  created_by  uuid NOT NULL DEFAULT app.current_actor_id(),
  CONSTRAINT tyre_difference_dismissal_warning_fkey
    FOREIGN KEY (tenant_id, warning_id)
      REFERENCES app.inspection_warning (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT tyre_difference_dismissal_created_by_fkey
    FOREIGN KEY (tenant_id, created_by) REFERENCES app.app_user (tenant_id, id),
  CONSTRAINT tyre_difference_dismissal_once UNIQUE (tenant_id, warning_id),
  -- A dismissal is a person overruling the driver's eyes, so it says why
  -- (U287 item 2; the rig report's rule, 000044).
  CONSTRAINT tyre_difference_dismissal_has_note CHECK (btrim(note) <> '')
);

CALL app.enable_tenant_rls('app.tyre_difference_dismissal'::regclass);
GRANT SELECT, INSERT ON app.tyre_difference_dismissal TO app_rw;
-- Rule 3: a decision is written once. A wrong dismissal is answered by the
-- driver's next report, which counts afresh.
REVOKE UPDATE, DELETE ON app.tyre_difference_dismissal FROM app_rw;

-- ADR-0014: a table with a write path is audited.
CREATE TRIGGER tyre_difference_dismissal_audited
AFTER INSERT OR UPDATE ON app.tyre_difference_dismissal
FOR EACH ROW EXECUTE FUNCTION app.audit_row_change();

COMMENT ON TABLE app.tyre_difference_dismissal IS
  'A controller''s dismissal, with a reason, of one FR-INS-027 report that the tyre at a position is not the one on record (E-59, U287, TYRE-448). One row per dismissed report; append-only.';

-- The pending tyre reports, one row per unit, position code and tyre, the
-- one definition of "pending" (spec D1). The latest report of a matter is
-- the row, judged by the inspection's received_at, the server's clock, then
-- the warning id, so a phone whose clock runs behind cannot sort a fresh
-- report before a dismissed one (spec, Lead's call 23). Reports of one
-- matter are one row, counted (Lead's call 20).
CREATE VIEW app.v_tyre_difference WITH (security_invoker = true) AS
WITH report AS (
  -- E-59: a report is the server's FR-INS-027; a CLIENT row is a claim
  -- (Lead's call 2). A voided report stays in here: its dismissal still
  -- settles the reports received before it (Lead's call 25).
  SELECT w.tenant_id, w.id AS warning_id, w.inspection_id, w.reading_id,
         r.vehicle_id, r.position_id, p.code AS position_code, r.tyre_id,
         i.user_id, i.started_at, i.submitted_at, i.received_at,
         i.state = 'VOIDED' AS voided,
         EXISTS (SELECT 1 FROM app.tyre_difference_dismissal d
                  WHERE d.tenant_id = w.tenant_id AND d.warning_id = w.id) AS dismissed
    FROM app.inspection_warning w
    JOIN app.inspection i ON i.tenant_id = w.tenant_id AND i.id = w.inspection_id
    JOIN app.reading r    ON r.tenant_id = w.tenant_id AND r.id = w.reading_id
    JOIN app.position p   ON p.tenant_id = r.tenant_id AND p.id = r.position_id
   WHERE w.warning_code = 'FR-INS-027' AND w.source = 'SERVER' AND r.tyre_id IS NOT NULL),
matter AS (
  -- Standing reports sort first, so latest = 1 AND NOT voided is the
  -- matter's latest standing report, and none when every one is voided.
  SELECT rp.*,
         max(rp.received_at) FILTER (WHERE rp.dismissed) OVER mt AS settled_at,
         row_number() OVER (PARTITION BY rp.tenant_id, rp.vehicle_id, rp.position_code, rp.tyre_id
                            ORDER BY rp.voided, rp.received_at DESC, rp.warning_id DESC) AS latest
    FROM report rp
  WINDOW mt AS (PARTITION BY rp.tenant_id, rp.vehicle_id, rp.position_code, rp.tyre_id))
SELECT m.tenant_id, m.warning_id, m.inspection_id, m.reading_id, m.vehicle_id, v.fleet_number,
       m.position_id, m.position_code, m.tyre_id, t.display_code AS tyre_code,
       m.user_id AS driver_id, u.display_name AS driver_name,
       m.started_at, m.submitted_at, m.received_at,
       -- Reports before the last dismissal or before the open fitment were
       -- settled by it (Lead's call 25).
       (SELECT count(*) FROM report c
         WHERE c.tenant_id = m.tenant_id AND c.vehicle_id = m.vehicle_id
           AND c.position_code = m.position_code AND c.tyre_id = m.tyre_id
           AND NOT c.voided
           AND c.received_at > COALESCE(m.settled_at, '-infinity')
           AND c.received_at >= f.created_at) AS report_count
  FROM matter m
  -- Clause 2 (U287 item 2): the fitment that held the tyre at that unit and
  -- position code at receipt is still open. A removal or a rotation closes
  -- it, a new fitment at the position needs it closed first (000001:305),
  -- and a refit is a later row, so it does not bring a report back (Lead's
  -- call 4). Matched by code, as app.tyre_holds_position is (000068:118-126),
  -- since a configuration can be revised under an open fitment. At most one
  -- row: a tyre has one open fitment (000001:306).
  JOIN LATERAL (SELECT ft.created_at FROM app.fitment ft
                  JOIN app.position fp ON fp.tenant_id = ft.tenant_id AND fp.id = ft.position_id
                 WHERE ft.tenant_id = m.tenant_id AND ft.tyre_id = m.tyre_id
                   AND ft.vehicle_id = m.vehicle_id AND fp.code = m.position_code
                   AND ft.removed_at IS NULL) f ON f.created_at <= m.received_at
  JOIN app.vehicle v  ON v.tenant_id = m.tenant_id AND v.id = m.vehicle_id
  JOIN app.tyre t     ON t.tenant_id = m.tenant_id AND t.id = m.tyre_id
  JOIN app.app_user u ON u.tenant_id = m.tenant_id AND u.id = m.user_id
 WHERE m.latest = 1 AND NOT m.voided
   -- Clause 1: no dismissal of this report or a later one of its matter.
   AND m.received_at > COALESCE(m.settled_at, '-infinity');

-- A controller dismisses a listed report with a reason (U287 item 2). It
-- asks the view whether the report is listed, so pending has one definition,
-- and changes no fitment (E-59). No row lock: FOR SHARE on a warning needs
-- UPDATE, which app_rw lacks (rule 3), so the unique constraint is the
-- backstop against two dismissals at once.
CREATE FUNCTION app.dismiss_tyre_difference(p_warning uuid, p_note text) RETURNS void
LANGUAGE plpgsql
SET search_path = app, pg_temp AS $$
DECLARE
  w_code   text;
  w_source app.warning_source;
  i_state  app.inspection_state;
  r_unit   uuid;
  r_code   text;
  r_tyre   uuid;
  v_cn     text;
BEGIN
  IF p_note IS NULL OR btrim(p_note) = '' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY022',
      MESSAGE = 'a dismissal carries a reason',
      HINT    = 'say why the driver''s report does not stand';
  END IF;
  SELECT w.warning_code, w.source, i.state, r.vehicle_id, p.code, r.tyre_id
    INTO w_code, w_source, i_state, r_unit, r_code, r_tyre
    FROM app.inspection_warning w
    JOIN app.inspection i ON i.id = w.inspection_id
    LEFT JOIN app.reading r ON r.id = w.reading_id
    LEFT JOIN app.position p ON p.id = r.position_id
   WHERE w.id = p_warning;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such report in this fleet';
  END IF;
  IF w_code IS DISTINCT FROM 'FR-INS-027' OR w_source IS DISTINCT FROM 'SERVER'
     OR r_code IS NULL OR r_tyre IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY022', MESSAGE = 'this warning is not a tyre report';
  END IF;
  IF i_state = 'VOIDED' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY022',
      MESSAGE = 'the inspection was voided; nothing to dismiss';
  END IF;

  IF EXISTS (SELECT 1 FROM app.v_tyre_difference v WHERE v.warning_id = p_warning) THEN
    BEGIN
      INSERT INTO app.tyre_difference_dismissal (tenant_id, warning_id, note)
      VALUES (app.current_tenant_id(), p_warning, btrim(p_note));
    EXCEPTION WHEN unique_violation THEN
      GET STACKED DIAGNOSTICS v_cn = CONSTRAINT_NAME;
      IF v_cn IS DISTINCT FROM 'tyre_difference_dismissal_once' THEN
        RAISE;
      END IF;
      RAISE EXCEPTION USING ERRCODE = 'TY022',
        MESSAGE = 'this report has left the list: it was dismissed, or the tyre has moved';
    END;
  ELSIF EXISTS (SELECT 1 FROM app.v_tyre_difference v
                 WHERE v.vehicle_id = r_unit AND v.position_code = r_code AND v.tyre_id = r_tyre) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY022',
      MESSAGE = 'a later report of this tyre at this position is listed; dismiss that one';
  ELSE
    RAISE EXCEPTION USING ERRCODE = 'TY022',
      MESSAGE = 'this report has left the list: it was dismissed, or the tyre has moved';
  END IF;
END $$;

REVOKE ALL ON FUNCTION app.dismiss_tyre_difference(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.dismiss_tyre_difference(uuid, text) TO app_rw;
