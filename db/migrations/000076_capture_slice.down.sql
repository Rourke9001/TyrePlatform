-- 000076 down. Restores the state the up migration found (docs/lessons.md,
-- 2026-09-15). Only the -infinity rows that still hold the default are
-- removed: a tenant that held the key before 000076 kept its own row, and
-- the backfill wrote only the default.

DELETE FROM app.configuration
 WHERE key = 'damage_types'
   AND effective_from = '-infinity'
   AND value = '["Cut", "Bulge", "Puncture", "Uneven wear", "Other"]'::jsonb;
