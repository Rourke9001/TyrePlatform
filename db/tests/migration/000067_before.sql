INSERT INTO app.tenant (id, name, subdomain, timezone, state) VALUES
  (md5('m67')::uuid, 'Labels Backfill', 'labels-backfill', 'Africa/Johannesburg', 'ACTIVE'),
  (md5('m67-none')::uuid, 'Labels None', 'labels-none', 'Africa/Johannesburg', 'ACTIVE');
INSERT INTO app.configuration (tenant_id, key, value, effective_from)
VALUES (md5('m67')::uuid, 'removal_reasons', '["damage", "puncture"]'::jsonb, '2024-01-01T00:00:00Z');
