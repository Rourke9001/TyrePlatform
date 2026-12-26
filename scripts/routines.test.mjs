#!/usr/bin/env node

import { MIGRATIONS, Refused, ROUTINES, check, checkShape, headOf, migration, readRoutines, withoutComments } from './routines.mjs';

const files = readRoutines(ROUTINES);
const head = headOf(MIGRATIONS);
let failed = 0;
function expect(label, passed, said) {
  console.log(passed ? `ok: ${label}` : `FAIL: ${label}: ${said}`);
  if (!passed) failed++;
}
function refused(label, wanted, run) {
  try {
    expect(label, false, `not refused: ${JSON.stringify(run())}`);
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    expect(label, error.message.includes(wanted), error.message);
  }
}
function edited(name, from, to) {
  const text = files[name].replace(from, () => to);
  if (text === files[name]) throw new Error(`${name} does not hold ${from}`);
  return { [name]: text };
}

for (const [label, sql, want] of [
  ['a line comment goes, and its line with it', 'SELECT 1; -- one\n  -- two\n  SELECT 2;', 'SELECT 1;\n  SELECT 2;'],
  ['a nested block comment goes', 'SELECT /* a /* b */ c */ 1;', 'SELECT 1;'],
  ['a comment inside a body goes', 'AS $f$\n-- one\nBEGIN\nEND $f$;', 'AS $f$\nBEGIN\nEND $f$;'],
  ['two dashes in a string stay', "SELECT '--1', E'\\'--2', \"--3\";", "SELECT '--1', E'\\'--2', \"--3\";"],
  ['a string quoted by dollars inside a body stays', 'AS $f$ x := $q$ -- kept $q$; $f$;', 'AS $f$ x := $q$ -- kept $q$; $f$;'],
  ['a parameter by number is not a quote', 'SELECT $1 -- one\n, $2;', 'SELECT $1\n, $2;'],
])
  expect(label, withoutComments(sql) === want, withoutComments(sql));

const shape = (body) => () => checkShape('one', body);
refused('a file that makes another routine is refused', 'start it with', shape('CREATE OR REPLACE VIEW app.two AS SELECT 1;'));
refused('a file that makes two routines is refused', 'is not an owner', shape('CREATE OR REPLACE VIEW app.one AS SELECT 1; CREATE OR REPLACE VIEW app.two AS SELECT 1;'));
refused('a file that changes a table is refused', 'is not an owner', shape('CREATE OR REPLACE VIEW app.one AS SELECT 1; ALTER TABLE app.tyre DROP COLUMN state;'));

const comment = edited('tyre_for_code', 'AS $function$', 'AS $function$ -- Only a comment.\n\n');
expect('a comment or a space alone is no difference', check({ ...files, ...comment }, head).length === 0, 'it was one');

const { wear_rate_mm_per_month: _wear, ...others } = files;
const problems = check(
  {
    ...others,
    planted_only_here: 'CREATE OR REPLACE FUNCTION app.planted_only_here() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;',
    ...edited('tenant_today', /AT TIME ZONE/i, 'AT  TIME ZONE /* spaced */'),
    ...edited('end_trip', 'BEGIN', 'BEGIN PERFORM 1;'),
    ...edited('start_trip', ' SECURITY DEFINER\n', ''),
    ...edited('fit_tyre', " SET search_path TO 'app', 'pg_temp'\n", ''),
    ...edited('config_for', /\n STABLE\b/, '\n VOLATILE'),
    ...edited('submit_inspection', /REVOKE [^;]*;/, ''),
    ...edited('void_inspection', /GRANT [^;]*;/, ''),
    ...edited('refresh_governing_tread', /$/, '\nGRANT EXECUTE ON FUNCTION app.refresh_governing_tread TO app_rw;'),
    ...edited('v_exception', ' WITH (security_invoker = true)', ''),
    ...edited('v_unit_coverage', /GRANT [^;]*;/, ''),
    ...edited('v_inspection_timing', /COMMENT ON [\s\S]*/, ''),
    ...edited('active_tenant_ids', /GRANT [^;]*;/, 'GRANT EXECUTE ON FUNCTION app.active_tenant_ids TO nobody_at_all;'),
  },
  head,
);
for (const [label, wanted] of [
  ['a routine with no file', 'app.wear_rate_mm_per_month has no file'],
  ['a file with no routine', 'planted_only_here.sql has no routine'],
  ['a changed body', 'end_trip.sql differs, definition'],
  ['a lost SECURITY DEFINER', 'start_trip.sql differs, definition'],
  ['a lost search_path', 'fit_tyre.sql differs, definition'],
  ['a changed volatility', 'config_for.sql differs, definition'],
  ['a lost REVOKE', 'submit_inspection.sql differs, grants'],
  ['a lost GRANT', 'void_inspection.sql differs, grants'],
  ['a wider grant', 'refresh_governing_tread.sql differs, grants'],
  ['a view that lost security_invoker', 'v_exception.sql differs, options'],
  ['a lost grant on a view', 'v_unit_coverage.sql differs, grants'],
  ['a lost COMMENT ON', 'v_inspection_timing.sql differs, comment'],
  ['a file that does not run', 'active_tenant_ids.sql does not run'],
])
  expect(`the check names ${label}`, problems.some((p) => p.includes(wanted)), `\n${problems.join('\n')}`);
expect('the check names nothing else', problems.length === 13, `\n${problems.join('\n')}`);
const owner = check({ ...files, ...edited('start_trip', /ALTER FUNCTION [^;]*;/, '') }, head);
expect('the check names a lost owner', owner.some((p) => p.includes('start_trip.sql differs, owner')), owner.join('\n'));

const plan = (change, ...named) => migration({ ...files, ...change }, head, named);
expect('no change gives no migration', plan({}).sql === '', 'it gave one');
const made = plan({
  ...edited('end_trip', 'BEGIN', 'BEGIN -- a note\n  PERFORM 1;'),
  a_planted_view: 'CREATE OR REPLACE VIEW app.a_planted_view WITH (security_invoker = true) AS SELECT app.z_planted() AS one;',
  z_planted: 'CREATE OR REPLACE FUNCTION app.z_planted() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;',
});
expect('a migration holds what changed, each after what it needs', made.names.join() === 'end_trip,z_planted,a_planted_view', made.names.join());
expect('a migration leaves the comments out', !made.sql.includes('--') && made.sql.includes('PERFORM 1;'), made.sql);
expect(
  'a migration keeps the definer, its owner and its grants',
  [' SECURITY DEFINER\n', 'SET search_path', 'OWNER TO app_writer;', 'FROM PUBLIC;', 'TO app_rw;'].every((s) => made.sql.includes(s)),
  made.sql,
);
expect('a routine named by hand is written though it is unchanged', plan({}, 'tenant_today').names.join() === 'tenant_today', 'it was not');
const { tenant_today: _today, ...gone } = files;
expect('a deleted file is named', migration(gone, head).fileless.join() === 'tenant_today', 'it was not');

const byHand = 'Write the DROP';
refused('a new parameter stops', byHand, () => plan(edited('end_trip', /app\.end_trip\(/, 'app.end_trip(p_new int, ')));
refused('a renamed parameter stops', byHand, () => plan(edited('config_for', /p_key/g, 'p_name')));
refused('a new result stops', byHand, () => plan(edited('max_tread_mm', /RETURNS numeric/, 'RETURNS text')));
refused('a view that loses a column stops', byHand, () =>
  plan({ v_inspection_timing: 'CREATE OR REPLACE VIEW app.v_inspection_timing WITH (security_invoker = true) AS SELECT id AS tenant_id FROM app.tenant;' }),
);
refused('a grant that a file only leaves out stops', 'The file does not take this away', () => plan(edited('void_inspection', /GRANT [^;]*;/, '')));
refused('an old database is refused', 'run make db-reset', () => check(files, head + 1));

if (failed) {
  console.error(`${failed} routine case(s) failed`);
  process.exit(1);
}
console.log('all routine cases passed');
