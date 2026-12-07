-- 000070 down. Restores the state the up migration found (docs/lessons.md,
-- 2026-09-15). Only the -infinity rows that still hold the default are
-- removed, 000067's down shape: a tenant that held a key before 000070 kept
-- its own row, and the backfill wrote only defaults.
DELETE FROM app.configuration
 WHERE effective_from = '-infinity'
   AND ((key = 'photo_requirement' AND value = '"optional"')
     OR (key = 'photo_max_per_position' AND value = '2')
     OR (key = 'photo_max_dimension_px' AND value = '1600')
     OR (key = 'photo_jpeg_quality_pct' AND value = '70'));

DROP FUNCTION app.photo_settings(uuid, timestamptz);
