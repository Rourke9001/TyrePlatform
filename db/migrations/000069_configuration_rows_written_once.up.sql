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

-- U70 item 3's rule on both tables. now() is the transaction's start, so a
-- row taking its DEFAULT now() passes, as does any later instant. The one
-- earlier instant is a first row at -infinity, the baseline FR-CFG-051
-- applies prospectively from (SRS 5.1 errata E1, U267).
CREATE FUNCTION app.configuration_is_not_backdated() RETURNS trigger
LANGUAGE plpgsql
SET search_path = app, pg_temp AS $$
BEGIN
  IF NEW.effective_from = '-infinity' THEN
    -- A key's first row: keys do not outrank one another, so it changes only
    -- reads that had no value. The tenant is named because the seeds and
    -- provisioning run as roles row security does not bind (P37).
    IF EXISTS (SELECT 1 FROM app.configuration c
                WHERE c.tenant_id = NEW.tenant_id AND c.key = NEW.key) THEN
      RAISE EXCEPTION USING ERRCODE = 'TY023',
        MESSAGE = 'this fleet already has a configuration row for this key; only a key''s first row may be dated -infinity, so date this one now or later (FR-CFG-051, SRS 5.1 errata E1)';
    END IF;
  ELSIF NEW.effective_from < now() THEN
    RAISE EXCEPTION USING ERRCODE = 'TY023',
      MESSAGE = 'a configuration row is never dated before the transaction that writes it; date it now or later (FR-CFG-051)';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER configuration_not_backdated
BEFORE INSERT ON app.configuration
FOR EACH ROW EXECUTE FUNCTION app.configuration_is_not_backdated();

CREATE FUNCTION app.target_pressure_is_not_backdated() RETURNS trigger
LANGUAGE plpgsql
SET search_path = app, pg_temp AS $$
BEGIN
  IF NEW.effective_from = '-infinity' THEN
    -- U268: a baseline only where no row of the tenant overlaps it, two rows
    -- overlapping when some tyre at some position could resolve to either.
    -- An exact-scope check is not enough: a size baseline over class rows
    -- would outrank them and take over every past judgement for the size
    -- (000054:69-71 is the same caveat). The tenant is named because the
    -- seeds and provisioning run as roles row security does not bind (P37).
    IF EXISTS (SELECT 1 FROM app.target_pressure p
                WHERE p.tenant_id = NEW.tenant_id
                  AND (p.size_id IS NULL OR NEW.size_id IS NULL OR p.size_id = NEW.size_id)
                  AND (p.axle_class IS NULL OR NEW.axle_class IS NULL OR p.axle_class = NEW.axle_class)) THEN
      RAISE EXCEPTION USING ERRCODE = 'TY023',
        MESSAGE = 'a target_pressure row of this fleet already covers part of this scope; only a row no other overlaps may be dated -infinity, so date this one now or later (FR-CFG-051, U268)';
    END IF;
  ELSIF NEW.effective_from < now() THEN
    RAISE EXCEPTION USING ERRCODE = 'TY023',
      MESSAGE = 'a target_pressure row is never dated before the transaction that writes it; date it now or later (FR-CFG-051)';
  END IF;
  RETURN NEW;
END $$;

-- Two sessions planting one empty scope at once can both pass either check
-- under READ COMMITTED. Accepted for 000054's reason (000054:73-77): no route
-- writes these tables, and provisioning writes a tenant's baselines once.
CREATE TRIGGER target_pressure_not_backdated
BEFORE INSERT ON app.target_pressure
FOR EACH ROW EXECUTE FUNCTION app.target_pressure_is_not_backdated();
