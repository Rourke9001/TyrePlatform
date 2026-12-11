-- What 000080 changes in the catalogue, one sorted line per fact, read as
-- postgres with -At (TYRE-322 R1, scripts/provision-tenant.test.sh step 17).
-- Read at 79 before the up and again after the down, the two must match. A
-- fact with no row prints absent, so a dropped object shows in the diff.
SELECT line FROM (
  SELECT format('function app.queue_odometer_writers() %s', COALESCE((
           SELECT format('owner=%s definer=%s config=%s src=%s',
                         p.proowner::regrole, p.prosecdef, p.proconfig, md5(p.prosrc))
             FROM pg_proc p WHERE p.oid = to_regprocedure('app.queue_odometer_writers()')), 'absent')) AS line
  UNION ALL
  SELECT format('trigger %s %s', t.tgname, format('enabled=%s def=%s', t.tgenabled, md5(pg_get_triggerdef(t.oid))))
    FROM pg_trigger t
   WHERE t.tgrelid = 'app.vehicle_odometer_reading'::regclass AND NOT t.tgisinternal
) facts
ORDER BY line;
