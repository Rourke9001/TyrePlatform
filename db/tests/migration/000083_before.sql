INSERT INTO app.tenant (id, name, subdomain, timezone, state) VALUES
  (md5('m83')::uuid, 'Settings Kept', 'settings-kept', 'Africa/Johannesburg', 'ACTIVE'),
  (md5('m83-none')::uuid, 'Settings Missing', 'settings-missing', 'Africa/Johannesburg', 'ACTIVE');
INSERT INTO app.configuration (tenant_id, key, value, effective_from)
VALUES (md5('m83')::uuid, 'duplicate_inspection_min_hours', '9'::jsonb, '-infinity');
INSERT INTO app.tyre_size (id, tenant_id, name) VALUES (md5('m83-size')::uuid, md5('m83')::uuid, '315/80R22.5');
INSERT INTO app.tyre_price_list (tenant_id, size_id, typical_price) VALUES (md5('m83')::uuid, md5('m83-size')::uuid, 'NaN');
