CREATE OR REPLACE FUNCTION app.inspection_task_closes_once()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  unit text;
BEGIN
  IF NEW.state = 'COMPLETED' AND (TG_OP = 'INSERT' OR OLD.state = 'OPEN') THEN
    SELECT v.fleet_number INTO unit FROM app.vehicle v
     WHERE v.tenant_id = NEW.tenant_id AND v.id = NEW.vehicle_id;
    IF NOT FOUND AND NEW.vehicle_id IS NOT NULL AND NEW.tenant_id = app.current_tenant_id() THEN
      RAISE EXCEPTION USING ERRCODE = 'foreign_key_violation',
        CONSTRAINT = 'inspection_task_tenant_id_vehicle_id_fkey',
        MESSAGE = 'an inspection task names a unit this statement cannot see';
    END IF;
    IF FOUND AND NEW.completed_inspection_id IS NOT NULL THEN
      PERFORM 1 FROM app.inspection i
       WHERE i.tenant_id = NEW.tenant_id AND i.id = NEW.completed_inspection_id;
      IF NOT FOUND AND NEW.tenant_id = app.current_tenant_id() THEN
        RAISE EXCEPTION USING ERRCODE = 'foreign_key_violation',
          CONSTRAINT = 'inspection_task_tenant_id_completed_inspection_id_fkey',
          MESSAGE = 'an inspection task cites an inspection this statement cannot see';
      END IF;
      IF FOUND AND NOT app.inspection_read_unit(NEW.tenant_id, NEW.completed_inspection_id, NEW.vehicle_id) THEN
        RAISE EXCEPTION USING ERRCODE = 'TY018',
          MESSAGE = format('this inspection task is on %s; an inspection that never read that unit cannot complete it', unit);
      END IF;
    END IF;
  END IF;
  IF NEW.state <> 'COMPLETED' AND NEW.completed_inspection_id IS NOT NULL
     AND (TG_OP = 'INSERT'
          OR (OLD.state = 'OPEN'
              AND (NEW.state IS DISTINCT FROM OLD.state
                   OR NEW.completed_inspection_id IS DISTINCT FROM OLD.completed_inspection_id))) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY018',
      MESSAGE = format('this inspection task is %s; only a completed task cites a completing inspection', lower(NEW.state::text));
  END IF;
  IF NEW.state <> 'CANCELLED' AND NEW.cancelled_reason IS NOT NULL
     AND (TG_OP = 'INSERT'
          OR (OLD.state = 'OPEN' AND NEW.cancelled_reason IS DISTINCT FROM OLD.cancelled_reason)) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY018',
      MESSAGE = format('this inspection task is %s; only a cancelled task carries a cancellation reason', lower(NEW.state::text));
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.state IN ('COMPLETED', 'CANCELLED')
     AND NEW.state IS DISTINCT FROM OLD.state THEN
    RAISE EXCEPTION USING ERRCODE = 'TY018',
      MESSAGE = format('this inspection task is %s; a closed task never changes state', lower(OLD.state::text));
  END IF;
  -- The columns are named, because schedule_id's ON DELETE SET NULL still reaches a
  -- closed task.
  IF TG_OP = 'UPDATE' AND OLD.state IN ('COMPLETED', 'CANCELLED')
     AND (NEW.completed_inspection_id IS DISTINCT FROM OLD.completed_inspection_id
          OR NEW.cancelled_reason IS DISTINCT FROM OLD.cancelled_reason) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY018',
      MESSAGE = format('this inspection task is %s; a closed task keeps its completing inspection and its reason', lower(OLD.state::text));
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.closed_at := CASE WHEN NEW.state = 'OPEN' THEN NULL ELSE COALESCE(NEW.closed_at, now()) END;
    IF NEW.closed_at > now() THEN
      RAISE EXCEPTION USING ERRCODE = 'TY018',
        MESSAGE = 'an inspection task is closed now or earlier, never in the future';
    END IF;
  ELSE
    NEW.closed_at := CASE WHEN NEW.state = 'OPEN' THEN NULL
                          WHEN OLD.state = 'OPEN' THEN now()
                          ELSE OLD.closed_at END;
  END IF;
  RETURN NEW;
END $function$;
