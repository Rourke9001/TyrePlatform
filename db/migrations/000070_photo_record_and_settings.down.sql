-- 000070 down. Restores the state the up migration found (docs/lessons.md,
-- 2026-09-15). Only the -infinity rows that still hold the default are
-- removed, 000067's down shape: a tenant that held a key before 000070 kept
-- its own row, and the backfill wrote only defaults.

DROP VIEW app.v_reading_photo;
DROP FUNCTION app.record_photo(uuid, uuid, uuid, uuid, timestamptz, int);
DROP TRIGGER photo_held_to_its_reading ON app.photo;
DROP FUNCTION app.photo_is_held_to_its_reading();
DROP TRIGGER photo_written_once ON app.photo;
DROP FUNCTION app.photo_is_written_once();

GRANT UPDATE ON app.photo TO app_rw;

ALTER TABLE app.photo
  DROP CONSTRAINT photo_captured_at_is_finite,
  DROP CONSTRAINT photo_stored_is_uploaded,
  DROP CONSTRAINT photo_one_per_slot,
  DROP CONSTRAINT photo_client_uuid_once,
  DROP COLUMN slot,
  DROP COLUMN client_uuid,
  ALTER COLUMN size_bytes DROP NOT NULL,
  ALTER COLUMN upload_state SET DEFAULT 'PENDING',
  ADD CONSTRAINT photo_upload_state_check CHECK (upload_state IN ('PENDING', 'UPLOADED', 'FAILED'));

DELETE FROM app.configuration
 WHERE effective_from = '-infinity'
   AND ((key = 'photo_requirement' AND value = '"optional"')
     OR (key = 'photo_max_per_position' AND value = '2')
     OR (key = 'photo_max_dimension_px' AND value = '1600')
     OR (key = 'photo_jpeg_quality_pct' AND value = '70'));

DROP FUNCTION app.photo_settings(uuid, timestamptz);
