-- ============================================================================
--  Configuration and target pressure rows are written once (TYRE-432)
--  Implements: FR-CFG-051, FR-VAL-020; U267, U268; TYRE-425
-- ============================================================================
-- 000054's rule for threshold_policy, put on its two sibling tables, so
-- SQLSTATE TY023 is 000054's code reused, reached by no route
-- (api/internal/httpapi/refusal_codes.json). Every routine here runs with
-- invoker rights (db/CLAUDE.md, "Adding a function"). The design and the
-- owner's rulings: docs/superpowers/specs/2026-12-06-configuration-rows-written-once-design.md.

-- The readers order by effective_from DESC, so two rows of one scope at one
-- instant resolve by heap order (TYRE-425). NULLS NOT DISTINCT because a
-- NULL size or class is a scope of its own; configuration's columns are NOT
-- NULL and keep the clause so the two read alike. A tie already stored fails
-- the ALTER by name, and which tied row was in force is not a migration's
-- call (spec, lead's call 3).
ALTER TABLE app.configuration
  ADD CONSTRAINT configuration_one_row_per_instant
  UNIQUE NULLS NOT DISTINCT (tenant_id, key, effective_from);
ALTER TABLE app.target_pressure
  ADD CONSTRAINT target_pressure_one_row_per_instant
  UNIQUE NULLS NOT DISTINCT (tenant_id, size_id, axle_class, effective_from);

-- U267. The grant stops app_rw; the triggers stop the owner and a superuser,
-- which no grant binds. The 000017 stamp triggers stay, unreachable.
REVOKE UPDATE ON app.configuration, app.target_pressure FROM app_rw;

CREATE FUNCTION app.configuration_is_written_once() RETURNS trigger
LANGUAGE plpgsql
SET search_path = app, pg_temp AS $$
BEGIN
  RAISE EXCEPTION USING ERRCODE = 'TY023',
    MESSAGE = 'a configuration row is never edited; a change is a new row dated now or later (FR-CFG-051)';
END $$;

CREATE TRIGGER configuration_written_once
BEFORE UPDATE ON app.configuration
FOR EACH ROW EXECUTE FUNCTION app.configuration_is_written_once();

CREATE FUNCTION app.target_pressure_is_written_once() RETURNS trigger
LANGUAGE plpgsql
SET search_path = app, pg_temp AS $$
BEGIN
  RAISE EXCEPTION USING ERRCODE = 'TY023',
    MESSAGE = 'a target_pressure row is never edited; a change is a new row dated now or later (FR-CFG-051)';
END $$;

CREATE TRIGGER target_pressure_written_once
BEFORE UPDATE ON app.target_pressure
FOR EACH ROW EXECUTE FUNCTION app.target_pressure_is_written_once();
