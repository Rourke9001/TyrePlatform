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
