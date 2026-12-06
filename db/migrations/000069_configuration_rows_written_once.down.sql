-- 000069 down. Restores the state the up migration found (docs/lessons.md,
-- 2026-09-15): 000001's and 000012's table-level UPDATE grants to app_rw,
-- and none of the triggers, functions or constraints the up added. Rows
-- dated -infinity stay as they are, which the older schema accepts.
DROP TRIGGER target_pressure_not_backdated ON app.target_pressure;
DROP FUNCTION app.target_pressure_is_not_backdated();
DROP TRIGGER configuration_not_backdated ON app.configuration;
DROP FUNCTION app.configuration_is_not_backdated();
DROP TRIGGER target_pressure_written_once ON app.target_pressure;
DROP FUNCTION app.target_pressure_is_written_once();
DROP TRIGGER configuration_written_once ON app.configuration;
DROP FUNCTION app.configuration_is_written_once();

GRANT UPDATE ON app.configuration, app.target_pressure TO app_rw;

ALTER TABLE app.target_pressure DROP CONSTRAINT target_pressure_one_row_per_instant;
ALTER TABLE app.configuration DROP CONSTRAINT configuration_one_row_per_instant;
