-- ============================================================================
--  Writes to one unit's odometer history run one at a time (TYRE-322 R1,
--  TYRE-505)
--  Implements: BR-INS-002, DR-018, DR-020; U295 (TYRE-322 c14615), which
--  amends the spec's Non-goal "No change to app.check_odometer_plausible"
--  for this purpose only
-- ============================================================================
-- odometer_plausibility (000021) reads only committed rows, so two writers
-- on one unit at once could each pass it and leave a decreasing history the
-- app role can never correct. The rule moves into the table as
-- docs/lessons.md, 2026-11-25 says: every insert or update of a reading first
-- writes its unit's app.vehicle row, so a second writer waits until the first
-- commits, and the order check after it reads the first one's reading. A
-- trigger binds every writer and every role: submit, manual entry, the
-- import and a raw insert. Postgres fires a table's BEFORE triggers in name
-- order, and odometer_history_queued sorts before odometer_plausibility;
-- suite 95a pins the order.
--
-- What it changes:
--   - The unit's updated_at and updated_by advance to each reading's writer
--     (app.stamp_updated, 000017). No audit entry is filed, since nothing
--     else on the row changes (app.audit_row_change, 000056).
--   - A submit that carries an odometer may wait for another write to the
--     same unit to commit. Its result does not: a refused odometer is still a
--     DR-020 warning and never blocks the inspection (FR-INS-020 E2).
--   - That submit takes its unit row after its readings have locked their
--     tyres, so a rotation or fitment holding the unit that then locks one
--     of those tyres meets it as 40P01. One is rolled back whole and
--     answers 503, which the outbox retries (the rig lock order, units.go).
--   - The import holds each unit it loads until the whole file commits.
-- The trigger function is written as db/CLAUDE.md, Adding a function, says.

-- The write is the queue: current_odometer is set to itself, a column the
-- app role may already update, and its value does not change.
CREATE FUNCTION app.queue_odometer_writers()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = app, pg_temp AS $$
BEGIN
  UPDATE app.vehicle v SET current_odometer = v.current_odometer WHERE v.id = NEW.vehicle_id;
  RETURN NEW;
END $$;

CREATE TRIGGER odometer_history_queued
  BEFORE INSERT OR UPDATE ON app.vehicle_odometer_reading
  FOR EACH ROW EXECUTE FUNCTION app.queue_odometer_writers();
