-- What 000076 changes in the catalogue, one sorted line per fact, read as
-- postgres with -At (TYRE-448, scripts/provision-tenant.test.sh step 17).
-- Read at 75 before the up and again after the down, the two must match. A
-- fact with no row prints absent, so a dropped object shows in the diff.
-- Step 17 also reads it at 76 and 77 for 000077 (TYRE-503).
SELECT line FROM (
  SELECT format('function %s %s', f.sig, COALESCE((
           SELECT format('owner=%s definer=%s config=%s src=%s acl=%s',
                         p.proowner::regrole, p.prosecdef, p.proconfig, md5(p.prosrc),
                         (SELECT string_agg(CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                                            || ':' || a.privilege_type, ','
                                            ORDER BY CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END,
                                                     a.privilege_type)
                            FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a))
             FROM pg_proc p WHERE p.oid = to_regprocedure(f.sig)), 'absent')) AS line
    FROM (VALUES ('app.submit_inspection(jsonb)'),
                 ('app.dismiss_tyre_difference(uuid,text)')) f(sig)
  UNION ALL
  SELECT format('view %s %s', v.name, COALESCE((
           SELECT format('options=%s def=%s acl=%s', c.reloptions, md5(pg_get_viewdef(c.oid)), c.relacl)
             FROM pg_class c WHERE c.oid = to_regclass(v.name)), 'absent'))
    FROM (VALUES ('app.v_exception'), ('app.v_tyre_difference')) v(name)
  UNION ALL
  SELECT format('table app.tyre_difference_dismissal %s', COALESCE((
           SELECT format('force=%s acl=%s', c.relforcerowsecurity, c.relacl)
             FROM pg_class c WHERE c.oid = to_regclass('app.tyre_difference_dismissal')), 'absent'))
  UNION ALL
  SELECT format('trigger %s enabled=%s type=%s function=%s', t.tgname, t.tgenabled, t.tgtype, t.tgfoid::regprocedure)
    FROM pg_trigger t
   WHERE t.tgrelid = to_regclass('app.tyre_difference_dismissal') AND NOT t.tgisinternal
  UNION ALL
  SELECT format('constraint %s %s', c.conname, pg_get_constraintdef(c.oid))
    FROM pg_constraint c
   WHERE c.conrelid = to_regclass('app.tyre_difference_dismissal')
) facts
ORDER BY line;
