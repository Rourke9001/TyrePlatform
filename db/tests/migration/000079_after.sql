-- 000079's horizon lock binds the role that owns the tables and bypasses
-- RLS, as the migration job's does (TYRE-322 spec D4,
-- scripts/provision-tenant.test.sh step 17). Run as the stand-in at 79 and
-- rolled back.
BEGIN;
DO $$
DECLARE
  m79 constant uuid := md5('m79')::uuid;
BEGIN
  INSERT INTO app.tenant (id, name, subdomain, timezone, state, history_horizon)
  VALUES (m79, 'Horizon Lock', 'horizon-lock', 'Africa/Johannesburg', 'ACTIVE', '2026-10-21');
  INSERT INTO app.axle_configuration (id, tenant_id, code, name, axle_count)
  VALUES (md5('m79-cfg')::uuid, m79, 'M79', 'lock', 1);
  INSERT INTO app.vehicle (id, tenant_id, fleet_number, configuration_id, unit_kind, status)
  VALUES (md5('m79-h1')::uuid, m79, 'M79-H1', md5('m79-cfg')::uuid, 'HORSE', 'ACTIVE');
  INSERT INTO app.vehicle_odometer_reading (tenant_id, vehicle_id, reading_date, odometer_km, source, imported)
  VALUES (m79, md5('m79-h1')::uuid, '2026-01-05', 90000, 'IMPORT', true);
  BEGIN
    UPDATE app.tenant SET history_horizon = '2026-10-22' WHERE id = m79;
  EXCEPTION WHEN SQLSTATE 'TY039' THEN
    RAISE NOTICE 'PASS  M79 the horizon lock binds the table owner';
    RETURN;
  END;
  RAISE EXCEPTION 'FAIL M79: % moved a horizon behind which history is imported', current_user;
END $$;
ROLLBACK;
