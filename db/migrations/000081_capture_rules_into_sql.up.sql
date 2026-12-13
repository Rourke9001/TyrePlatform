-- ============================================================================
--  Capture's odometer bounds and FR-INS-035's cohort move into SQL (TYRE-509)
--  Implements: FR-INS-020, FR-INS-032, FR-INS-033, FR-INS-035, BR-INS-002,
--  DR-020, FR-CFG-051; U310, U311 (TYRE-509), TYRE-244 c14138 to c14151.
--  Design: docs/superpowers/specs/2026-12-12-capture-rules-into-sql-design.md
-- ============================================================================
-- Every routine here is written as db/CLAUDE.md, Adding a function, says.
-- Suite sections 96a to 96z and privileged cases P50 to P54 pin it.

-- Each tenant that holds configuration gets a first odometer_rate_window_days
-- row at -infinity, the window seed_policy.py ships (FR-INS-020, rule 5). A
-- tenant that holds the key is skipped, since 000069 admits a -infinity row
-- only as a key's first.
INSERT INTO app.configuration (tenant_id, key, value, effective_from)
SELECT t.tenant_id, 'odometer_rate_window_days', '90'::jsonb, '-infinity'::timestamptz
  FROM (SELECT DISTINCT c.tenant_id FROM app.configuration c) t
 WHERE NOT EXISTS (SELECT 1 FROM app.configuration h
                    WHERE h.tenant_id = t.tenant_id AND h.key = 'odometer_rate_window_days');
