-- What 000069 changes in the catalogue, one sorted line per fact, read as
-- postgres with -At (TYRE-432, scripts/provision-tenant.test.sh step 17).
-- Read at 68 before the up and again after the down, the two must match. A
-- fact with no row prints absent, so a dropped object shows in the diff.
-- Column ACLs are swept over live columns only, as 000068_catalogue.sql does.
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
    FROM (VALUES ('app.configuration_is_written_once()'),
                 ('app.target_pressure_is_written_once()'),
                 ('app.configuration_is_not_backdated()'),
                 ('app.target_pressure_is_not_backdated()')) f(sig)
  UNION ALL
  SELECT format('trigger %s enabled=%s type=%s function=%s', t.tgname, t.tgenabled, t.tgtype, t.tgfoid::regprocedure)
    FROM pg_trigger t
   WHERE t.tgrelid IN ('app.configuration'::regclass, 'app.target_pressure'::regclass) AND NOT t.tgisinternal
  UNION ALL
  SELECT format('constraint %s %s', c.conname, pg_get_constraintdef(c.oid))
    FROM pg_constraint c
   WHERE c.conrelid IN ('app.configuration'::regclass, 'app.target_pressure'::regclass)
  UNION ALL
  SELECT format('table acl %s %s', c.oid::regclass, c.relacl)
    FROM pg_class c WHERE c.oid IN ('app.configuration'::regclass, 'app.target_pressure'::regclass)
  UNION ALL
  SELECT format('column %s.%s acl=%s', a.attrelid::regclass, a.attname, a.attacl)
    FROM pg_attribute a
   WHERE a.attrelid IN ('app.configuration'::regclass, 'app.target_pressure'::regclass)
     AND a.attnum > 0 AND NOT a.attisdropped
) facts
ORDER BY line;
