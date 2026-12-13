-- What 000081 changes in the catalogue, one sorted line per fact, read as
-- postgres with -At (TYRE-509, scripts/provision-tenant.test.sh step 17).
-- Read at 80 before the up and again after the down, the two must match. A
-- fact with no row prints absent, so a dropped object shows in the diff.
SELECT line FROM (
  SELECT format('function %s %s', f.sig, COALESCE((
           SELECT format('owner=%s definer=%s config=%s volatile=%s lang=%s src=%s args=%s acl=%s',
                         p.proowner::regrole, p.prosecdef, p.proconfig, p.provolatile, l.lanname, md5(p.prosrc),
                         pg_get_function_arguments(p.oid),
                         (SELECT string_agg(CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                                            || ':' || a.privilege_type, ','
                                            ORDER BY CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END,
                                                     a.privilege_type)
                            FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a))
             FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
            WHERE p.oid = to_regprocedure(f.sig)), 'absent')) AS line
    FROM (VALUES ('app.config_whole_number(jsonb)'), ('app.odometer_bounds(uuid,uuid,date,jsonb)'),
                 ('app.capture_odometer(uuid,date,boolean)'), ('app.odometer_fit(uuid,uuid,date,bigint,jsonb)'),
                 ('app.odometer_import_rows(text)'), ('app.check_odometer_plausible()')) f(sig)
  UNION ALL
  SELECT format('view %s %s', v.name, COALESCE((
           SELECT format('options=%s def=%s acl=%s', c.reloptions, md5(pg_get_viewdef(c.oid)), c.relacl)
             FROM pg_class c WHERE c.oid = to_regclass(v.name)), 'absent'))
    FROM (VALUES ('app.v_cohort_wear_rate')) v(name)
) facts
ORDER BY line;
