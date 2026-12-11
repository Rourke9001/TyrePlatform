-- 000079 down. Restores the state the up migration found (docs/lessons.md,
-- 2026-10-01).

DROP FUNCTION app.import_sheet_rows(text, text[]);
DROP FUNCTION app.import_csv_records(text);
DROP FUNCTION app.unit_has_odometer(app.unit_kind);
