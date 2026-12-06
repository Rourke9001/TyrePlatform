-- ============================================================================
--  The exception lifecycle, slice 1 (TYRE-243)
--  Implements: FR-EXC-001, 002, 006 to 011, 015, FR-CFG-051, FR-AUD-001,
--  U264. Design: docs/superpowers/specs/2026-12-06-exception-lifecycle-design.md,
--  ADR-0027.
-- ============================================================================
-- Each exception app.v_exception raises becomes a stored record with an
-- owner and an end, worked through acknowledge, assign, mark actioned and
-- close. One pass reconciles the records with the view; the API runs it
-- after each submit, void, removal and rotation, and the daily job runs it
-- too. A raw app.submit_inspection call outside the API raises nothing
-- until the next pass, by design (spec D3).
--
-- New SQLSTATEs: TY030, a move refused; TY031, an assignee who cannot take
-- the record. Functions are written as db/CLAUDE.md, Adding a function,
-- says.

-- ---------------------------------------------------------------------------
-- A. What clears a rule's records, and why a record closed (spec D1)
-- ---------------------------------------------------------------------------
CREATE TYPE app.exception_clearance AS ENUM ('TREAD_READING', 'PRESSURE_READING', 'ANY_INSPECTION', 'NEVER');
CREATE TYPE app.exception_closure AS ENUM ('BY_HAND', 'TYRE_LEFT', 'CLEARED', 'RULE_DISABLED', 'INSPECTION_VOIDED');

ALTER TABLE app.exception_rule ADD COLUMN cleared_by app.exception_clearance;

-- Nothing has ever written app.exception, so the new NOT NULL columns need
-- no default; a row found here is one this migration did not expect, and it
-- fails rather than guess at one (spec, The design). Row security is off so
-- a migrating role it binds fails loudly instead of counting nothing, and
-- the UPDATE reaches every tenant's rules.
DO $$
DECLARE
  stray text;
BEGIN
  PERFORM set_config('row_security', 'off', true);
  IF EXISTS (SELECT 1 FROM app.exception) THEN
    RAISE EXCEPTION 'app.exception holds rows; 000068 expects none and will not guess at their columns';
  END IF;
  SELECT string_agg(DISTINCT er.code, ', ') INTO stray FROM app.exception_rule er
   WHERE er.code NOT IN ('FR-EXC-020', 'FR-EXC-021', 'FR-EXC-022', 'FR-EXC-023', 'FR-EXC-028',
                         'FR-EXC-035', 'FR-EXC-036', 'FR-EXC-038', 'FR-EXC-039');
  IF stray IS NOT NULL THEN
    RAISE EXCEPTION 'app.exception_rule holds codes 000068 does not know what clears: %', stray;
  END IF;
  -- U264 item 3: a damage report clears only when the tyre leaves.
  UPDATE app.exception_rule er
     SET cleared_by = CASE
           WHEN er.code IN ('FR-EXC-022', 'FR-EXC-023') THEN 'PRESSURE_READING'
           WHEN er.code = 'FR-EXC-028' THEN 'NEVER'
           WHEN er.code = 'FR-EXC-039' THEN 'ANY_INSPECTION'
           ELSE 'TREAD_READING' END::app.exception_clearance;
END $$;

ALTER TABLE app.exception_rule ALTER COLUMN cleared_by SET NOT NULL;

-- Where the subject was when the record was raised, fixed for its life;
-- what the last inspection that showed the condition showed, refreshed
-- while it persists (FR-EXC-006, 015); and the close (spec D1).
ALTER TABLE app.exception
  ADD COLUMN vehicle_id uuid NOT NULL,
  ADD COLUMN position_code text,
  ADD COLUMN position_code_2 text,
  ADD COLUMN is_spare boolean NOT NULL,
  ADD COLUMN axle_class app.axle_class,
  ADD COLUMN tyre_id uuid,
  ADD COLUMN raised_inspection_id uuid NOT NULL,
  ADD COLUMN inspection_id uuid NOT NULL,
  ADD COLUMN observed_at timestamptz NOT NULL,
  ADD COLUMN measure_mm numeric,
  ADD COLUMN measure_pct numeric,
  ADD COLUMN threshold_mm numeric,
  ADD COLUMN threshold_pct numeric,
  ADD COLUMN actioned_at timestamptz,
  ADD COLUMN action_note text,
  ADD COLUMN closed_by uuid,
  ADD COLUMN closed_because app.exception_closure,
  ADD COLUMN resolving_inspection_id uuid,
  ADD CONSTRAINT exception_vehicle_id_fkey FOREIGN KEY (tenant_id, vehicle_id) REFERENCES app.vehicle (tenant_id, id),
  ADD CONSTRAINT exception_tyre_id_fkey FOREIGN KEY (tenant_id, tyre_id) REFERENCES app.tyre (tenant_id, id),
  ADD CONSTRAINT exception_raised_inspection_id_fkey
      FOREIGN KEY (tenant_id, raised_inspection_id) REFERENCES app.inspection (tenant_id, id),
  ADD CONSTRAINT exception_inspection_id_fkey
      FOREIGN KEY (tenant_id, inspection_id) REFERENCES app.inspection (tenant_id, id),
  ADD CONSTRAINT exception_resolving_inspection_id_fkey
      FOREIGN KEY (tenant_id, resolving_inspection_id) REFERENCES app.inspection (tenant_id, id),
  ADD CONSTRAINT exception_closed_by_fkey FOREIGN KEY (tenant_id, closed_by) REFERENCES app.app_user (tenant_id, id),
  DROP CONSTRAINT closure_is_explained,
  -- FR-EXC-009, 010: a closed record says why, a close by hand carries a
  -- note, and a clearing close cites its inspection. A CHECK passes on
  -- NULL, and btrim strips spaces only, so the note is tested for a
  -- character that is not white space.
  ADD CONSTRAINT exception_close_is_explained CHECK (
    (state = 'CLOSED') = (closed_because IS NOT NULL)
    AND (closed_because IS DISTINCT FROM 'BY_HAND' OR COALESCE(resolution_note, '') ~ '\S')
    AND (closed_because IS DISTINCT FROM 'CLEARED' OR resolving_inspection_id IS NOT NULL));

-- ---------------------------------------------------------------------------
-- B. The moves (spec D4) and who a record goes to (D5)
-- ---------------------------------------------------------------------------
-- The one table of moves: the guard, each move function and the record
-- read's list of moves all ask it. Nothing reaches SUPPRESSED until
-- FR-EXC-013 is built, and CLOSED is final.
CREATE FUNCTION app.exception_move_allowed(p_from app.exception_state, p_to app.exception_state)
RETURNS boolean
LANGUAGE sql IMMUTABLE
SET search_path = app, pg_temp AS $$
  SELECT COALESCE(CASE p_to
           WHEN 'ACKNOWLEDGED' THEN p_from = 'RAISED'
           WHEN 'ACTIONED' THEN p_from IN ('RAISED', 'ACKNOWLEDGED')
           WHEN 'CLOSED' THEN p_from IN ('RAISED', 'ACKNOWLEDGED', 'ACTIONED')
           ELSE false END, false)
$$;

-- Whether the tyre still holds an open fitment at the unit and position
-- code. It is v_exception.resolved_by_fitment's test (000045:394-398),
-- which stays inline in the applied view; section 84o pins the two
-- together.
CREATE FUNCTION app.tyre_holds_position(p_tenant uuid, p_tyre uuid, p_vehicle uuid, p_position_code text)
RETURNS boolean
LANGUAGE sql STABLE
SET search_path = app, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM app.fitment ft
                   JOIN app.position p ON p.tenant_id = p_tenant AND p.id = ft.position_id
                  WHERE ft.tenant_id = p_tenant AND ft.tyre_id = p_tyre AND ft.vehicle_id = p_vehicle
                    AND ft.removed_at IS NULL AND p.code = p_position_code)
$$;

-- The removals and rotations that took the tyre off the unit at the
-- position code. Bounded by the position the tyre left, not by when a
-- record was raised, so a removal whose transaction began before a
-- concurrent raise and committed after it is still found, and a later
-- removal from another unit never is (red team round 2 M8). A ROTATED event
-- written before 000039 carries no from_vehicle_id, and that rotation never
-- left its unit (000033:584-586), so its new fitment's unit stands in.
CREATE FUNCTION app.tyre_departures(p_tenant uuid, p_tyre uuid, p_vehicle uuid, p_position_code text)
RETURNS TABLE (event_id uuid, recorded_at timestamptz, occurred_at timestamptz)
LANGUAGE sql STABLE
SET search_path = app, pg_temp AS $$
  SELECT e.id, e.recorded_at, e.occurred_at
    FROM app.tyre_event e
    JOIN app.fitment f ON f.tenant_id = p_tenant AND f.id = (e.payload->>'fitment_id')::uuid
    JOIN app.position p ON p.tenant_id = p_tenant AND p.id = f.position_id
   WHERE e.tenant_id = p_tenant AND e.tyre_id = p_tyre AND e.type = 'REMOVED'
     AND f.tyre_id = p_tyre AND f.vehicle_id = p_vehicle AND p.code = p_position_code
  UNION ALL
  SELECT e.id, e.recorded_at, e.occurred_at
    FROM app.tyre_event e
    LEFT JOIN app.fitment f ON f.tenant_id = p_tenant AND f.id = (e.payload->>'fitment_id')::uuid
   WHERE e.tenant_id = p_tenant AND e.tyre_id = p_tyre AND e.type = 'ROTATED'
     AND e.payload->>'from_position_code' = p_position_code
     AND COALESCE((e.payload->>'from_vehicle_id')::uuid, f.vehicle_id) = p_vehicle
$$;

-- U264 item 1: controllers, org admins, and depot managers of the unit's
-- home depot, active, of the record's fleet. The picker and the guard both
-- read it, so they cannot disagree.
CREATE FUNCTION app.exception_assignees(p_exception uuid)
RETURNS TABLE (user_id uuid, display_name text, role app.user_role)
LANGUAGE sql STABLE
SET search_path = app, pg_temp AS $$
  SELECT u.id, u.display_name, u.role
    FROM app.exception e
    JOIN app.app_user u ON u.tenant_id = e.tenant_id AND u.active
   WHERE e.id = p_exception
     AND (u.role IN ('CONTROLLER', 'ORG_ADMIN')
          OR (u.role = 'DEPOT_MANAGER'
              AND EXISTS (SELECT 1 FROM app.vehicle v
                            JOIN app.user_depot ud ON ud.tenant_id = e.tenant_id AND ud.depot_id = v.home_depot_id
                           WHERE v.tenant_id = e.tenant_id AND v.id = e.vehicle_id AND ud.user_id = u.id)))
$$;

-- The guard holds the moves for every role, as inspection_task_closes_once
-- holds a task's close (000060:297-380). A column grant checks only the SET
-- list, so the guard writes the stamps and whatever a caller names for them
-- is overwritten (000060:388-392; spec D4).
CREATE FUNCTION app.exception_moves_once() RETURNS trigger
LANGUAGE plpgsql
SET search_path = app, pg_temp AS $$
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

  -- A recurrence is a new record, so a closed one is final (D4).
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
  -- OLD is open here, so a NEW state of CLOSED is the move into it.
  IF NEW.state IS DISTINCT FROM 'CLOSED'
     AND (NEW.closed_because IS DISTINCT FROM OLD.closed_because
          OR NEW.resolution_note IS DISTINCT FROM OLD.resolution_note
          OR NEW.resolving_event_id IS DISTINCT FROM OLD.resolving_event_id
          OR NEW.resolving_inspection_id IS DISTINCT FROM OLD.resolving_inspection_id) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY030',
      MESSAGE = 'a close''s reason, note and resolution are written with the close';
  END IF;

  IF NEW.state = 'CLOSED' THEN
    IF NEW.closed_because = 'BY_HAND' THEN
      -- FR-EXC-009; the same test as exception_close_is_explained's.
      IF NOT COALESCE(NEW.resolution_note, '') ~ '\S' THEN
        RAISE EXCEPTION USING ERRCODE = 'TY030',
          MESSAGE = 'a close by hand needs a note saying what was done';
      END IF;
      -- The record page words the close with the closer's name.
      IF app.current_actor_id() IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = 'TY030',
          MESSAGE = 'a close by hand names who closed it, and no one is bound to this request';
      END IF;
    -- A system close's reason must be true, so a raw statement cannot close
    -- a record for a reason that does not hold (red team I2; spec D2).
    ELSIF NEW.closed_because = 'RULE_DISABLED' THEN
      IF NOT EXISTS (SELECT 1 FROM app.exception_rule er
                      WHERE er.tenant_id = OLD.tenant_id AND er.id = NEW.rule_id AND NOT er.enabled) THEN
        RAISE EXCEPTION USING ERRCODE = 'TY030',
          MESSAGE = 'this exception cannot close because its rule was turned off: the rule is still turned on';
      END IF;
    ELSIF NEW.closed_because = 'INSPECTION_VOIDED' THEN
      IF NOT EXISTS (SELECT 1 FROM app.inspection i
                      WHERE i.tenant_id = OLD.tenant_id AND i.id = OLD.inspection_id AND i.state = 'VOIDED') THEN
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
    -- A NULL citation is exception_close_is_explained's to refuse, as
    -- inspection_task_closes_once leaves one to its CHECK (000060:316).
    ELSIF NEW.closed_because = 'CLEARED' AND NEW.resolving_inspection_id IS NOT NULL THEN
      IF NEW.resolving_inspection_id = OLD.inspection_id
         OR NOT EXISTS (SELECT 1 FROM app.inspection i
                         WHERE i.tenant_id = OLD.tenant_id AND i.id = NEW.resolving_inspection_id
                           AND i.state <> 'VOIDED')
         OR NOT app.inspection_read_unit(OLD.tenant_id, NEW.resolving_inspection_id, OLD.vehicle_id) THEN
        RAISE EXCEPTION USING ERRCODE = 'TY030',
          MESSAGE = 'that inspection cannot clear this exception: it is voided, it is the one the exception was last seen on, or it did not read this unit';
      END IF;
    END IF;
    IF (NEW.resolving_event_id IS NOT NULL AND NEW.closed_because IS DISTINCT FROM 'TYRE_LEFT')
       OR (NEW.resolving_inspection_id IS NOT NULL AND NEW.closed_because IS DISTINCT FROM 'CLEARED') THEN
      RAISE EXCEPTION USING ERRCODE = 'TY030',
        MESSAGE = 'a close cites a removal or rotation only when the tyre left, and an inspection only when one cleared it';
    END IF;
  END IF;

  -- D5: eligibility is judged when the assignment is made, so a later
  -- change of role or depot leaves it standing.
  IF NEW.assignee_id IS DISTINCT FROM OLD.assignee_id AND NEW.assignee_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM app.exception_assignees(NEW.id) a WHERE a.user_id = NEW.assignee_id) THEN
    -- Another fleet's user is hidden by row security, so the refusal never
    -- names one.
    SELECT u.display_name INTO who FROM app.app_user u
     WHERE u.tenant_id = OLD.tenant_id AND u.id = NEW.assignee_id;
    RAISE EXCEPTION USING ERRCODE = 'TY031',
      MESSAGE = format('%s cannot be given this exception; it goes to a controller, an org admin or a depot manager of the unit''s depot',
                       COALESCE(who, 'that user'));
  END IF;

  -- Acting on a record never acknowledged stamps acknowledged_at too, so a
  -- time-to-acknowledge report has no holes (spec, Lead's call 11; U264
  -- item 8). A close by the system acknowledges nothing.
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
END $$;

CREATE TRIGGER exception_moves_once BEFORE INSERT OR UPDATE ON app.exception
FOR EACH ROW EXECUTE FUNCTION app.exception_moves_once();

-- FR-AUD-001, ADR-0014: the record's timeline is its audit log (spec D6).
CREATE TRIGGER exception_audited AFTER INSERT OR UPDATE ON app.exception
FOR EACH ROW EXECUTE FUNCTION app.audit_row_change();

-- A move writes state, the assignee and the notes; the pass writes the close
-- and the last-seen columns. Where and from what the record was raised are
-- outside the grant (check 4, section 84q).
REVOKE UPDATE ON app.exception FROM app_rw;
GRANT UPDATE (state, assignee_id, action_note, resolution_note, closed_because, resolving_event_id,
              resolving_inspection_id, inspection_id, observed_at, measure_mm, measure_pct, threshold_mm,
              threshold_pct, detail) ON app.exception TO app_rw;

CREATE FUNCTION app.acknowledge_exception(p_exception uuid) RETURNS void
LANGUAGE plpgsql
SET search_path = app, pg_temp AS $$
DECLARE
  v_tenant uuid := app.current_tenant_id();
  v_state  app.exception_state;
BEGIN
  SELECT e.state INTO v_state FROM app.exception e
   WHERE e.tenant_id = v_tenant AND e.id = p_exception FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such exception in this fleet';
  END IF;
  -- Asked before the UPDATE, so a second acknowledge is refused in words
  -- rather than passing as a no-op.
  IF NOT app.exception_move_allowed(v_state, 'ACKNOWLEDGED') THEN
    RAISE EXCEPTION USING ERRCODE = 'TY030',
      MESSAGE = format('this exception is %s; only a raised exception is acknowledged', lower(v_state::text));
  END IF;
  UPDATE app.exception SET state = 'ACKNOWLEDGED' WHERE tenant_id = v_tenant AND id = p_exception;
END $$;

-- U264 item 2: the note is optional, and a note of white space is none.
CREATE FUNCTION app.mark_exception_actioned(p_exception uuid, p_note text) RETURNS void
LANGUAGE plpgsql
SET search_path = app, pg_temp AS $$
DECLARE
  v_tenant uuid := app.current_tenant_id();
  v_state  app.exception_state;
BEGIN
  SELECT e.state INTO v_state FROM app.exception e
   WHERE e.tenant_id = v_tenant AND e.id = p_exception FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such exception in this fleet';
  END IF;
  IF NOT app.exception_move_allowed(v_state, 'ACTIONED') THEN
    RAISE EXCEPTION USING ERRCODE = 'TY030',
      MESSAGE = format('this exception is %s; only a raised or acknowledged exception is marked actioned',
                       lower(v_state::text));
  END IF;
  UPDATE app.exception
     SET state = 'ACTIONED',
         action_note = CASE WHEN p_note ~ '\S' THEN btrim(p_note, E' \t\r\n') END
   WHERE tenant_id = v_tenant AND id = p_exception;
END $$;

-- FR-EXC-009: the guard refuses a note with no character that is not white
-- space, and a close with no one bound.
CREATE FUNCTION app.close_exception(p_exception uuid, p_note text) RETURNS void
LANGUAGE plpgsql
SET search_path = app, pg_temp AS $$
DECLARE
  v_tenant uuid := app.current_tenant_id();
  v_state  app.exception_state;
BEGIN
  SELECT e.state INTO v_state FROM app.exception e
   WHERE e.tenant_id = v_tenant AND e.id = p_exception FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such exception in this fleet';
  END IF;
  IF NOT app.exception_move_allowed(v_state, 'CLOSED') THEN
    RAISE EXCEPTION USING ERRCODE = 'TY030', MESSAGE = 'this exception is closed already';
  END IF;
  UPDATE app.exception
     SET state = 'CLOSED', closed_because = 'BY_HAND', resolution_note = btrim(p_note, E' \t\r\n')
   WHERE tenant_id = v_tenant AND id = p_exception;
END $$;

-- D5: the guard judges the user, so a raw UPDATE meets the same test.
CREATE FUNCTION app.assign_exception(p_exception uuid, p_user uuid) RETURNS void
LANGUAGE plpgsql
SET search_path = app, pg_temp AS $$
DECLARE
  v_tenant uuid := app.current_tenant_id();
  v_state  app.exception_state;
BEGIN
  SELECT e.state INTO v_state FROM app.exception e
   WHERE e.tenant_id = v_tenant AND e.id = p_exception FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such exception in this fleet';
  END IF;
  IF v_state IN ('CLOSED', 'SUPPRESSED') THEN
    RAISE EXCEPTION USING ERRCODE = 'TY030',
      MESSAGE = 'this exception is closed; a closed exception is not assigned';
  END IF;
  UPDATE app.exception SET assignee_id = p_user WHERE tenant_id = v_tenant AND id = p_exception;
END $$;

REVOKE ALL ON FUNCTION app.exception_move_allowed(app.exception_state, app.exception_state) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.tyre_holds_position(uuid, uuid, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.tyre_departures(uuid, uuid, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.exception_assignees(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.acknowledge_exception(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.mark_exception_actioned(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.close_exception(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.assign_exception(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.exception_move_allowed(app.exception_state, app.exception_state) TO app_rw;
GRANT EXECUTE ON FUNCTION app.tyre_holds_position(uuid, uuid, uuid, text) TO app_rw;
GRANT EXECUTE ON FUNCTION app.tyre_departures(uuid, uuid, uuid, text) TO app_rw;
GRANT EXECUTE ON FUNCTION app.exception_assignees(uuid) TO app_rw;
GRANT EXECUTE ON FUNCTION app.acknowledge_exception(uuid) TO app_rw;
GRANT EXECUTE ON FUNCTION app.mark_exception_actioned(uuid, text) TO app_rw;
GRANT EXECUTE ON FUNCTION app.close_exception(uuid, text) TO app_rw;
GRANT EXECUTE ON FUNCTION app.assign_exception(uuid, uuid) TO app_rw;
