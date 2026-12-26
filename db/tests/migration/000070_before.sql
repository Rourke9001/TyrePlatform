INSERT INTO app.tenant (id, name, subdomain, timezone, state) VALUES
  (md5('m70')::uuid, 'Photo Settings Backfill', 'photo-backfill', 'Africa/Johannesburg', 'ACTIVE');
INSERT INTO app.configuration (tenant_id, key, value, effective_from)
VALUES (md5('m70')::uuid, 'photo_max_per_position', '3'::jsonb, '-infinity');
