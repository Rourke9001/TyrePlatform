-- What 000068 changes in the catalogue, one sorted line per fact, read as
-- postgres with -At (TYRE-243, scripts/provision-tenant.test.sh step 17).
-- Read at 67 before the up and again after the down, the two must match. A
-- fact with no row prints absent, so a dropped object shows in the diff.
-- Column ACLs are swept over live columns only, since a column the down
-- drops stays in pg_attribute, marked dropped (red team I3).
SELECT line FROM (
  SELECT format('function %s %s', f.sig, COALESCE((
           SELECT format('owner=%s definer=%s config=%s src=%s args=%s result=%s acl=%s',
                         p.proowner::regrole, p.prosecdef, p.proconfig, md5(p.prosrc),
                         pg_get_function_arguments(p.oid), pg_get_function_result(p.oid),
                         (SELECT string_agg(CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
                                            || ':' || a.privilege_type, ','
                                            ORDER BY CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END,
                                                     a.privilege_type)
                            FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a))
             FROM pg_proc p WHERE p.oid = to_regprocedure(f.sig)), 'absent')) AS line
    FROM (VALUES ('app.exception_move_allowed(app.exception_state,app.exception_state)'),
                 ('app.tyre_holds_position(uuid,uuid,uuid,text)'),
                 ('app.tyre_departures(uuid,uuid,uuid,text)'),
                 ('app.inspection_follows(uuid,uuid,uuid)'),
                 ('app.exception_may_move_to(app.exception,uuid)'),
                 ('app.inspection_clears_exception(app.exception,uuid)'),
                 ('app.exception_assignees(uuid)'),
                 ('app.exception_moves_once()'),
                 ('app.acknowledge_exception(uuid)'),
                 ('app.mark_exception_actioned(uuid,text)'),
                 ('app.close_exception(uuid,text)'),
                 ('app.assign_exception(uuid,uuid)'),
                 ('app.evaluate_exceptions()')) f(sig)
  UNION ALL
  SELECT format('view %s %s', v.name, COALESCE((
           SELECT format('options=%s def=%s', c.reloptions, md5(pg_get_viewdef(c.oid)))
             FROM pg_class c WHERE c.oid = to_regclass(v.name)), 'absent'))
    FROM (VALUES ('app.v_exception_record'), ('app.v_exception_timeline')) v(name)
  UNION ALL
  SELECT format('trigger %s enabled=%s type=%s function=%s', t.tgname, t.tgenabled, t.tgtype, t.tgfoid::regprocedure)
    FROM pg_trigger t WHERE t.tgrelid = 'app.exception'::regclass AND NOT t.tgisinternal
  UNION ALL
  SELECT format('constraint %s %s', c.conname, pg_get_constraintdef(c.oid))
    FROM pg_constraint c WHERE c.conrelid = 'app.exception'::regclass
  UNION ALL
  SELECT format('table acl %s', c.relacl) FROM pg_class c WHERE c.oid = 'app.exception'::regclass
  UNION ALL
  SELECT format('column %s acl=%s', a.attname, a.attacl)
    FROM pg_attribute a
   WHERE a.attrelid = 'app.exception'::regclass AND a.attnum > 0 AND NOT a.attisdropped
  UNION ALL
  SELECT format('type %s %s', t.name, COALESCE((
           SELECT string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder)
             FROM pg_enum e WHERE e.enumtypid = to_regtype(t.name)), 'absent'))
    FROM (VALUES ('app.exception_clearance'), ('app.exception_closure')) t(name)
  UNION ALL
  SELECT format('column app.exception_rule.cleared_by %s', COALESCE((
           SELECT format('%s notnull=%s', format_type(a.atttypid, a.atttypmod), a.attnotnull)
             FROM pg_attribute a
            WHERE a.attrelid = 'app.exception_rule'::regclass AND a.attname = 'cleared_by'
              AND NOT a.attisdropped), 'absent'))
) facts
ORDER BY line;
