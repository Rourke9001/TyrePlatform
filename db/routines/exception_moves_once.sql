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
