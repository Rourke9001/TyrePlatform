-- 000079 down. Restores the state the up migration found (docs/lessons.md,
-- 2026-10-01).

DROP FUNCTION app.record_odometer_reading(uuid, date, bigint);
DROP FUNCTION app.check_odometer_reading(uuid, date, bigint);
DROP TRIGGER history_horizon_locked ON app.tenant;
DROP FUNCTION app.history_horizon_is_locked();
DROP FUNCTION app.odometer_import_commit(text);
DROP FUNCTION app.odometer_import_preview(text);
DROP FUNCTION app.odometer_import_problems(text);
DROP FUNCTION app.odometer_import_rows(text);
DROP FUNCTION app.odometer_fit(uuid, uuid, date, bigint, jsonb);
DROP FUNCTION app.odometer_reading_words(bigint, date, text, int);
DROP FUNCTION app.import_sheet_rows(text, text[]);
DROP FUNCTION app.import_csv_records(text);
DROP FUNCTION app.unit_has_odometer(app.unit_kind);
