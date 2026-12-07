-- What 000071 changes in the catalogue, one sorted line per fact, read as
-- postgres with -At (TYRE-287, scripts/provision-tenant.test.sh step 17).
-- Read at 70 before the up and again after the down, the two must match. A
-- fact with no row prints absent, so a dropped object shows in the diff.
SELECT line FROM (
  SELECT format('view app.v_tyre_history %s', COALESCE((
           SELECT format('options=%s def=%s acl=%s', c.reloptions, md5(pg_get_viewdef(c.oid)), c.relacl)
             FROM pg_class c WHERE c.oid = to_regclass('app.v_tyre_history')), 'absent')) AS line
  UNION ALL
  SELECT format('function app.retread_job_returns_once() %s', COALESCE((
           SELECT format('owner=%s definer=%s config=%s src=%s acl=%s',
                         p.proowner::regrole, p.prosecdef, p.proconfig, md5(p.prosrc), p.proacl)
             FROM pg_proc p WHERE p.oid = to_regprocedure('app.retread_job_returns_once()')), 'absent'))
  UNION ALL
  SELECT format('trigger %s enabled=%s type=%s function=%s', t.tgname, t.tgenabled, t.tgtype, t.tgfoid::regprocedure)
    FROM pg_trigger t
   WHERE t.tgrelid = 'app.retread_job'::regclass AND NOT t.tgisinternal
  UNION ALL
  SELECT format('index app.casing_valuation_one_per_job %s', COALESCE((
           SELECT pg_get_indexdef(c.oid)
             FROM pg_class c WHERE c.oid = to_regclass('app.casing_valuation_one_per_job')), 'absent'))
) facts
ORDER BY line;
