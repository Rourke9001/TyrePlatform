DO $$
DECLARE got text;
BEGIN
  IF EXISTS (SELECT 1 FROM app.configuration c WHERE c.tenant_id = md5('m67')::uuid AND c.key LIKE 'photo\_%') THEN
    RAISE EXCEPTION 'FAIL M70d: the down left a backfilled photograph key on m67';
  END IF;
  SELECT string_agg(c.key || '=' || c.value::text || '@' || c.effective_from, ', ' ORDER BY c.key) INTO got
    FROM app.configuration c
   WHERE c.tenant_id = md5('m70')::uuid AND c.key LIKE 'photo\_%';
  IF got IS DISTINCT FROM 'photo_max_per_position=3@-infinity' THEN
    RAISE EXCEPTION 'FAIL M70d: m70 holds %, not its own photo_max_per_position of 3 alone', COALESCE(got, 'none');
  END IF;
  RAISE NOTICE 'PASS  M70d the down removes the backfilled defaults and keeps a tenant''s own row';
END $$;
