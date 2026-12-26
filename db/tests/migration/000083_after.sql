DO $$
DECLARE
  shipped constant jsonb := '{"submitted_at_future_skew_minutes": 5, "duplicate_inspection_min_hours": 4,
    "inspection_max_duration_hours": 12, "due_inspection_blocks_trip": true, "photo_requirement": "optional",
    "photo_max_per_position": 2, "photo_max_dimension_px": 1600, "photo_jpeg_quality_pct": 70,
    "capture_spares": true}';
  got text;
BEGIN
  SELECT string_agg(t.name || ' ' || k.key, ', ') INTO got
    FROM app.tenant t CROSS JOIN jsonb_object_keys(shipped) k(key)
   WHERE app.config_for(t.id, k.key, now()) IS NULL;
  IF got IS NOT NULL THEN
    RAISE EXCEPTION 'FAIL M83: no value for %', got;
  END IF;
  SELECT string_agg(k.key || '=' || c.value::text || '@' || c.effective_from, ', ') INTO got
    FROM jsonb_each(shipped) k
    LEFT JOIN app.configuration c ON c.tenant_id = md5('m83-none')::uuid AND c.key = k.key
   WHERE (c.value, c.effective_from) IS DISTINCT FROM (k.value, '-infinity'::timestamptz);
  IF got IS NOT NULL THEN
    RAISE EXCEPTION 'FAIL M83: a fleet with no setting was given %', got;
  END IF;
  IF app.config_for(md5('m83')::uuid, 'duplicate_inspection_min_hours', now()) IS DISTINCT FROM '9'::jsonb THEN
    RAISE EXCEPTION 'FAIL M83: a fleet lost its own setting of 9 hours';
  END IF;
  RAISE NOTICE 'PASS  M83 every fleet holds each setting that has no fallback, and keeps its own value';
END $$;
