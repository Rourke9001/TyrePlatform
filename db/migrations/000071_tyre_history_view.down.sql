-- 000071 down. Restores the state the up migration found (docs/lessons.md,
-- 2026-09-15).

DROP VIEW app.v_tyre_history;
DROP TRIGGER retread_job_returns_once ON app.retread_job;
DROP FUNCTION app.retread_job_returns_once();
DROP INDEX app.casing_valuation_one_per_job;
