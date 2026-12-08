-- What 000073 changes in the catalogue, one sorted line per fact, read as
-- postgres with -At (TYRE-292, scripts/provision-tenant.test.sh step 17).
-- Read at 72 before the up and again after the down, the two must match. A
-- fact with no row prints absent, so a dropped object shows in the diff.
-- The stand-in holds no tyres, so the view is read by its definition and the
-- function by a call on the seeded bands (spec D6).
SELECT line FROM (
  SELECT format('view app.v_estate_valuation %s', COALESCE((
           SELECT format('options=%s def=%s acl=%s group_level=%s', c.reloptions, md5(pg_get_viewdef(c.oid)),
                         c.relacl, (pg_get_viewdef(c.oid) LIKE '%OPERATING_GROUP%')::text)
             FROM pg_class c WHERE c.oid = to_regclass('app.v_estate_valuation')), 'absent')) AS line
  UNION ALL
  SELECT format('function app.tread_band_list(jsonb) %s', COALESCE((
           SELECT format('owner=%s definer=%s volatility=%s config=%s result=%s src=%s acl=%s',
                         p.proowner::regrole, p.prosecdef, p.provolatile, p.proconfig,
                         pg_get_function_result(p.oid), md5(p.prosrc),
                         (SELECT string_agg(CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                                            || ':' || a.privilege_type, ','
                                            ORDER BY CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END,
                                                     a.privilege_type)
                            FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a))
             FROM pg_proc p WHERE p.oid = to_regprocedure('app.tread_band_list(jsonb)')), 'absent'))
  UNION ALL
  SELECT format('band %s lower=%s upper=%s label=%s', b.ordinal, b.lower_mm,
                COALESCE(b.upper_exclusive_mm::text, 'open'), b.label)
    FROM app.tread_band_list('[[0,4],[5,7],[8,10],[11,13],[14,null]]') b
) facts
ORDER BY line;
