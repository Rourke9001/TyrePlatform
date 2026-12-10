-- ============================================================================
--  The capture slice: damage types, the driver's tyre report and the
--  FR-EXC-028 detail (TYRE-448)
--  Implements: FR-INS-024, FR-INS-027, FR-EXC-028, FR-EXC-029, E-57, E-59,
--  E-61. Design:
--  docs/superpowers/specs/2026-12-10-capture-slice-damage-tyre-flag-photos-today-design.md
-- ============================================================================
-- Every routine here is written as db/CLAUDE.md, Adding a function, says.
-- Suite section 92 pins it.

-- Each provisioned tenant gets a first damage_types row at -infinity, the
-- list seed_policy.py ships (FR-INS-024 as revised by E-57; U287 item 4(a)).
-- As 000070 writes its keys: the migrating role bypasses row security, and a
-- tenant that holds the key is skipped, since 000069 admits a -infinity row
-- only as a key's first.
INSERT INTO app.configuration (tenant_id, key, value, effective_from)
SELECT t.tenant_id, 'damage_types', '["Cut", "Bulge", "Puncture", "Uneven wear", "Other"]'::jsonb,
       '-infinity'::timestamptz
  FROM (SELECT DISTINCT c.tenant_id FROM app.configuration c) t
 WHERE NOT EXISTS (SELECT 1 FROM app.configuration h
                    WHERE h.tenant_id = t.tenant_id AND h.key = 'damage_types');
