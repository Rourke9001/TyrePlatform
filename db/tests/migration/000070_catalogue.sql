-- What 000070 changes in the catalogue, one sorted line per fact, read as
-- postgres with -At (TYRE-152, scripts/provision-tenant.test.sh step 17).
-- Read at 69 before the up and again after the down, the two must match. A
-- fact with no row prints absent, so a dropped object shows in the diff.
-- Column facts are swept over live columns only, as 000068_catalogue.sql does.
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
    FROM (VALUES ('app.photo_settings(uuid,timestamptz)'),
                 ('app.photo_is_held_to_its_reading()'),
                 ('app.photo_is_written_once()'),
                 ('app.record_photo(uuid,uuid,uuid,uuid,timestamptz,integer)')) f(sig)
  UNION ALL
  SELECT format('trigger %s enabled=%s type=%s function=%s', t.tgname, t.tgenabled, t.tgtype, t.tgfoid::regprocedure)
    FROM pg_trigger t
   WHERE t.tgrelid = 'app.photo'::regclass AND NOT t.tgisinternal
  UNION ALL
  SELECT format('constraint %s %s', c.conname, pg_get_constraintdef(c.oid))
    FROM pg_constraint c
   WHERE c.conrelid = 'app.photo'::regclass
  UNION ALL
  SELECT format('table acl %s %s', c.oid::regclass, c.relacl)
    FROM pg_class c WHERE c.oid = 'app.photo'::regclass
  UNION ALL
  SELECT format('column %s.%s type=%s notnull=%s default=%s acl=%s', a.attrelid::regclass, a.attname,
                format_type(a.atttypid, a.atttypmod), a.attnotnull,
                pg_get_expr(d.adbin, d.adrelid), a.attacl)
    FROM pg_attribute a
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
   WHERE a.attrelid = 'app.photo'::regclass
     AND a.attnum > 0 AND NOT a.attisdropped
  UNION ALL
  SELECT format('view app.v_reading_photo %s', COALESCE((
           SELECT format('present reloptions=%s', c.reloptions)
             FROM pg_class c WHERE c.oid = to_regclass('app.v_reading_photo')), 'absent'))
) facts
ORDER BY line;
