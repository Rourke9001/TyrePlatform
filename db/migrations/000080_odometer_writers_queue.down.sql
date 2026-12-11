-- 000080 down. Restores the state the up migration found (docs/lessons.md,
-- 2026-10-01).

DROP TRIGGER odometer_history_queued ON app.vehicle_odometer_reading;
DROP FUNCTION app.queue_odometer_writers();
