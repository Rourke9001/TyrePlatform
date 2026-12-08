-- 000072 down. Restores the state the up migration found (docs/lessons.md,
-- 2026-09-15). The column comes back as 000011 declared it, last in the
-- table.

DROP VIEW app.v_unit_tyres_fitted;
DROP FUNCTION app.pct_fitted(bigint, bigint);
ALTER TABLE app.inspection ADD COLUMN tyres_created int NOT NULL DEFAULT 0
  CHECK (tyres_created >= 0);
