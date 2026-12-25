SELECT format('table public.schema_migrations %s', COALESCE((
         SELECT format('acl=%s',
                       (SELECT string_agg(CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                                          || ':' || a.privilege_type, ','
                                          ORDER BY CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END,
                                                   a.privilege_type)
                          FROM aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) a))
           FROM pg_class c WHERE c.oid = to_regclass('public.schema_migrations')), 'absent'));
