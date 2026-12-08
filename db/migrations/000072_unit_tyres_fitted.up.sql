-- ============================================================================
--  Tyres fitted per counted unit, and the inspection's unwritten count goes
--  (TYRE-286)
--  Implements: FR-TYR-034 as amended (onboarding progress), FR-INS-013 as
--  amended (the count column goes). Design:
--  docs/superpowers/specs/2026-12-08-operating-group-picker-and-tyres-fitted-design.md
-- ============================================================================
-- A read view and the one percentage rule it and the fleet figure share,
-- and a column drop guarded so it removes nothing recorded (rule 3). Suite
-- section 88 pins it.

-- Taken before the guard, so no writer can commit a count between the guard's
-- read and the drop; it is the mode the drop takes anyway (rule 3, TYRE-286).
LOCK TABLE app.inspection IN ACCESS EXCLUSIVE MODE;

-- The guard runs next, so nothing below runs if it fails. The migrating role
-- bypasses row security (docs/runbooks/environment-release.md); with the
-- setting off, a role that does not fails here instead of passing on an
-- empty read.
DO $$
DECLARE n bigint;
BEGIN
  PERFORM set_config('row_security', 'off', true);
  SELECT count(*) INTO n FROM app.inspection WHERE tyres_created <> 0;
  PERFORM set_config('row_security', 'on', true);
  IF n > 0 THEN
    RAISE EXCEPTION 'app.inspection.tyres_created holds a count on % rows; dropping it would lose them (rule 3, TYRE-286)', n;
  END IF;
END $$;

-- No writer since U143: FR-INS-013 as amended records the inspection's
-- duration only.
ALTER TABLE app.inspection DROP COLUMN tyres_created;

-- Rounded down, so 100 means every expected position holds a tyre. The
-- per-unit and the fleet figure share it (api/CLAUDE.md, Analytics reads).
CREATE FUNCTION app.pct_fitted(p_fitted bigint, p_expected bigint) RETURNS int
LANGUAGE sql IMMUTABLE
SET search_path = app, pg_temp AS $$
  SELECT CASE WHEN p_expected = 0 THEN NULL ELSE (100 * p_fitted / p_expected)::int END
$$;

REVOKE ALL ON FUNCTION app.pct_fitted(bigint, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.pct_fitted(bigint, bigint) TO app_rw;

-- One row per unit in service: every status but INACTIVE and DISPOSED counts,
-- the owner's answer on what is in service for this figure (U277 answer 1),
-- written here once.
CREATE VIEW app.v_unit_tyres_fitted WITH (security_invoker = true) AS
SELECT v.tenant_id, v.id AS vehicle_id,
       count(p.id) AS positions_expected,
       count(f.id) AS tyres_fitted,
       app.pct_fitted(count(f.id), count(p.id)) AS pct_fitted
  FROM app.vehicle v
  -- A spare position counts as expected whether or not a driver reported it
  -- absent (B21, FR-INS-066's erratum).
  LEFT JOIN app.position p ON p.configuration_id = v.configuration_id
  -- Names the unit: position ids repeat across units of one configuration
  -- (docs/lessons.md, 2026-08-26).
  LEFT JOIN app.fitment f ON f.position_id = p.id AND f.vehicle_id = v.id AND f.removed_at IS NULL
 WHERE v.status NOT IN ('INACTIVE', 'DISPOSED')
 GROUP BY v.tenant_id, v.id;
