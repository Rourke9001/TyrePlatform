-- ============================================================================
--  Photographs: the record, its writer, its read and the tenant settings
--  (TYRE-152)
--  Implements: FR-CFG-020, NFR-CST-006, FR-OFF-017, DR-011; ADR-0026;
--  U270, U271, U272
-- ============================================================================
-- Every routine here runs with invoker rights (db/CLAUDE.md, "Adding a
-- function"). The design and the owner's rulings:
-- docs/superpowers/specs/2026-12-07-photos-server-queue-office-read-design.md.

-- The one SQL reader of the four photograph keys. A tenant with no row in
-- force reads the defaults seed_policy.py ships, as captureSpares is read
-- (spec D6); suite 86f pins the two together.
CREATE FUNCTION app.photo_settings(p_tenant uuid, p_at timestamptz) RETURNS jsonb
LANGUAGE sql STABLE
SET search_path = app, pg_temp AS $$
  SELECT jsonb_build_object(
    'requirement',    COALESCE(app.config_for(p_tenant, 'photo_requirement', p_at), '"optional"'),
    'maxPerPosition', COALESCE(app.config_for(p_tenant, 'photo_max_per_position', p_at), '2'),
    'maxDimensionPx', COALESCE(app.config_for(p_tenant, 'photo_max_dimension_px', p_at), '1600'),
    'jpegQualityPct', COALESCE(app.config_for(p_tenant, 'photo_jpeg_quality_pct', p_at), '70'))
$$;

-- Each provisioned tenant gets a first row of each key at -infinity, as
-- 000067 gave removal_reason_labels. The migrating role bypasses row
-- security (docs/runbooks/environment-release.md), make db-reset loads
-- seeds after migrations, which carry the keys themselves, and a key the
-- tenant already holds is skipped, since 000069 admits a -infinity row only
-- as a key's first.
INSERT INTO app.configuration (tenant_id, key, value, effective_from)
SELECT t.tenant_id, k.key, app.photo_settings(t.tenant_id, '-infinity') -> k.field, '-infinity'::timestamptz
  FROM (SELECT DISTINCT c.tenant_id FROM app.configuration c) t
 CROSS JOIN (VALUES ('photo_requirement', 'requirement'),
                    ('photo_max_per_position', 'maxPerPosition'),
                    ('photo_max_dimension_px', 'maxDimensionPx'),
                    ('photo_jpeg_quality_pct', 'jpegQualityPct')) k (key, field)
 WHERE NOT EXISTS (SELECT 1 FROM app.configuration h
                    WHERE h.tenant_id = t.tenant_id AND h.key = k.key);

-- ----------------------------------------------------------------------------
-- The record (spec D1). No photograph has ever been written, and the new
-- NOT NULL columns have no honest value for one that had.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.photo) THEN
    RAISE EXCEPTION '000070 expects app.photo to be empty: client_uuid and slot have no honest value for a stored photograph';
  END IF;
END $$;

-- client_uuid is the phone's own id for the photograph and the idempotency
-- key of an upload, as inspection.client_uuid is for a submit (FR-OFF-011).
-- slot numbers a reading's photographs so the UNIQUE below holds the
-- per-position limit at any isolation level (U272, docs/lessons.md
-- 2026-11-25); its index also serves the lookup by reading.
ALTER TABLE app.photo
  ADD COLUMN client_uuid uuid NOT NULL,
  ADD COLUMN slot smallint NOT NULL CHECK (slot >= 1),
  ALTER COLUMN size_bytes SET NOT NULL,
  ALTER COLUMN upload_state SET DEFAULT 'UPLOADED',
  DROP CONSTRAINT photo_upload_state_check,
  ADD CONSTRAINT photo_client_uuid_once UNIQUE (tenant_id, client_uuid),
  ADD CONSTRAINT photo_one_per_slot UNIQUE (tenant_id, reading_id, slot),
  -- A row exists only once its blob does, so the states before that are the
  -- phone's (ADR-0026, Lead's call 5).
  ADD CONSTRAINT photo_stored_is_uploaded CHECK (upload_state = 'UPLOADED'),
  -- The phone's clock, shown as such; never an open end (spec D2).
  ADD CONSTRAINT photo_captured_at_is_finite CHECK (isfinite(captured_at));

-- Evidence is written once (rule 3, DR-011, U271). The grant stops app_rw;
-- the trigger stops the owner and a superuser, which no grant binds. The
-- 000017 stamp trigger stays, unreachable, as on the 000069 tables.
REVOKE UPDATE ON app.photo FROM app_rw;

CREATE FUNCTION app.photo_is_written_once() RETURNS trigger
LANGUAGE plpgsql
SET search_path = app, pg_temp AS $$
BEGIN
  RAISE EXCEPTION USING ERRCODE = 'TY035',
    MESSAGE = 'a photograph''s record is never edited; it is written once (DR-011, U271)';
END $$;

CREATE TRIGGER photo_written_once
BEFORE UPDATE ON app.photo
FOR EACH ROW EXECUTE FUNCTION app.photo_is_written_once();

-- The table holds its own rules, since the app role keeps INSERT and a raw
-- insert is a route (Lead's call 18). A trigger binds every role where a
-- function binds only its callers.
CREATE FUNCTION app.photo_is_held_to_its_reading() RETURNS trigger
LANGUAGE plpgsql
SET search_path = app, pg_temp AS $$
DECLARE
  insp_id uuid;
  capturer uuid;
  lim int;
BEGIN
  SELECT i.id, i.user_id INTO insp_id, capturer
    FROM app.reading r
    JOIN app.inspection i ON i.tenant_id = r.tenant_id AND i.id = r.inspection_id
   WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.reading_id;
  IF NOT FOUND THEN
    -- docs/lessons.md 2026-10-26: refuse an unseen reading of the bound
    -- fleet by the FK's name, and leave another fleet's row to its policy
    -- and a bypassing role's to NOT NULL.
    IF NEW.reading_id IS NOT NULL AND NEW.tenant_id = app.current_tenant_id() THEN
      RAISE EXCEPTION USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'photo_reading_id_fkey',
        MESSAGE = 'a photograph names a reading this fleet does not hold';
    END IF;
    NEW.storage_key := NULL;
    RETURN NEW;
  END IF;

  -- The name is built from ids the database holds, never one the insert
  -- supplied, so a row can never name another fleet's blob (rule 1,
  -- ADR-0026).
  NEW.storage_key := format('%s/%s/%s.jpg', NEW.tenant_id, insp_id, NEW.client_uuid);

  -- Only the user who captured the inspection attaches its photographs; the
  -- driver's scope may have changed since (Lead's call 6).
  IF app.current_actor_id() IS DISTINCT FROM capturer THEN
    RAISE EXCEPTION USING ERRCODE = 'TY032',
      MESSAGE = 'a photograph is attached only by the user who captured its inspection (ADR-0026)';
  END IF;

  -- Two inserts that count alike collide on photo_one_per_slot (U272).
  NEW.slot := (SELECT count(*) FROM app.photo p
                WHERE p.tenant_id = NEW.tenant_id AND p.reading_id = NEW.reading_id) + 1;
  lim := (app.photo_settings(NEW.tenant_id, now()) ->> 'maxPerPosition')::int;
  IF NEW.slot > lim THEN
    RAISE EXCEPTION USING ERRCODE = 'TY034',
      MESSAGE = 'this reading already carries as many photographs as the fleet allows on one tyre (NFR-CST-006)';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER photo_held_to_its_reading
BEFORE INSERT ON app.photo
FOR EACH ROW EXECUTE FUNCTION app.photo_is_held_to_its_reading();

-- ----------------------------------------------------------------------------
-- The API's one writer (spec D2). It finds the reading among the actor's own
-- inspections, so another user learns no more than an unknown id would, and
-- a replay of the same id on the same reading returns the row it wrote.
CREATE FUNCTION app.record_photo(
  p_inspection_client_uuid uuid,
  p_vehicle_id uuid,
  p_position_id uuid,
  p_photo_client_uuid uuid,
  p_captured_at timestamptz,
  p_size_bytes int)
RETURNS TABLE (photo_id uuid, storage_key text, created boolean)
LANGUAGE plpgsql
SET search_path = app, pg_temp AS $$
DECLARE
  rd uuid;
  prior record;
BEGIN
  -- A trailer's reading on a rig inspection is matched by its own unit
  -- (FR-INS-061), never the inspection's addressed one.
  SELECT r.id INTO rd
    FROM app.inspection i
    JOIN app.reading r ON r.tenant_id = i.tenant_id AND r.inspection_id = i.id
   WHERE i.tenant_id = app.current_tenant_id()
     AND i.client_uuid = p_inspection_client_uuid
     AND i.user_id = app.current_actor_id()
     AND r.vehicle_id = p_vehicle_id
     AND r.position_id = p_position_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY032',
      MESSAGE = 'no reading of an inspection you captured matches this photograph (FR-INS-023, ADR-0026)';
  END IF;

  SELECT p.id, p.storage_key, p.reading_id INTO prior
    FROM app.photo p
   WHERE p.tenant_id = app.current_tenant_id() AND p.client_uuid = p_photo_client_uuid;
  IF FOUND THEN
    IF prior.reading_id <> rd THEN
      RAISE EXCEPTION USING ERRCODE = 'TY033',
        MESSAGE = 'this photograph''s id is already recorded on another reading (FR-OFF-011)';
    END IF;
    RETURN QUERY SELECT prior.id, prior.storage_key, false;
    RETURN;
  END IF;

  RETURN QUERY
    INSERT INTO app.photo AS p (tenant_id, reading_id, client_uuid, captured_at, size_bytes)
    VALUES (app.current_tenant_id(), rd, p_photo_client_uuid, p_captured_at, p_size_bytes)
    RETURNING p.id, p.storage_key, true;
END $$;

REVOKE ALL ON FUNCTION app.record_photo(uuid, uuid, uuid, uuid, timestamptz, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_photo(uuid, uuid, uuid, uuid, timestamptz, int) TO app_rw;

-- Every read of a photograph goes through this view; it carries no
-- storage_key, which only the read route selects, from the table (spec D2).
-- vehicle_id is the unit that owns the position (FR-INS-061), as
-- app.v_inspection_reading has it.
CREATE VIEW app.v_reading_photo WITH (security_invoker = true) AS
SELECT p.tenant_id,
       p.id AS photo_id,
       p.reading_id,
       r.inspection_id,
       i.submitted_at AS inspection_submitted_at,
       r.vehicle_id,
       r.position_id,
       pos.code AS position_code,
       p.captured_at,
       p.size_bytes,
       p.created_at
  FROM app.photo p
  JOIN app.reading r ON r.tenant_id = p.tenant_id AND r.id = p.reading_id
  JOIN app.inspection i ON i.tenant_id = r.tenant_id AND i.id = r.inspection_id
  JOIN app.position pos ON pos.tenant_id = r.tenant_id AND pos.id = r.position_id;
