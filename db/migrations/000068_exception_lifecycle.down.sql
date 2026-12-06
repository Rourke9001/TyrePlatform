-- Reverses 000068 (TYRE-243).

DROP VIEW app.v_exception_timeline;
DROP VIEW app.v_exception_record;
DROP FUNCTION app.evaluate_exceptions();
DROP FUNCTION app.assign_exception(uuid, uuid);
DROP FUNCTION app.close_exception(uuid, text);
DROP FUNCTION app.mark_exception_actioned(uuid, text);
DROP FUNCTION app.acknowledge_exception(uuid);
DROP TRIGGER exception_audited ON app.exception;
DROP TRIGGER exception_moves_once ON app.exception;
DROP FUNCTION app.exception_moves_once();
DROP FUNCTION app.exception_assignees(uuid);
DROP FUNCTION app.inspection_clears_exception(app.exception, uuid);
DROP FUNCTION app.exception_may_move_to(app.exception, uuid);
DROP FUNCTION app.inspection_follows(uuid, uuid, uuid);
DROP FUNCTION app.tyre_departures(uuid, uuid, uuid, text);
DROP FUNCTION app.tyre_holds_position(uuid, uuid, uuid, text);
DROP FUNCTION app.exception_move_allowed(app.exception_state, app.exception_state);

-- While the columns still exist: a table-level REVOKE also revokes each
-- column's grant (PostgreSQL 16, REVOKE), and a column dropped with its
-- grant in place would leave the ACL to the drop (red team I3).
REVOKE UPDATE ON app.exception FROM app_rw;
GRANT UPDATE ON app.exception TO app_rw;

-- 000067's schema never held a row, and a record closed CLEARED carries
-- neither a note nor an event, so it would fail closure_is_explained.
DO $$
BEGIN
  PERFORM set_config('row_security', 'off', true);
  DELETE FROM app.exception;
END $$;

ALTER TABLE app.exception
  DROP CONSTRAINT exception_close_is_explained,
  DROP CONSTRAINT exception_closed_by_fkey,
  DROP CONSTRAINT exception_resolving_inspection_id_fkey,
  DROP CONSTRAINT exception_inspection_id_fkey,
  DROP CONSTRAINT exception_raised_inspection_id_fkey,
  DROP CONSTRAINT exception_tyre_id_fkey,
  DROP CONSTRAINT exception_vehicle_id_fkey,
  DROP COLUMN resolving_inspection_id,
  DROP COLUMN closed_because,
  DROP COLUMN closed_by,
  DROP COLUMN action_note,
  DROP COLUMN actioned_at,
  DROP COLUMN threshold_pct,
  DROP COLUMN threshold_mm,
  DROP COLUMN measure_pct,
  DROP COLUMN measure_mm,
  DROP COLUMN observed_at,
  DROP COLUMN inspection_id,
  DROP COLUMN raised_inspection_id,
  DROP COLUMN tyre_id,
  DROP COLUMN axle_class,
  DROP COLUMN is_spare,
  DROP COLUMN position_code_2,
  DROP COLUMN position_code,
  DROP COLUMN vehicle_id,
  ADD CONSTRAINT closure_is_explained CHECK (
    state <> 'CLOSED' OR resolution_note IS NOT NULL OR resolving_event_id IS NOT NULL);

ALTER TABLE app.exception_rule DROP COLUMN cleared_by;
DROP TYPE app.exception_closure;
DROP TYPE app.exception_clearance;
