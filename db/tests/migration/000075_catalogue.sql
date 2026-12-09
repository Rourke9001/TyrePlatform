-- What 000075 changes in the catalogue, one sorted line per fact, read as
-- postgres with -At (TYRE-100, scripts/provision-tenant.test.sh step 17).
-- Read at 74 before the up and again after the down, the two must match. A
-- fact with no row prints absent, so a dropped object shows in the diff.
SELECT line FROM (
  SELECT format('constraint tyre_event_type_in_vocabulary %s', COALESCE((
           SELECT format('transferred=%s def=%s', (pg_get_constraintdef(c.oid) LIKE '%''TRANSFERRED''%')::text,
                         md5(pg_get_constraintdef(c.oid)))
             FROM pg_constraint c
            WHERE c.conrelid = 'app.tyre_event'::regclass AND c.conname = 'tyre_event_type_in_vocabulary'),
           'absent')) AS line
  UNION ALL
  SELECT format('function app.transfer_tyre(uuid,uuid,date,text) %s', COALESCE((
           SELECT format('owner=%s definer=%s config=%s src=%s args=%s acl=%s',
                         p.proowner::regrole, p.prosecdef, p.proconfig, md5(p.prosrc),
                         pg_get_function_arguments(p.oid),
                         (SELECT string_agg(CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                                            || ':' || a.privilege_type, ','
                                            ORDER BY CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END,
                                                     a.privilege_type)
                            FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a))
             FROM pg_proc p WHERE p.oid = to_regprocedure('app.transfer_tyre(uuid,uuid,date,text)')), 'absent'))
  UNION ALL
  SELECT format('view app.v_tyre_history %s', COALESCE((
           SELECT format('options=%s def=%s acl=%s from_depot=%s', c.reloptions, md5(pg_get_viewdef(c.oid)),
                         c.relacl,
                         (EXISTS (SELECT 1 FROM pg_attribute a
                                   WHERE a.attrelid = c.oid AND a.attname = 'from_depot_name'
                                     AND NOT a.attisdropped))::text)
             FROM pg_class c WHERE c.oid = to_regclass('app.v_tyre_history')), 'absent'))
) facts
ORDER BY line;
