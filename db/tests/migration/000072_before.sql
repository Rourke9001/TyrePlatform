-- A tenant planted as postgres at version 71, whose one inspection holds a
-- tyres_created count, so 000072's guard must refuse the drop (TYRE-286,
-- rule 3, scripts/provision-tenant.test.sh step 17). Step 17 deletes the
-- tenant once the refusal is proved.
DO $$
DECLARE
  m72 constant uuid := md5('m72')::uuid;
BEGIN
  INSERT INTO app.tenant (id, name, subdomain, timezone, state)
  VALUES (m72, 'Count Column Guard', 'count-column-guard', 'Africa/Johannesburg', 'ACTIVE');
  INSERT INTO app.axle_configuration (id, tenant_id, code, name, axle_count)
  VALUES (md5('m72-cfg')::uuid, m72, 'M72', 'guard', 1);
  INSERT INTO app.vehicle (id, tenant_id, fleet_number, configuration_id, unit_kind, status)
  VALUES (md5('m72-t1')::uuid, m72, 'M72-T1', md5('m72-cfg')::uuid, 'TRAILER', 'ACTIVE');
  INSERT INTO app.app_user (id, tenant_id, email, display_name, role)
  VALUES (md5('m72-d1')::uuid, m72, 'm72-d1@example.invalid', 'M72 Driver', 'DRIVER');
  INSERT INTO app.inspection (tenant_id, vehicle_id, user_id, client_uuid, started_at, submitted_at, tyres_created)
  VALUES (m72, md5('m72-t1')::uuid, md5('m72-d1')::uuid, gen_random_uuid(),
          now() - interval '5 minutes', now() - interval '1 minute', 1);
END $$;
