-- What 000071 changes in the catalogue, one sorted line per fact, read as
-- postgres with -At (TYRE-287, scripts/provision-tenant.test.sh step 17).
-- Read at 70 before the up and again after the down, the two must match. A
-- fact with no row prints absent, so a dropped object shows in the diff.
SELECT line FROM (
  SELECT format('view app.v_tyre_history %s', COALESCE((
           SELECT format('options=%s def=%s acl=%s', c.reloptions, md5(pg_get_viewdef(c.oid)), c.relacl)
             FROM pg_class c WHERE c.oid = to_regclass('app.v_tyre_history')), 'absent')) AS line
) facts
ORDER BY line;
