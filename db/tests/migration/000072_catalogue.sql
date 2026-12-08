-- What 000072 changes in the catalogue, one sorted line per fact, read as
-- postgres with -At (TYRE-286, scripts/provision-tenant.test.sh step 17).
-- Read at 71 before the up and again after the down, the two must match. A
-- fact with no row prints absent, so a dropped object shows in the diff.
-- The column is read by name, never by attnum: the down restores it last in
-- the table (spec, lead's call 18).
SELECT line FROM (
  SELECT format('view app.v_unit_tyres_fitted %s', COALESCE((
           SELECT format('options=%s def=%s acl=%s', c.reloptions, md5(pg_get_viewdef(c.oid)), c.relacl)
             FROM pg_class c WHERE c.oid = to_regclass('app.v_unit_tyres_fitted')), 'absent')) AS line
  UNION ALL
  SELECT format('function app.pct_fitted(bigint,bigint) %s', COALESCE((
           SELECT format('owner=%s definer=%s volatility=%s config=%s src=%s acl=%s',
                         p.proowner::regrole, p.prosecdef, p.provolatile, p.proconfig, md5(p.prosrc),
                         (SELECT string_agg(CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                                            || ':' || a.privilege_type, ','
                                            ORDER BY CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END,
                                                     a.privilege_type)
                            FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a))
             FROM pg_proc p WHERE p.oid = to_regprocedure('app.pct_fitted(bigint,bigint)')), 'absent'))
  UNION ALL
  SELECT format('column app.inspection.tyres_created %s', COALESCE((
           SELECT format('type=%s notnull=%s default=%s acl=%s', format_type(a.atttypid, a.atttypmod),
                         a.attnotnull, pg_get_expr(d.adbin, d.adrelid), a.attacl)
             FROM pg_attribute a
             LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
            WHERE a.attrelid = 'app.inspection'::regclass AND a.attname = 'tyres_created'
              AND a.attnum > 0 AND NOT a.attisdropped), 'absent'))
  UNION ALL
  SELECT format('constraint %s %s', c.conname, pg_get_constraintdef(c.oid))
    FROM pg_constraint c
   WHERE c.conrelid = 'app.inspection'::regclass
  UNION ALL
  SELECT format('table acl %s %s', c.oid::regclass, c.relacl)
    FROM pg_class c WHERE c.oid = 'app.inspection'::regclass
) facts
ORDER BY line;
