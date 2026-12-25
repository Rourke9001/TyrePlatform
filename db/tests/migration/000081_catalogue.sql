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
