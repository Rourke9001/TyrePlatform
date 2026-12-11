-- What 000078 changes in the catalogue, one sorted line per fact, read as
-- postgres with -At (TYRE-168, scripts/provision-tenant.test.sh step 17).
-- Read at 77 before the up and again after the down, the two must match. A
-- fact with no row prints absent, so a dropped object shows in the diff.
SELECT line FROM (
  SELECT format('function %s %s', f.sig, COALESCE((
           SELECT format('owner=%s definer=%s config=%s volatile=%s src=%s acl=%s',
                         p.proowner::regrole, p.prosecdef, p.proconfig, p.provolatile, md5(p.prosrc),
                         (SELECT string_agg(CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                                            || ':' || a.privilege_type, ','
                                            ORDER BY CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END,
                                                     a.privilege_type)
                            FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a))
             FROM pg_proc p WHERE p.oid = to_regprocedure(f.sig)), 'absent')) AS line
    FROM (VALUES ('app.wear_rate_mm_per_month(uuid)'),
                 ('app.predicted_threshold_range(uuid,numeric,numeric)')) f(sig)
  UNION ALL
  SELECT format('view %s %s', v.name, COALESCE((
           SELECT format('options=%s def=%s acl=%s', c.reloptions, md5(pg_get_viewdef(c.oid)), c.relacl)
             FROM pg_class c WHERE c.oid = to_regclass(v.name)), 'absent'))
    FROM (VALUES ('app.v_distance_coverage'), ('app.v_removal_forecast')) v(name)
) facts
ORDER BY line;
