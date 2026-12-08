-- What 000074 changes in the catalogue, one line, read as postgres with -At
-- (TYRE-434, scripts/provision-tenant.test.sh step 17). Read at 73 before
-- the up and again after the down, the two must match. The ACL is rendered
-- through aclexplode, never raw: the down's REVOKE leaves an explicit
-- owner-only ACL where 73 had NULL, which is the same state.
SELECT format('table public.schema_migrations %s', COALESCE((
         SELECT format('acl=%s',
                       (SELECT string_agg(CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                                          || ':' || a.privilege_type, ','
                                          ORDER BY CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END,
                                                   a.privilege_type)
                          FROM aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) a))
           FROM pg_class c WHERE c.oid = to_regclass('public.schema_migrations')), 'absent'));
