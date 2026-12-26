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
                       unit, other, left_at);
  END IF;
  RETURN NEW;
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
    IF veh.unit_kind IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'TY017',
        MESSAGE = format('%s has no unit kind recorded; set it before it joins a rig', veh.fleet_number);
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
  due_at := ((due_on + 1)::timestamp AT TIME ZONE tz) - interval '1 microsecond';

  INSERT INTO app.inspection_task (tenant_id, vehicle_id, due_at, requested_by, state, created_by)
  VALUES (v_tenant, p_vehicle, due_at, app.current_actor_id(), 'OPEN', app.current_actor_id())
  RETURNING id INTO task;
  IF p_nominee IS NOT NULL THEN
    PERFORM app.nominate_for_task(task, p_nominee);
  END IF;
  RETURN task;
END $function$;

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
  stamp := app.tenant_day_instant(p_sent_on);
  IF stamp IS NULL THEN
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

CREATE OR REPLACE FUNCTION app.evaluate_exceptions()
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  v_tenant uuid := app.current_tenant_id();
  v_raised integer;
BEGIN
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY030', MESSAGE = 'no fleet is bound, so there is nothing to evaluate';
  END IF;
  PERFORM pg_advisory_xact_lock(243, hashtext(v_tenant::text));
  WITH live AS MATERIALIZED (
    SELECT er.id AS rule_id, x.subject_type, x.subject_id
      FROM app.v_exception x
      JOIN app.exception_rule er ON er.tenant_id = x.tenant_id AND er.code = x.rule_code
     WHERE x.tenant_id = v_tenant AND NOT x.resolved_by_fitment),
  decided AS (
    SELECT e.id, e.tyre_id, e.vehicle_id, e.position_code, lt.inspection_id AS latest_id,
           CASE
             WHEN e.tyre_id IS NOT NULL
                  AND NOT app.tyre_holds_position(v_tenant, e.tyre_id, e.vehicle_id, e.position_code)
               THEN 'TYRE_LEFT'
             WHEN l.rule_id IS NOT NULL THEN NULL
             WHEN NOT er.enabled THEN 'RULE_DISABLED'
             WHEN seen.state = 'VOIDED' THEN 'INSPECTION_VOIDED'
             WHEN lt.inspection_id IS NOT NULL AND app.inspection_clears_exception(e, lt.inspection_id)
               THEN 'CLEARED'
           END::app.exception_closure AS because
      FROM app.exception e
      JOIN app.exception_rule er ON er.tenant_id = v_tenant AND er.id = e.rule_id
      JOIN app.inspection seen ON seen.tenant_id = v_tenant AND seen.id = e.inspection_id
      LEFT JOIN live l ON l.rule_id = e.rule_id AND l.subject_type = e.subject_type AND l.subject_id = e.subject_id
      LEFT JOIN app.v_latest_unit_inspection lt ON lt.tenant_id = v_tenant AND lt.vehicle_id = e.vehicle_id
     WHERE e.tenant_id = v_tenant AND e.state IN ('RAISED', 'ACKNOWLEDGED', 'ACTIONED'))
  UPDATE app.exception e
     SET state = 'CLOSED',
         closed_because = d.because,
         resolving_event_id = CASE WHEN d.because = 'TYRE_LEFT' THEN (
           SELECT x.event_id FROM app.tyre_departures(v_tenant, d.tyre_id, d.vehicle_id, d.position_code) x
            ORDER BY x.recorded_at DESC, x.occurred_at DESC, x.event_id DESC LIMIT 1) END,
         resolving_inspection_id = CASE WHEN d.because = 'CLEARED' THEN d.latest_id END
    FROM decided d
   WHERE e.id = d.id AND d.because IS NOT NULL
     AND e.tenant_id = v_tenant AND e.state IN ('RAISED', 'ACKNOWLEDGED', 'ACTIONED');
  WITH live AS MATERIALIZED (
    SELECT er.id AS rule_id, x.*
      FROM app.v_exception x
      JOIN app.exception_rule er ON er.tenant_id = x.tenant_id AND er.code = x.rule_code
     WHERE x.tenant_id = v_tenant AND NOT x.resolved_by_fitment)
  UPDATE app.exception e
     SET inspection_id = l.inspection_id, observed_at = l.observed_at,
         measure_mm = l.measure_mm, measure_pct = l.measure_pct,
         threshold_mm = l.threshold_mm, threshold_pct = l.threshold_pct, detail = l.detail
    FROM live l
   WHERE e.tenant_id = v_tenant AND e.state IN ('RAISED', 'ACKNOWLEDGED', 'ACTIONED')
     AND e.rule_id = l.rule_id AND e.subject_type = l.subject_type AND e.subject_id = l.subject_id
     AND CASE WHEN e.inspection_id = l.inspection_id
              THEN (e.observed_at, e.measure_mm, e.measure_pct, e.threshold_mm, e.threshold_pct, e.detail)
                   IS DISTINCT FROM
                   (l.observed_at, l.measure_mm, l.measure_pct, l.threshold_mm, l.threshold_pct, l.detail)
              ELSE app.exception_may_move_to(e, l.inspection_id) END;
  WITH live AS MATERIALIZED (
    SELECT er.id AS rule_id, x.*
      FROM app.v_exception x
      JOIN app.exception_rule er ON er.tenant_id = x.tenant_id AND er.code = x.rule_code
     WHERE x.tenant_id = v_tenant AND NOT x.resolved_by_fitment)
  INSERT INTO app.exception (tenant_id, rule_id, subject_type, subject_id, detail, severity, vehicle_id,
                             position_code, position_code_2, is_spare, axle_class, tyre_id,
                             raised_inspection_id, inspection_id, observed_at, measure_mm, measure_pct,
                             threshold_mm, threshold_pct)
  SELECT DISTINCT ON (l.rule_id, l.subject_type, l.subject_id)
         v_tenant, l.rule_id, l.subject_type, l.subject_id, l.detail, l.severity, l.vehicle_id,
         l.position_code, l.position_code_2, l.is_spare, l.axle_class, l.tyre_id,
         l.inspection_id, l.inspection_id, l.observed_at, l.measure_mm, l.measure_pct,
         l.threshold_mm, l.threshold_pct
    FROM live l
   WHERE NOT EXISTS (SELECT 1 FROM app.exception e
                      WHERE e.tenant_id = v_tenant AND e.rule_id = l.rule_id
                        AND e.subject_type = l.subject_type AND e.subject_id = l.subject_id
                        AND (e.state IN ('RAISED', 'ACKNOWLEDGED', 'ACTIONED')
                             OR (e.closed_because IN ('BY_HAND', 'TYRE_LEFT')
                                 AND e.inspection_id = l.inspection_id)))
     AND NOT (l.tyre_id IS NOT NULL
              AND EXISTS (SELECT 1 FROM app.tyre_event te
                           WHERE te.tenant_id = v_tenant AND te.tyre_id = l.tyre_id
                             AND te.type IN ('REMOVED', 'ROTATED') AND te.recorded_at > l.observed_at))
   ORDER BY l.rule_id, l.subject_type, l.subject_id, l.observed_at DESC;
  GET DIAGNOSTICS v_raised = ROW_COUNT;
  RETURN v_raised;
END $function$;

REVOKE ALL ON FUNCTION app.evaluate_exceptions FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.evaluate_exceptions TO app_rw;

CREATE OR REPLACE FUNCTION app.exception_moves_once()
 RETURNS trigger
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  who text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'RAISED' OR NEW.assignee_id IS NOT NULL OR NEW.acknowledged_at IS NOT NULL
       OR NEW.actioned_at IS NOT NULL OR NEW.action_note IS NOT NULL OR NEW.closed_at IS NOT NULL
       OR NEW.closed_by IS NOT NULL OR NEW.closed_because IS NOT NULL OR NEW.resolution_note IS NOT NULL
       OR NEW.resolving_event_id IS NOT NULL OR NEW.resolving_inspection_id IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'TY030',
        MESSAGE = 'an exception is raised open and unassigned, with no history';
    END IF;
    NEW.raised_at := now();
    RETURN NEW;
  END IF;
  IF OLD.state IN ('CLOSED', 'SUPPRESSED') THEN
    RAISE EXCEPTION USING ERRCODE = 'TY030',
      MESSAGE = format('this exception is %s; a closed exception never changes', lower(OLD.state::text));
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state AND NOT app.exception_move_allowed(OLD.state, NEW.state) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY030',
      MESSAGE = format('an exception does not move from %s to %s', lower(OLD.state::text), lower(NEW.state::text));
  END IF;
  IF NEW.action_note IS DISTINCT FROM OLD.action_note
     AND NOT (NEW.state = 'ACTIONED' AND OLD.state <> 'ACTIONED') THEN
    RAISE EXCEPTION USING ERRCODE = 'TY030',
      MESSAGE = 'a note on mark actioned is written with the move';
  END IF;
  IF NEW.state IS DISTINCT FROM 'CLOSED'
     AND (NEW.closed_because IS DISTINCT FROM OLD.closed_because
          OR NEW.resolution_note IS DISTINCT FROM OLD.resolution_note
          OR NEW.resolving_event_id IS DISTINCT FROM OLD.resolving_event_id
          OR NEW.resolving_inspection_id IS DISTINCT FROM OLD.resolving_inspection_id) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY030',
      MESSAGE = 'a close''s reason, note and resolution are written with the close';
  END IF;
  IF NEW.inspection_id IS DISTINCT FROM OLD.inspection_id
     AND NOT app.exception_may_move_to(OLD, NEW.inspection_id) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY030',
      MESSAGE = 'an exception''s last-seen inspection moves only to its unit''s latest inspection that is not voided, and only forward unless the one it holds was voided';
  END IF;

  IF NEW.state = 'CLOSED' THEN
    IF NEW.closed_because = 'BY_HAND' THEN
      IF NOT COALESCE(NEW.resolution_note, '') ~ '\S' THEN
        RAISE EXCEPTION USING ERRCODE = 'TY030',
          MESSAGE = 'a close by hand needs a note saying what was done';
      END IF;
      IF app.current_actor_id() IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = 'TY030',
          MESSAGE = 'a close by hand names who closed it, and no one is bound to this request';
      END IF;
    ELSIF NEW.closed_because = 'RULE_DISABLED' THEN
      IF NOT EXISTS (SELECT 1 FROM app.exception_rule er
                      WHERE er.tenant_id = OLD.tenant_id AND er.id = NEW.rule_id AND NOT er.enabled) THEN
        RAISE EXCEPTION USING ERRCODE = 'TY030',
          MESSAGE = 'this exception cannot close because its rule was turned off: the rule is still turned on';
      END IF;
    ELSIF NEW.closed_because = 'INSPECTION_VOIDED' THEN
      IF NOT EXISTS (SELECT 1 FROM app.inspection i
                      WHERE i.tenant_id = OLD.tenant_id AND i.id = NEW.inspection_id AND i.state = 'VOIDED') THEN
        RAISE EXCEPTION USING ERRCODE = 'TY030',
          MESSAGE = 'this exception cannot close as voided: the inspection it was last seen on is not voided';
      END IF;
    ELSIF NEW.closed_because = 'TYRE_LEFT' THEN
      IF OLD.tyre_id IS NULL
         OR app.tyre_holds_position(OLD.tenant_id, OLD.tyre_id, OLD.vehicle_id, OLD.position_code) THEN
        RAISE EXCEPTION USING ERRCODE = 'TY030',
          MESSAGE = 'this exception cannot close because its tyre left: the tyre still holds its position';
      END IF;
      IF NEW.resolving_event_id IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM app.tyre_departures(OLD.tenant_id, OLD.tyre_id, OLD.vehicle_id, OLD.position_code) d
                          WHERE d.event_id = NEW.resolving_event_id) THEN
        RAISE EXCEPTION USING ERRCODE = 'TY030',
          MESSAGE = 'that event is not a removal or rotation of this tyre from this position';
      END IF;
    ELSIF NEW.closed_because = 'CLEARED' AND NEW.resolving_inspection_id IS NOT NULL THEN
      IF NOT app.inspection_clears_exception(NEW, NEW.resolving_inspection_id) THEN
        RAISE EXCEPTION USING ERRCODE = 'TY030',
          MESSAGE = 'that inspection cannot clear this exception: it is not the unit''s latest inspection, it is not later than the one the exception was last seen on, or it did not read what the rule needs';
      END IF;
    END IF;
    IF (NEW.resolving_event_id IS NOT NULL AND NEW.closed_because IS DISTINCT FROM 'TYRE_LEFT')
       OR (NEW.resolving_inspection_id IS NOT NULL AND NEW.closed_because IS DISTINCT FROM 'CLEARED') THEN
      RAISE EXCEPTION USING ERRCODE = 'TY030',
        MESSAGE = 'a close cites a removal or rotation only when the tyre left, and an inspection only when one cleared it';
    END IF;
  END IF;
  IF NEW.assignee_id IS DISTINCT FROM OLD.assignee_id AND NEW.assignee_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM app.exception_assignees(NEW.id) a WHERE a.user_id = NEW.assignee_id) THEN
    SELECT u.display_name INTO who FROM app.app_user u
     WHERE u.tenant_id = OLD.tenant_id AND u.id = NEW.assignee_id;
    RAISE EXCEPTION USING ERRCODE = 'TY031',
      MESSAGE = format('%s cannot be given this exception; it goes to a controller, an org admin or a depot manager of the unit''s depot',
                       COALESCE(who, 'that user'));
  END IF;
  NEW.raised_at := OLD.raised_at;
  NEW.acknowledged_at := CASE
    WHEN NEW.state IS DISTINCT FROM OLD.state
         AND (NEW.state IN ('ACKNOWLEDGED', 'ACTIONED') OR NEW.closed_because = 'BY_HAND')
      THEN COALESCE(OLD.acknowledged_at, now())
    ELSE OLD.acknowledged_at END;
  NEW.actioned_at := CASE WHEN NEW.state = 'ACTIONED' AND OLD.state <> 'ACTIONED' THEN now()
                          ELSE OLD.actioned_at END;
  IF NEW.state = 'CLOSED' THEN
    NEW.closed_at := now();
    NEW.closed_by := app.current_actor_id();
  ELSE
    NEW.closed_at := OLD.closed_at;
    NEW.closed_by := OLD.closed_by;
  END IF;
  RETURN NEW;
END $function$;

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
      SELECT COALESCE(lr.governing_tread_mm, o.last_tread_mm) INTO mate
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
              ORDER BY i.submitted_at DESC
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
         last_tread_mm    = CASE WHEN t.last_tread_at IS NULL OR t.last_tread_at < stamp
                                 THEN p_tread_mm ELSE t.last_tread_mm END,
         last_tread_at    = CASE WHEN t.last_tread_at IS NULL OR t.last_tread_at < stamp
                                 THEN stamp ELSE t.last_tread_at END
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

CREATE OR REPLACE FUNCTION app.inspection_clears_exception(p_exception app.exception, p_inspection uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
  SELECT EXISTS (SELECT 1 FROM app.v_latest_unit_inspection lt
                  WHERE lt.tenant_id = p_exception.tenant_id AND lt.vehicle_id = p_exception.vehicle_id
                    AND lt.inspection_id = p_inspection)
     AND app.inspection_follows(p_exception.tenant_id, p_inspection, p_exception.inspection_id)
     AND COALESCE((
       SELECT CASE er.cleared_by
                WHEN 'TREAD_READING' THEN
                  EXISTS (SELECT 1 FROM app.reading r
                            JOIN app.position p ON p.tenant_id = p_exception.tenant_id AND p.id = r.position_id
                           WHERE r.tenant_id = p_exception.tenant_id AND r.inspection_id = p_inspection
                             AND r.vehicle_id = p_exception.vehicle_id AND p.code = p_exception.position_code
                             AND r.tyre_id = p_exception.tyre_id AND r.governing_tread_mm IS NOT NULL)
                  AND (p_exception.position_code_2 IS NULL
                       OR EXISTS (SELECT 1 FROM app.reading r
                                    JOIN app.position p ON p.tenant_id = p_exception.tenant_id AND p.id = r.position_id
                                   WHERE r.tenant_id = p_exception.tenant_id AND r.inspection_id = p_inspection
                                     AND r.vehicle_id = p_exception.vehicle_id AND p.code = p_exception.position_code_2
                                     AND r.governing_tread_mm IS NOT NULL))
                WHEN 'PRESSURE_READING' THEN
                  EXISTS (SELECT 1 FROM app.reading r
                            JOIN app.position p ON p.tenant_id = p_exception.tenant_id AND p.id = r.position_id
                           WHERE r.tenant_id = p_exception.tenant_id AND r.inspection_id = p_inspection
                             AND r.vehicle_id = p_exception.vehicle_id AND p.code = p_exception.position_code
                             AND r.tyre_id = p_exception.tyre_id AND r.pressure_kpa IS NOT NULL)
                WHEN 'ANY_INSPECTION' THEN true
                ELSE false
              END
         FROM app.exception_rule er
        WHERE er.tenant_id = p_exception.tenant_id AND er.id = p_exception.rule_id), false)
$function$;

REVOKE ALL ON FUNCTION app.inspection_clears_exception FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.inspection_clears_exception TO app_rw;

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
        MESSAGE = 'an accepted casing carries a value above zero; a zero belongs to a rejection (FR-TYR-009)';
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
      MESSAGE = 'a photograph is attached only by the user who captured its inspection (ADR-0026)';
  END IF;
  NEW.slot := (SELECT count(*) FROM app.photo p
                WHERE p.tenant_id = NEW.tenant_id AND p.reading_id = NEW.reading_id) + 1;
  lim := (app.photo_settings(NEW.tenant_id, now()) ->> 'maxPerPosition')::int;
  IF NEW.slot > lim THEN
    RAISE EXCEPTION USING ERRCODE = 'TY034',
      MESSAGE = 'this reading already carries as many photographs as the fleet allows on one tyre (NFR-CST-006)';
  END IF;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION app.provision_catalogue(p_payload jsonb)
 RETURNS TABLE(section text, inserted integer)
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  tid   uuid := app.current_tenant_id();
  today date := (now() AT TIME ZONE 'UTC')::date;
  r     record;
  lbl   text;
  nm    text;
  val   text;
  bname text;
  which text;
  prev  bigint;
  sz    uuid;
  br    uuid;
  amt   numeric;
  eff   date;
  extra text;
  n_sizes     int := 0;
  n_brands    int := 0;
  n_patterns  int := 0;
  n_estimates int := 0;
  n_prices    int := 0;
BEGIN
  IF tid IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY024',
      MESSAGE = 'a catalogue load needs app.tenant_id bound to the fleet it loads into';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.tenant t WHERE t.id = tid) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY024',
      MESSAGE = format('app.tenant_id %s names no fleet', tid);
  END IF;
  IF jsonb_typeof(p_payload) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY024',
      MESSAGE = 'a catalogue file is one JSON object of sections: sizes, brands, patterns, casing_estimates and price_list';
  END IF;
  SELECT min(k.key) INTO extra FROM jsonb_object_keys(p_payload) AS k(key)
   WHERE k.key NOT IN ('sizes', 'brands', 'patterns', 'casing_estimates', 'price_list');
  IF extra IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY024',
      MESSAGE = format('%L is not a section; the sections are sizes, brands, patterns, casing_estimates and price_list', extra);
  END IF;

  FOR r IN SELECT f.pos, f.rw
             FROM app.catalogue_file_rows(p_payload, 'sizes', ARRAY['name', 'construction']) f LOOP
    lbl := format('sizes row %s', r.pos);
    nm  := app.catalogue_file_text(r.rw, 'name', lbl, true);
    val := app.catalogue_file_text(r.rw, 'construction', lbl, false);
    IF val NOT IN ('RADIAL', 'CROSS_PLY') THEN
      RAISE EXCEPTION USING ERRCODE = 'TY024',
        MESSAGE = format('%s: construction is RADIAL or CROSS_PLY, not %L', lbl, val);
    END IF;
    SELECT min(e.ordinality) INTO prev
      FROM jsonb_array_elements(p_payload -> 'sizes') WITH ORDINALITY e
     WHERE e.ordinality < r.pos AND e.value ->> 'name' = nm;
    IF prev IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'TY024',
        MESSAGE = format('%s: the name %L repeats sizes row %s; a file names each entry once', lbl, nm, prev);
    END IF;
    IF EXISTS (SELECT 1 FROM app.tyre_size s WHERE s.tenant_id = tid AND s.name = nm) THEN
      RAISE EXCEPTION USING ERRCODE = 'TY024',
        MESSAGE = format('%s: this fleet already has the size %L; a load adds rows and never changes one', lbl, nm);
    END IF;
    INSERT INTO app.tyre_size (tenant_id, name, construction, created_by)
    VALUES (tid, nm, val, app.current_actor_id());
    n_sizes := n_sizes + 1;
  END LOOP;

  FOR r IN SELECT f.pos, f.rw
             FROM app.catalogue_file_rows(p_payload, 'brands', ARRAY['name']) f LOOP
    lbl := format('brands row %s', r.pos);
    nm  := app.catalogue_file_text(r.rw, 'name', lbl, true);
    SELECT min(e.ordinality) INTO prev
      FROM jsonb_array_elements(p_payload -> 'brands') WITH ORDINALITY e
     WHERE e.ordinality < r.pos AND e.value ->> 'name' = nm;
    IF prev IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'TY024',
        MESSAGE = format('%s: the name %L repeats brands row %s; a file names each entry once', lbl, nm, prev);
    END IF;
    IF EXISTS (SELECT 1 FROM app.tyre_brand b WHERE b.tenant_id = tid AND b.name = nm) THEN
      RAISE EXCEPTION USING ERRCODE = 'TY024',
        MESSAGE = format('%s: this fleet already has the brand %L; a load adds rows and never changes one', lbl, nm);
    END IF;
    INSERT INTO app.tyre_brand (tenant_id, name, created_by) VALUES (tid, nm, app.current_actor_id());
    n_brands := n_brands + 1;
  END LOOP;

  FOR r IN SELECT f.pos, f.rw
             FROM app.catalogue_file_rows(p_payload, 'patterns', ARRAY['name', 'brand', 'applies_to']) f LOOP
    lbl := format('patterns row %s', r.pos);
    nm  := app.catalogue_file_text(r.rw, 'name', lbl, true);
    val := app.catalogue_file_text(r.rw, 'applies_to', lbl, true);
    IF val NOT IN ('NEW', 'RETREAD', 'BOTH') THEN
      RAISE EXCEPTION USING ERRCODE = 'TY024',
        MESSAGE = format('%s: applies_to is NEW, RETREAD or BOTH, not %L', lbl, val);
    END IF;
    bname := app.catalogue_file_text(r.rw, 'brand', lbl, false);
    br := NULL;
    IF bname IS NOT NULL THEN
      SELECT b.id INTO br FROM app.tyre_brand b WHERE b.tenant_id = tid AND b.name = bname;
      IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'TY024',
          MESSAGE = format('%s: this fleet has no brand named %L', lbl, bname);
      END IF;
    END IF;
    SELECT min(e.ordinality) INTO prev
      FROM jsonb_array_elements(p_payload -> 'patterns') WITH ORDINALITY e
     WHERE e.ordinality < r.pos AND e.value ->> 'name' = nm;
    IF prev IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'TY024',
        MESSAGE = format('%s: the name %L repeats patterns row %s; a file names each entry once', lbl, nm, prev);
    END IF;
    IF EXISTS (SELECT 1 FROM app.tyre_pattern p WHERE p.tenant_id = tid AND p.name = nm) THEN
      RAISE EXCEPTION USING ERRCODE = 'TY024',
        MESSAGE = format('%s: this fleet already has the pattern %L; a load adds rows and never changes one', lbl, nm);
    END IF;
    INSERT INTO app.tyre_pattern (tenant_id, name, brand_id, applies_to, created_by)
    VALUES (tid, nm, br, val, app.current_actor_id());
    n_patterns := n_patterns + 1;
  END LOOP;

  FOR r IN SELECT f.pos, f.rw
             FROM app.catalogue_file_rows(p_payload, 'casing_estimates',
                                          ARRAY['size', 'estimated_value', 'effective_from']) f LOOP
    lbl := format('casing_estimates row %s', r.pos);
    nm  := app.catalogue_file_text(r.rw, 'size', lbl, true);
    SELECT s.id INTO sz FROM app.tyre_size s WHERE s.tenant_id = tid AND s.name = nm;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'TY024',
        MESSAGE = format('%s: this fleet has no size named %L', lbl, nm);
    END IF;
    amt := app.catalogue_file_money(r.rw, 'estimated_value', lbl);
    eff := app.catalogue_file_date(r.rw, 'effective_from', lbl);
    SELECT min(e.ordinality) INTO prev
      FROM jsonb_array_elements(p_payload -> 'casing_estimates') WITH ORDINALITY e
     WHERE e.ordinality < r.pos AND e.value ->> 'size' = nm
       AND e.value ->> 'effective_from' = r.rw ->> 'effective_from';
    IF prev IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'TY024',
        MESSAGE = format('%s: the size %L effective %s repeats casing_estimates row %s',
                         lbl, nm, to_char(eff, 'YYYY-MM-DD'), prev);
    END IF;
    IF EXISTS (SELECT 1 FROM app.casing_estimate_by_size e
                WHERE e.tenant_id = tid AND e.size_id = sz AND e.effective_from = eff) THEN
      RAISE EXCEPTION USING ERRCODE = 'TY024',
        MESSAGE = format('%s: the size %L already has a casing estimate effective %s; a change is a new row with a later effective_from',
                         lbl, nm, to_char(eff, 'YYYY-MM-DD'));
    END IF;
    IF eff < today AND EXISTS (SELECT 1 FROM app.casing_estimate_by_size e
                                WHERE e.tenant_id = tid AND e.size_id = sz) THEN
      RAISE EXCEPTION USING ERRCODE = 'TY024',
        MESSAGE = format('%s: the size %L already has a casing estimate, so a new one is dated today (UTC) or later; one effective %s would re-price valuations already computed',
                         lbl, nm, to_char(eff, 'YYYY-MM-DD'));
    END IF;
    IF eff < today AND EXISTS (SELECT 1 FROM app.tyre t WHERE t.tenant_id = tid AND t.size_id = sz) THEN
      RAISE EXCEPTION USING ERRCODE = 'TY024',
        MESSAGE = format('%s: this fleet already holds tyres of the size %L, so its first casing estimate is dated today (UTC) or later; one effective %s would re-price valuations already computed',
                         lbl, nm, to_char(eff, 'YYYY-MM-DD'));
    END IF;
    INSERT INTO app.casing_estimate_by_size (tenant_id, size_id, estimated_value, effective_from, created_by)
    VALUES (tid, sz, amt, eff, app.current_actor_id());
    n_estimates := n_estimates + 1;
  END LOOP;

  FOR r IN SELECT f.pos, f.rw
             FROM app.catalogue_file_rows(p_payload, 'price_list',
                                          ARRAY['size', 'brand', 'typical_price', 'effective_from']) f LOOP
    lbl := format('price_list row %s', r.pos);
    nm  := app.catalogue_file_text(r.rw, 'size', lbl, true);
    SELECT s.id INTO sz FROM app.tyre_size s WHERE s.tenant_id = tid AND s.name = nm;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'TY024',
        MESSAGE = format('%s: this fleet has no size named %L', lbl, nm);
    END IF;
    bname := app.catalogue_file_text(r.rw, 'brand', lbl, false);
    br := NULL;
    IF bname IS NOT NULL THEN
      SELECT b.id INTO br FROM app.tyre_brand b WHERE b.tenant_id = tid AND b.name = bname;
      IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'TY024',
          MESSAGE = format('%s: this fleet has no brand named %L', lbl, bname);
      END IF;
    END IF;
    amt := app.catalogue_file_money(r.rw, 'typical_price', lbl);
    eff := app.catalogue_file_date(r.rw, 'effective_from', lbl);
    which := CASE WHEN bname IS NULL THEN 'with no brand' ELSE format('for the brand %L', bname) END;
    SELECT min(e.ordinality) INTO prev
      FROM jsonb_array_elements(p_payload -> 'price_list') WITH ORDINALITY e
     WHERE e.ordinality < r.pos AND e.value ->> 'size' = nm
       AND e.value ->> 'brand' IS NOT DISTINCT FROM bname
       AND e.value ->> 'effective_from' = r.rw ->> 'effective_from';
    IF prev IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'TY024',
        MESSAGE = format('%s: the size %L %s effective %s repeats price_list row %s',
                         lbl, nm, which, to_char(eff, 'YYYY-MM-DD'), prev);
    END IF;
    IF EXISTS (SELECT 1 FROM app.tyre_price_list p
                WHERE p.tenant_id = tid AND p.size_id = sz
                  AND p.brand_id IS NOT DISTINCT FROM br AND p.effective_from = eff) THEN
      RAISE EXCEPTION USING ERRCODE = 'TY024',
        MESSAGE = format('%s: the size %L already has a price %s effective %s; a change is a new row with a later effective_from',
                         lbl, nm, which, to_char(eff, 'YYYY-MM-DD'));
    END IF;
    INSERT INTO app.tyre_price_list (tenant_id, size_id, brand_id, typical_price, effective_from, created_by)
    VALUES (tid, sz, br, amt, eff, app.current_actor_id());
    n_prices := n_prices + 1;
  END LOOP;

  RETURN QUERY VALUES ('sizes', n_sizes), ('brands', n_brands), ('patterns', n_patterns),
                      ('casing_estimates', n_estimates), ('price_list', n_prices);
END $function$;

CREATE OR REPLACE FUNCTION app.receive_tyres(payload jsonb)
 RETURNS TABLE(tyre_id uuid, display_code text)
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  pol   app.display_code_policy;
  tz    text;
  qty   int  := COALESCE((payload->>'quantity')::int, 1);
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

  IF qty < 1 OR qty > 200 THEN
    RAISE EXCEPTION USING ERRCODE = 'TY011',
      MESSAGE = 'a receive is between 1 and 200 tyres';
  END IF;
  IF pol = 'GENERATED' AND hand IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY011',
      MESSAGE = 'this fleet''s display codes are issued by the platform; leave the code blank and the next one is assigned',
      HINT    = 'D12: under a generated scheme a hand-typed code is refused, never merely warned about';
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
  IF rate >= 100000000 THEN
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

CREATE OR REPLACE FUNCTION app.record_consent(p_purpose text, p_granted boolean, p_notice_version text, p_occurred_at timestamp with time zone DEFAULT now())
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  tid    uuid := app.current_tenant_id();
  tz     text;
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
  IF p_purpose IS NULL OR p_purpose NOT IN ('SERVICE_DELIVERY', 'ANONYMISED_BENCHMARKING') THEN
    RAISE EXCEPTION USING ERRCODE = 'TY027',
      MESSAGE = format('%L is not a consent purpose; the purposes are SERVICE_DELIVERY and ANONYMISED_BENCHMARKING',
                       p_purpose);
  END IF;
  IF p_granted IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY027',
      MESSAGE = 'a consent record states whether consent was granted or withdrawn';
  END IF;
  IF p_notice_version IS NULL OR btrim(p_notice_version) = '' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY027',
      MESSAGE = 'a consent record names the notice version the client signed';
  END IF;
  IF p_occurred_at IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY027',
      MESSAGE = 'a consent record states when consent was given';
  END IF;
  IF p_occurred_at > now() THEN
    RAISE EXCEPTION USING ERRCODE = 'TY027',
      MESSAGE = 'consent is recorded as given now or earlier, never at a future time';
  END IF;
  SELECT max(c.occurred_at) INTO latest FROM app.tenant_consent c
   WHERE c.tenant_id = tid AND c.purpose_code = p_purpose;
  IF p_occurred_at <= latest THEN
    RAISE EXCEPTION USING ERRCODE = 'TY027',
      MESSAGE = format('the latest %s consent record is dated %s %s; a new one is dated after it',
                       p_purpose, to_char(latest AT TIME ZONE tz, 'YYYY-MM-DD HH24:MI:SS'), tz);
  END IF;

  INSERT INTO app.tenant_consent (tenant_id, purpose_code, granted, notice_version, actor_id, occurred_at)
  VALUES (tid, p_purpose, p_granted, p_notice_version, app.current_actor_id(), p_occurred_at)
  RETURNING id INTO new_id;
  RETURN new_id;
END $function$;

CREATE OR REPLACE FUNCTION app.refuse_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
BEGIN
  RAISE EXCEPTION USING ERRCODE = 'TY035',
    MESSAGE = format('a %s row is never edited; a change is a new row', TG_TABLE_NAME);
END $function$;

CREATE OR REPLACE FUNCTION app.retread_job_returns_once()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
BEGIN
  IF OLD.returned_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY036',
      MESSAGE = 'a returned retread job cannot be changed',
      HINT    = 'a retread job is final once its return is logged (rule 3)';
  END IF;
  IF (to_jsonb(NEW) - 'returned_at' - 'casing_accepted' - 'report_reference' - 'retread_cost'
                    - 'post_tread_mm' - 'casing_value' - 'new_pattern_id' - 'turnaround_days'
                    - 'updated_at' - 'updated_by')
     IS DISTINCT FROM
     (to_jsonb(OLD) - 'returned_at' - 'casing_accepted' - 'report_reference' - 'retread_cost'
                    - 'post_tread_mm' - 'casing_value' - 'new_pattern_id' - 'turnaround_days'
                    - 'updated_at' - 'updated_by') THEN
    RAISE EXCEPTION USING ERRCODE = 'TY036',
      MESSAGE = 'an open retread job''s dispatch cannot be changed',
      HINT    = 'an open job changes only in its return''s columns (rule 3)';
  END IF;
  IF NEW.returned_at IS NOT NULL AND (
       NOT EXISTS (
         SELECT 1 FROM app.tyre_event e
          WHERE e.tenant_id = OLD.tenant_id AND e.tyre_id = OLD.tyre_id
            AND e.type::text = CASE WHEN NEW.casing_accepted THEN 'RETURNED' ELSE 'SCRAPPED' END
            AND e.payload ->> 'retread_job_id' = OLD.id::text
            AND e.recorded_at = transaction_timestamp())
       OR EXISTS (
         SELECT 1 FROM app.tyre t
          WHERE t.tenant_id = OLD.tenant_id AND t.id = OLD.tyre_id AND t.state = 'AT_RETREADER')
       OR NOT EXISTS (
         SELECT 1 FROM app.casing_valuation cv
          WHERE cv.tenant_id = OLD.tenant_id AND cv.tyre_id = OLD.tyre_id
            AND cv.retread_job_id = OLD.id)) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY036',
      MESSAGE = 'a retread job is returned only with its return''s event, tyre move and casing valuation',
      HINT    = 'log the return through app.log_retread_return (FR-FIT-021)';
  END IF;
  RETURN NEW;
END $function$;

REVOKE ALL ON FUNCTION app.retread_job_returns_once FROM PUBLIC;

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
  fit_at     timestamptz;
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
    SELECT f.fitted_at INTO fit_at FROM app.fitment f
     WHERE f.tyre_id = (m->>'tyre_id')::uuid AND f.removed_at IS NULL;
    IF stamp < fit_at THEN
      RAISE EXCEPTION USING ERRCODE = 'TY012',
        MESSAGE = format('tyre %s was fitted at %s; a rotation cannot predate its own fitment',
                         m->>'tyre_id', app.tenant_ts_text(fit_at, true));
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
       SET last_tread_mm = CASE WHEN t.last_tread_at IS NULL OR t.last_tread_at < stamp
                                THEN mv.tread ELSE t.last_tread_mm END,
           last_tread_at = CASE WHEN t.last_tread_at IS NULL OR t.last_tread_at < stamp
                                THEN stamp ELSE t.last_tread_at END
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

CREATE OR REPLACE FUNCTION app.set_tyre_cost(p_tyre uuid, p_price numeric, p_source app.cost_source)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  cur      numeric;
  st       app.tyre_state;
  retreads int;
  tread    numeric;
  rate     numeric;
  rcpt     uuid;
  price numeric(12,2);
BEGIN
  SELECT t.purchase_price, t.state, t.retread_count, t.new_tread_mm, t.rand_per_mm, t.receipt_id
    INTO cur, st, retreads, tread, rate, rcpt
    FROM app.tyre t
   WHERE t.id = p_tyre AND t.tenant_id = app.current_tenant_id()
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such tyre in this fleet';
  END IF;
  IF rcpt IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY013',
      MESSAGE = 'this tyre was received on a receipt, so its price is recorded on the receipt for the whole set; open the receipt to record it';
  END IF;
  IF st IN ('SCRAPPED','SOLD','LOST') THEN
    RAISE EXCEPTION USING ERRCODE = 'TY013',
      MESSAGE = format('this tyre is %s and has left the fleet; its cost cannot be recorded now', st);
  END IF;
  IF cur IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY013',
      MESSAGE = 'this tyre''s cost is already recorded',
      HINT    = 'a correction is a decision this surface does not take; raise it against TYRE-48';
  END IF;
  IF p_price IS NULL OR p_price < 0 OR p_price = 'NaN' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY013', MESSAGE = 'a cost is a non-negative amount';
  END IF;
  IF p_source = 'UNKNOWN' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY013',
      MESSAGE = 'a purchase price needs a known cost source; choose invoice or price list estimate';
  END IF;
  price := p_price;
  rate := app.costed_rand_per_mm(retreads, tread, rate, price, 'this tyre');
  UPDATE app.tyre
     SET purchase_price = price, cost_source = p_source, rand_per_mm = rate
   WHERE id = p_tyre AND tenant_id = app.current_tenant_id();
END $function$;

CREATE OR REPLACE FUNCTION app.start_trip(p_motive uuid, p_driver uuid, p_add_trailers uuid[] DEFAULT '{}'::uuid[])
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  v_tenant     uuid := app.current_tenant_id();
  adds         uuid[] := COALESCE(p_add_trailers, '{}'::uuid[]);
  usr          app.app_user;
  veh          app.vehicle;
  prior_motive uuid;
  rig          uuid;
  trailer      uuid;
  unit         text;
  kind         app.unit_kind;
  holder       uuid;
  holder_fleet text;
  blocked      text;
  towed        jsonb;
  trip         uuid;
BEGIN
  SELECT * INTO usr FROM app.app_user u
   WHERE u.tenant_id = v_tenant AND u.id = p_driver
     FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such user in this fleet';
  END IF;
  IF NOT usr.active THEN
    RAISE EXCEPTION USING ERRCODE = 'TY028', MESSAGE = format('%s is no longer active', usr.display_name);
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(adds) a WHERE a IS NULL) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY028', MESSAGE = 'every added trailer names a unit';
  END IF;

  SELECT t.vehicle_id INTO prior_motive FROM app.trip t
   WHERE t.tenant_id = v_tenant AND t.user_id = p_driver AND t.ended_at IS NULL;
  PERFORM 1 FROM app.vehicle v
   WHERE v.tenant_id = v_tenant
     AND v.id IN (SELECT p_motive
                  UNION ALL
                  SELECT cm.vehicle_id
                    FROM app.combination c
                    JOIN app.combination_member cm ON cm.tenant_id = c.tenant_id AND cm.combination_id = c.id
                   WHERE c.tenant_id = v_tenant AND c.motive_vehicle_id = p_motive AND c.effective_to IS NULL
                  UNION ALL
                  SELECT a FROM unnest(adds) a
                  UNION ALL
                  SELECT prior_motive)
   ORDER BY v.id
     FOR UPDATE;

  SELECT * INTO veh FROM app.vehicle v WHERE v.tenant_id = v_tenant AND v.id = p_motive;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such unit in this fleet';
  END IF;
  IF veh.unit_kind = 'TRAILER' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY028',
      MESSAGE = format('a trip is driven on a horse, rigid or light vehicle; %s is a trailer', veh.fleet_number);
  END IF;
  IF veh.status IN ('DISPOSED', 'INACTIVE') THEN
    RAISE EXCEPTION USING ERRCODE = 'TY028',
      MESSAGE = format('%s is %s; a retired unit does not go on a trip', veh.fleet_number, lower(veh.status::text));
  END IF;
  SELECT c.id INTO rig FROM app.combination c
   WHERE c.tenant_id = v_tenant AND c.motive_vehicle_id = p_motive AND c.effective_to IS NULL;
  FOREACH trailer IN ARRAY adds LOOP
    SELECT v.fleet_number, v.unit_kind INTO unit, kind
      FROM app.vehicle v WHERE v.tenant_id = v_tenant AND v.id = trailer;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such unit in this fleet';
    END IF;
    IF kind <> 'TRAILER' THEN
      RAISE EXCEPTION USING ERRCODE = 'TY028',
        MESSAGE = format('only a trailer is added to a trip; %s is a %s', unit, lower(kind::text));
    END IF;
    SELECT c.motive_vehicle_id, mv.fleet_number INTO holder, holder_fleet
      FROM app.combination_member cm
      JOIN app.combination c ON c.tenant_id = cm.tenant_id AND c.id = cm.combination_id
      JOIN app.vehicle mv ON mv.tenant_id = c.tenant_id AND mv.id = c.motive_vehicle_id
     WHERE cm.tenant_id = v_tenant AND cm.vehicle_id = trailer
       AND cm.vehicle_id <> c.motive_vehicle_id AND c.effective_to IS NULL;
    IF FOUND AND holder = p_motive THEN
      RAISE EXCEPTION USING ERRCODE = 'TY028',
        MESSAGE = format('%s is already coupled to %s', unit, holder_fleet);
    ELSIF FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'TY028',
        MESSAGE = format('%s is coupled to %s; free it before adding it to this trip', unit, holder_fleet);
    END IF;
  END LOOP;
  SELECT string_agg(format('%s due %s', b.fleet_number, to_char(b.due_on, 'YYYY-MM-DD')), ', '
                    ORDER BY b.walk_order) INTO blocked
    FROM (SELECT x.fleet_number, min(x.due_on) AS due_on, min(x.walk_order) AS walk_order
            FROM app.trip_start_blockers(p_motive, adds) x
           GROUP BY x.vehicle_id, x.fleet_number) b;
  IF blocked IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY028',
      MESSAGE = 'a trip cannot start before its due inspections are done: ' || blocked;
  END IF;

  IF EXISTS (SELECT 1 FROM app.trip t
              WHERE t.tenant_id = v_tenant AND t.ended_at IS NULL
                AND (t.vehicle_id = p_motive OR t.user_id = p_driver) AND t.started_at > now()) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY028',
      MESSAGE = 'this unit or driver went on another trip while this one was being started; refresh and try again';
  END IF;
  UPDATE app.trip t SET ended_at = now(), ended_by = app.current_actor_id()
   WHERE t.tenant_id = v_tenant AND t.ended_at IS NULL
     AND (t.vehicle_id = p_motive OR t.user_id = p_driver);
  IF cardinality(adds) > 0 THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('vehicle_id', cm.vehicle_id, 'descriptor', cm.descriptor)
                              ORDER BY cm.sequence), '[]'::jsonb)
      INTO towed
      FROM app.combination_member cm
     WHERE cm.tenant_id = v_tenant AND cm.combination_id = rig AND cm.vehicle_id <> p_motive;
    towed := towed || (SELECT jsonb_agg(jsonb_build_object('vehicle_id', a.id) ORDER BY a.ord)
                         FROM unnest(adds) WITH ORDINALITY a(id, ord));
    IF rig IS NOT NULL THEN
      PERFORM app.end_combination_at(rig, now());
    END IF;
    PERFORM app.create_combination_at(p_motive, towed, now());
  END IF;

  INSERT INTO app.trip (tenant_id, vehicle_id, user_id, started_at, started_by, combination_id)
  VALUES (v_tenant, p_motive, p_driver, now(), app.current_actor_id(),
          (SELECT c.id FROM app.combination c
            WHERE c.tenant_id = v_tenant AND c.motive_vehicle_id = p_motive AND c.effective_to IS NULL))
  RETURNING id INTO trip;
  RETURN trip;
END $function$;

ALTER FUNCTION app.start_trip OWNER TO app_writer;
REVOKE ALL ON FUNCTION app.start_trip FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.start_trip TO app_rw;

CREATE OR REPLACE FUNCTION app.submit_cites_task(p_payload jsonb)
 RETURNS void
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  v_tenant uuid := app.current_tenant_id();
  v_actor  uuid := app.current_actor_id();
  v_unit   uuid;
  v_fleet  text;
  w        tstzrange;
BEGIN
  IF EXISTS (SELECT 1 FROM app.inspection i
              WHERE i.tenant_id = v_tenant
                AND i.client_uuid = (p_payload ->> 'client_uuid')::uuid
                AND i.user_id = v_actor) THEN
    RETURN;
  END IF;

  IF (p_payload ->> 'task_id') IS NULL THEN
    RAISE EXCEPTION 'this inspection names no inspection task' USING ERRCODE = 'TY029';
  END IF;
  SELECT k.vehicle_id INTO v_unit FROM app.inspection_task k
   WHERE k.tenant_id = v_tenant AND k.id = (p_payload ->> 'task_id')::uuid;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'this inspection names a task that is not in this fleet' USING ERRCODE = 'TY029';
  END IF;
  w := app.capture_window(p_payload);
  IF NOT EXISTS (
       SELECT 1
         FROM (SELECT (p_payload ->> 'vehicle_id')::uuid AS vehicle_id
               UNION ALL
               SELECT e::uuid
                 FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(p_payload -> 'observed_member_vehicle_ids') = 'array'
                                                     THEN p_payload -> 'observed_member_vehicle_ids' ELSE '[]'::jsonb END) e
               UNION ALL
               SELECT (e ->> 'vehicle_id')::uuid
                 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_payload -> 'readings') = 'array'
                                                THEN p_payload -> 'readings' ELSE '[]'::jsonb END) e
               UNION ALL
               SELECT (e ->> 'vehicle_id')::uuid
                 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_payload -> 'absent_spares') = 'array'
                                                THEN p_payload -> 'absent_spares' ELSE '[]'::jsonb END) e) u
        WHERE u.vehicle_id = v_unit)
     OR NOT app.user_could_capture(v_actor, v_unit, lower(w), upper(w)) THEN
    SELECT v.fleet_number INTO v_fleet FROM app.vehicle v
     WHERE v.tenant_id = v_tenant AND v.id = v_unit;
    RAISE EXCEPTION 'this inspection names a task on %, which it does not cover', v_fleet
      USING ERRCODE = 'TY029';
  END IF;
END $function$;

REVOKE ALL ON FUNCTION app.submit_cites_task FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.submit_cites_task TO app_rw;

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
  v_skew := COALESCE(
    (app.config_for(v_tenant, 'submitted_at_future_skew_minutes', now()) #>> '{}')::int, 5);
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
  v_hours := COALESCE(
    (app.config_for(v_tenant, 'duplicate_inspection_min_hours', now()) #>> '{}')::int, 4);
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
      COALESCE((p_payload ->> 'completeness_pct')::numeric, 100), 'SYNCED')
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
        MESSAGE = 'a target_pressure row of this fleet already covers part of this scope; only a row no other overlaps may be dated -infinity, so date this one now or later (FR-CFG-051)';
    END IF;
  ELSIF NEW.effective_from < now() THEN
    RAISE EXCEPTION USING ERRCODE = 'TY023',
      MESSAGE = 'a target_pressure row is never dated before the transaction that writes it; date it now or later (FR-CFG-051)';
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
        MESSAGE = 'this scope already has a threshold policy; only its first row may be the -infinity baseline (SRS 5.1, errata E1)';
    END IF;
  ELSIF NEW.effective_from < now() THEN
    RAISE EXCEPTION USING ERRCODE = 'TY023',
      MESSAGE = 'a threshold policy row takes effect when it is written or later, never earlier (FR-CFG-051)';
  END IF;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION app.transfer_tyre(p_tyre uuid, p_to_depot uuid, p_occurred_on date DEFAULT NULL::date, p_backdate_reason text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  stamp timestamptz;
  ty    app.tyre;
  dep   app.depot;
  held  uuid;
BEGIN
  SELECT * INTO ty FROM app.tyre t WHERE t.id = p_tyre FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such tyre in this fleet';
  END IF;
  IF ty.state <> 'IN_STOCK' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012',
      MESSAGE = format('this tyre is %s; only a tyre in stock is transferred', ty.state);
  END IF;
  SELECT * INTO dep FROM app.depot d WHERE d.id = p_to_depot;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY014', MESSAGE = 'no such depot in this fleet';
  END IF;
  IF dep.type NOT IN ('DEPOT', 'STORE') OR NOT dep.active THEN
    RAISE EXCEPTION USING ERRCODE = 'TY014',
      MESSAGE = format('%s is not an active depot or store', dep.name);
  END IF;
  SELECT d.id INTO held FROM app.depot d
   WHERE d.id = ty.current_depot_id AND d.type IN ('DEPOT', 'STORE');
  IF dep.id = held THEN
    RAISE EXCEPTION USING ERRCODE = 'TY014',
      MESSAGE = format('this tyre is already at %s', dep.name);
  END IF;
  PERFORM app.backdate_reason_ok(p_occurred_on, p_backdate_reason);
  stamp := app.place_movement(p_occurred_on, ARRAY[p_tyre]);
  UPDATE app.tyre t SET current_depot_id = p_to_depot WHERE t.id = p_tyre;
  INSERT INTO app.tyre_event (tenant_id, tyre_id, type, occurred_at,
                              from_state, to_state, reason, payload)
  VALUES (app.current_tenant_id(), p_tyre, 'TRANSFERRED', stamp,
          'IN_STOCK', 'IN_STOCK', NULLIF(btrim(COALESCE(p_backdate_reason, '')), ''),
          jsonb_build_object('from_depot_id', held, 'depot_id', p_to_depot));
END $function$;

REVOKE ALL ON FUNCTION app.transfer_tyre FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.transfer_tyre TO app_rw;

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
    CROSS JOIN LATERAL (SELECT app.removal_threshold_mm_for(t.tenant_id, bound.ts) AS mm) thr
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
         SELECT CASE WHEN t.rand_per_mm IS NOT NULL AND thr.mm IS NOT NULL
                      AND COALESCE(lr.governing_tread_mm, fb.mm) IS NOT NULL
                     THEN app.tread_value(COALESCE(lr.governing_tread_mm, fb.mm),
                                          thr.mm, t.rand_per_mm) END AS val) tv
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

CREATE OR REPLACE TRIGGER threshold_policy_written_once BEFORE UPDATE ON app.threshold_policy
  FOR EACH ROW EXECUTE FUNCTION app.refuse_update();

CREATE OR REPLACE TRIGGER configuration_written_once BEFORE UPDATE ON app.configuration
  FOR EACH ROW EXECUTE FUNCTION app.refuse_update();

CREATE OR REPLACE TRIGGER target_pressure_written_once BEFORE UPDATE ON app.target_pressure
  FOR EACH ROW EXECUTE FUNCTION app.refuse_update();

CREATE OR REPLACE TRIGGER tenant_consent_written_once BEFORE UPDATE ON app.tenant_consent
  FOR EACH ROW EXECUTE FUNCTION app.refuse_update();

CREATE OR REPLACE TRIGGER photo_written_once BEFORE UPDATE ON app.photo
  FOR EACH ROW EXECUTE FUNCTION app.refuse_update();

DROP FUNCTION app.threshold_policy_is_written_once();
DROP FUNCTION app.configuration_is_written_once();
DROP FUNCTION app.target_pressure_is_written_once();
DROP FUNCTION app.tenant_consent_is_written_once();
DROP FUNCTION app.photo_is_written_once();

COMMENT ON COLUMN app.tyre.last_tread_mm IS
  'The casing''s tread as a dated measurement (FR-TYR-016 errata E1): set at onboarding where a tread is known, and maintained thereafter by app.fit_tyre, app.remove_tyre, app.rotate_tyres and an accepted retread return, each writing the event''s own instant to last_tread_at. Ranked below reading: the register (app.tyre_valuation_asof) reads this column only where no reading exists as at the date, whatever the two dates are. The as-at register reads it only from the UTC day last_tread_at falls in onward (FR-VAL-020, TYRE-123 on the one-day over-reach a backdated event east of UTC still costs); the live register (app.v_tyre_valuation) reads it as current tread.';

COMMENT ON COLUMN app.tyre.last_tread_at IS
  'The instant last_tread_mm was measured, stamped by the same writers and monotonic: a backdated event leaves a newer measurement in place. Drives the AUDIT tread_source label and staleness display (FR-TYR-017), and gates the as-at register''s fallback to the UTC day it falls in and later (FR-VAL-020, TYRE-123). Never a substitute for reading.submitted_at. A reading outranks this pair wherever one exists.';

COMMENT ON COLUMN app.exception_rule.threshold IS
  'Unused, kept NULL: every threshold lives in app.threshold_policy, app.target_pressure or app.configuration, resolved through app.threshold_policy_for, app.target_pressure_for and app.config_for. A number here would be a second source for the same rule. severity and enabled are what this table decides (FR-EXC-004).';

COMMENT ON COLUMN app.exception.subject_type IS
  'TYRE (subject_id is the tyre observed at the position), POSITION_PAIR (the outer tyre of a dual end) or VEHICLE (the unit an inspection-level rule names). The vocabulary app.v_exception emits, so rows raised from it carry the same tags; AXLE is reserved for FR-EXC-037 when Appendix H.2 stops deferring it.';

COMMENT ON TABLE app.tyre_difference_dismissal IS
  'A controller''s dismissal, with a reason, of one FR-INS-027 report that the tyre at a position is not the one on record (E-59, TYRE-448). One row per dismissed report; append-only.';
