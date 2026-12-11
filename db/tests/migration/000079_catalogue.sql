-- What 000079 changes in the catalogue, one sorted line per fact, read as
-- postgres with -At (TYRE-322, scripts/provision-tenant.test.sh step 17).
-- Read at 78 before the up and again after the down, the two must match. A
-- fact with no row prints absent, so a dropped object shows in the diff.
SELECT line FROM (
  SELECT format('function %s %s', s.sig, COALESCE((
           SELECT format('owner=%s definer=%s config=%s src=%s args=%s acl=%s',
                         p.proowner::regrole, p.prosecdef, p.proconfig, md5(p.prosrc),
                         pg_get_function_arguments(p.oid),
                         (SELECT string_agg(CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                                            || ':' || a.privilege_type, ','
                                            ORDER BY CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END,
                                                     a.privilege_type)
                            FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a))
             FROM pg_proc p WHERE p.oid = to_regprocedure(s.sig)), 'absent')) AS line
    FROM unnest(ARRAY['app.unit_has_odometer(app.unit_kind)', 'app.import_csv_records(text)',
                      'app.import_sheet_rows(text,text[])', 'app.odometer_reading_words(bigint,date,text,integer)',
                      'app.odometer_fit(uuid,uuid,date,bigint,jsonb)', 'app.odometer_import_rows(text)',
                      'app.odometer_import_problems(text)', 'app.odometer_import_preview(text)',
                      'app.odometer_import_commit(text)', 'app.history_horizon_is_locked()',
                      'app.check_odometer_reading(uuid,date,bigint)',
                      'app.record_odometer_reading(uuid,date,bigint)']) s(sig)
  UNION ALL
  SELECT format('trigger history_horizon_locked %s', COALESCE((
           SELECT format('enabled=%s def=%s', t.tgenabled, md5(pg_get_triggerdef(t.oid)))
             FROM pg_trigger t
            WHERE t.tgrelid = 'app.tenant'::regclass AND t.tgname = 'history_horizon_locked'), 'absent'))
) facts
ORDER BY line;
