#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { isEntryPoint } from './entry-point.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const ROUTINES = join(root, 'db/routines');
export const MIGRATIONS = join(root, 'db/migrations');

export class Refused extends Error {}
const refuse = (message) => {
  throw new Refused(message);
};

const TOKEN =
  /--[^\n]*|(?<dollar>\$(?:[A-Za-z_]\w*)?\$)|[eE]'(?:\\[\s\S]|''|[^'\\])*'|'(?:''|[^'])*'|"(?:""|[^"])*"|\s+|[A-Za-z_0-9][\w$]*|[\s\S]/y;

function blockCommentEnd(sql, start) {
  let depth = 0;
  for (let i = start; i < sql.length; i++) {
    if (sql.startsWith('/*', i)) {
      depth++;
      i++;
    } else if (sql.startsWith('*/', i)) {
      depth--;
      i++;
      if (depth === 0) return i + 1;
    }
  }
  return sql.length;
}

function* tokens(sql) {
  for (let i = 0; i < sql.length; ) {
    let end;
    let kind;
    if (sql.startsWith('/*', i)) {
      end = blockCommentEnd(sql, i);
      kind = 'comment';
    } else {
      TOKEN.lastIndex = i;
      const m = TOKEN.exec(sql);
      end = TOKEN.lastIndex;
      if (m.groups.dollar) {
        const close = sql.indexOf(m.groups.dollar, end);
        end = close === -1 ? sql.length : close + m.groups.dollar.length;
        yield { kind: 'dollar', text: sql.slice(i, end), tag: m.groups.dollar };
        i = end;
        continue;
      }
      if (m[0].startsWith('--')) kind = 'comment';
      else if (/^\s/.test(m[0])) kind = 'space';
      else if (/^[eE]?'|^"/.test(m[0])) kind = 'literal';
      else kind = 'code';
    }
    yield { kind, text: sql.slice(i, end) };
    i = end;
  }
}

export function statements(sql) {
  const out = [[]];
  for (const token of tokens(sql)) {
    if (token.kind === 'code' && token.text === ';') out.push([]);
    else out.at(-1).push(token);
  }
  return out.filter((list) => list.some((t) => t.kind !== 'space' && t.kind !== 'comment'));
}

function withoutCommentsIn(sql, body) {
  let out = '';
  let gap = '';
  let sawComment = false;
  const closeGap = () => {
    if (sawComment) {
      const breaks = gap.split('\n');
      gap = breaks.length > 1 ? `\n${breaks.at(-1)}` : ' ';
    }
    out += gap;
    gap = '';
    sawComment = false;
  };
  for (const token of tokens(sql)) {
    if (token.kind === 'comment') sawComment = true;
    else if (token.kind === 'space') gap += token.text;
    else {
      closeGap();
      out +=
        body && token.kind === 'dollar'
          ? token.tag + withoutCommentsIn(token.text.slice(token.tag.length, -token.tag.length), false) + token.tag
          : token.text;
    }
  }
  closeGap();
  return out;
}

export const withoutComments = (sql) => withoutCommentsIn(sql, true);

function sameText(sql, body = true) {
  let out = '';
  let gap = false;
  for (const token of tokens(sql)) {
    if (token.kind === 'comment' || token.kind === 'space') gap = true;
    else {
      if (gap) out += ' ';
      gap = false;
      out +=
        body && token.kind === 'dollar'
          ? token.tag + sameText(token.text.slice(token.tag.length, -token.tag.length), false).trim() + token.tag
          : token.text;
    }
  }
  return out.trim();
}

export function checkShape(name, sql) {
  const where = `db/routines/${name}.sql`;
  if (!/^[a-z][a-z0-9_]*$/.test(name)) refuse(`${where}: the name is not a routine's`);
  const [first, ...rest] = statements(sql).map((list) =>
    list
      .map((t) => (t.kind === 'comment' || t.kind === 'space' ? ' ' : t.kind === 'dollar' ? '$$' : t.kind === 'literal' ? "''" : t.text))
      .join('')
      .replace(/\s+/g, ' ')
      .trim(),
  );
  if (!new RegExp(`^CREATE OR REPLACE (FUNCTION|PROCEDURE|VIEW) app\\.${name}\\b`, 'i').test(first ?? ''))
    refuse(`${where}: start it with CREATE OR REPLACE FUNCTION, PROCEDURE or VIEW app.${name}`);
  for (const text of rest)
    if (!new RegExp(`^(ALTER (FUNCTION|PROCEDURE|VIEW)|REVOKE|GRANT|COMMENT ON) .*\\bapp\\.${name}\\b`, 'i').test(text))
      refuse(`${where}: "${text.slice(0, 60)}" is not an owner, a grant or a COMMENT ON of app.${name}`);
}

export function readRoutines(dir) {
  const files = {};
  for (const file of readdirSync(dir).sort()) {
    if (!file.endsWith('.sql')) refuse(`db/routines/${file} is not a .sql file`);
    const name = basename(file, '.sql');
    files[name] = readFileSync(join(dir, file), 'utf8').replace(/\r\n/g, '\n');
    checkShape(name, files[name]);
  }
  return files;
}

export function headOf(dir) {
  const numbers = readdirSync(dir)
    .map((f) => /^(\d+)_.*\.up\.sql$/.exec(f)?.[1])
    .filter(Boolean)
    .map(Number);
  if (!numbers.length) refuse(`no migration in ${dir}`);
  return Math.max(...numbers);
}

const SETUP = `
\\set ON_ERROR_STOP 1
SET client_min_messages = warning;
BEGIN;
SET LOCAL search_path = pg_catalog;

CREATE TEMP VIEW live AS
SELECT p.proname::text AS name, p.oid::regprocedure::text AS signature,
       pg_get_functiondef(p.oid) AS definition, p.proowner AS owner,
       COALESCE(p.proacl, acldefault('f', p.proowner)) AS acl,
       'pg_proc'::regclass AS class, p.oid, NULL::jsonb AS options, NULL::jsonb AS columns
  FROM pg_proc p WHERE p.pronamespace = 'app'::regnamespace
UNION ALL
SELECT c.relname::text, c.oid::regclass::text,
       pg_get_viewdef(c.oid, true), c.relowner,
       COALESCE(c.relacl, acldefault('r', c.relowner)),
       'pg_class'::regclass, c.oid, to_jsonb(c.reloptions),
       (SELECT jsonb_agg(jsonb_build_array(a.attname, format_type(a.atttypid, a.atttypmod), a.attacl::text,
                                           col_description(c.oid, a.attnum)) ORDER BY a.attnum)
          FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped)
  FROM pg_class c WHERE c.relnamespace = 'app'::regnamespace AND c.relkind = 'v';

CREATE TEMP TABLE migrator AS
SELECT relowner AS oid FROM pg_class WHERE oid = to_regclass('public.schema_migrations');

CREATE TEMP VIEW snapshot AS
SELECT jsonb_agg(jsonb_build_object(
         'name', l.name, 'signature', l.signature, 'definition', l.definition,
         'options', l.options, 'columns', l.columns,
         'owner', CASE WHEN l.owner = m.oid THEN 'the role that migrates' ELSE pg_get_userbyid(l.owner)::text END,
         'grants', (SELECT jsonb_agg(g.entry ORDER BY g.entry)
                      FROM (SELECT CASE WHEN x.grantee = 0 THEN 'PUBLIC'
                                        WHEN x.grantee = l.owner THEN 'the owner'
                                        ELSE pg_get_userbyid(x.grantee)::text END
                                   || ' ' || x.privilege_type
                                   || CASE WHEN x.is_grantable THEN ' with grant option' ELSE '' END AS entry
                              FROM aclexplode(l.acl) x) g),
         'comment', obj_description(l.oid, l.class::text::name)) ORDER BY l.signature) AS routines
  FROM live l CROSS JOIN migrator m;

CREATE FUNCTION pg_temp.apply_routines(p_files jsonb) RETURNS jsonb LANGUAGE plpgsql AS $apply$
DECLARE
  pending text[] := ARRAY(SELECT jsonb_object_keys(p_files) ORDER BY 1);
  applied text[] := '{}';
  failed jsonb;
  left_over text[];
  routine text;
BEGIN
  LOOP
    failed := '{}';
    left_over := '{}';
    FOREACH routine IN ARRAY pending LOOP
      BEGIN
        EXECUTE p_files ->> routine;
        applied := applied || routine;
      EXCEPTION WHEN OTHERS THEN
        failed := failed || jsonb_build_object(routine, SQLERRM);
        left_over := left_over || routine;
      END;
    END LOOP;
    EXIT WHEN left_over = '{}' OR left_over = pending;
    pending := left_over;
  END LOOP;
  RETURN jsonb_build_object('applied', to_jsonb(applied), 'failed', failed);
END $apply$;

-- Postgres prints a view with a few more column names once it has read its own
-- print of it, so each view is read back before it is compared.
DO $$
DECLARE view record;
BEGIN
  FOR view IN SELECT * FROM live WHERE class = 'pg_class'::regclass LOOP
    EXECUTE format('CREATE OR REPLACE VIEW %s%s AS %s', view.signature,
      (SELECT ' WITH (' || string_agg(o, ', ') || ')' FROM jsonb_array_elements_text(view.options) o), view.definition);
  END LOOP;
END $$;

SELECT jsonb_build_object('version', version, 'dirty', dirty) FROM public.schema_migrations;
SELECT routines FROM snapshot;
`;

// A replaced routine keeps its old owner, grants and comments, so a line
// missing from a file would go unseen without this.
const AS_IF_NEW = `
DO $$ BEGIN EXECUTE format('SET LOCAL ROLE %I', (SELECT pg_get_userbyid(oid) FROM migrator)); END $$;
CREATE FUNCTION app.new_routine() RETURNS int LANGUAGE sql AS 'SELECT 1';
CREATE VIEW app.new_view AS SELECT 1 AS one;
RESET ROLE;
UPDATE pg_proc p SET proowner = n.proowner, proacl = n.proacl
  FROM pg_proc n WHERE n.oid = 'app.new_routine()'::regprocedure AND p.pronamespace = 'app'::regnamespace;
UPDATE pg_class c SET relowner = n.relowner, relacl = n.relacl
  FROM pg_class n WHERE n.oid = 'app.new_view'::regclass
   AND c.relnamespace = 'app'::regnamespace AND c.relkind = 'v';
UPDATE pg_attribute a SET attacl = NULL
  FROM pg_class c WHERE c.oid = a.attrelid AND c.relnamespace = 'app'::regnamespace AND c.relkind = 'v';
DELETE FROM pg_description d USING live l WHERE d.objoid = l.oid AND d.classoid = l.class;
DROP FUNCTION app.new_routine();
DROP VIEW app.new_view;
`;

const quote = (text) => `'${text.replaceAll("'", "''")}'`;

function applied(files, asIfNew) {
  const command = (process.env.PSQL ?? '').split(/\s+/).filter(Boolean);
  if (!command.length) refuse('PSQL is not set: it holds the psql command that reaches the database as a superuser');
  const sql = `${SETUP}${asIfNew ? AS_IF_NEW : ''}
SET LOCAL standard_conforming_strings = on;
DO $$ BEGIN EXECUTE format('SET LOCAL ROLE %I', (SELECT pg_get_userbyid(oid) FROM migrator)); END $$;
SET LOCAL search_path = public;
SELECT pg_temp.apply_routines(${quote(JSON.stringify(files))}::jsonb);
RESET ROLE;
SET LOCAL search_path = pg_catalog;
SELECT routines FROM snapshot;
ROLLBACK;
`;
  const run = spawnSync(command[0], [...command.slice(1), '-X', '-q', '-At'], {
    input: sql,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  });
  if (run.error) refuse(`cannot run ${command[0]}: ${run.error.message}`);
  if (run.status !== 0) refuse(`the database did not answer:\n${run.stderr.trim()}`);
  const lines = run.stdout.split(/\r?\n/).filter(Boolean);
  if (lines.length !== 4) refuse(`the database gave ${lines.length} answers, not 4:\n${run.stderr.trim()}`);
  const [at, before, result, after] = lines.map((line) => JSON.parse(line));
  return { at, before, ...result, after };
}

function byName(snapshot) {
  const out = new Map();
  for (const routine of snapshot) out.set(routine.name, [...(out.get(routine.name) ?? []), routine]);
  return out;
}

const FIELDS = ['definition', 'options', 'columns', 'owner', 'grants', 'comment'];
const comparable = (routine, field) =>
  field === 'definition' ? sameText(routine.definition) : JSON.stringify(routine[field] ?? null);

function differences(have, want) {
  if (want.length > 1) return [`it has ${want.length} versions, with different parameters: ${want.map((r) => r.signature).join(', ')}`];
  return FIELDS.flatMap((field) => {
    const [a, b] = [comparable(have[0], field), comparable(want[0], field)];
    if (a === b) return [];
    let i = 0;
    while (a[i] === b[i]) i++;
    const from = Math.max(0, i - 30);
    return [`${field}: the database has "${a.slice(from, i + 50)}", the file "${b.slice(from, i + 50)}"`];
  });
}

function compare(files, { at, before, failed, after }, head) {
  if (at.dirty || Number(at.version) !== head)
    refuse(`the database is at migration ${at.version}${at.dirty ? ', dirty' : ''}, and the newest is ${head}: run make db-reset`);
  const have = byName(before);
  const want = byName(after);
  return {
    unapplied: Object.entries(failed),
    fileless: [...have.keys()].filter((name) => !(name in files)),
    routineless: Object.keys(files).filter((name) => !have.has(name)),
    different: Object.keys(files)
      .filter((name) => have.has(name) && !(name in failed))
      .map((name) => [name, differences(have.get(name), want.get(name))])
      .filter(([, list]) => list.length),
  };
}

export function check(files, head) {
  const { unapplied, fileless, routineless, different } = compare(files, applied(files, true), head);
  return [
    ...unapplied.map(([name, message]) => `db/routines/${name}.sql does not run: ${message}`),
    ...fileless.map((name) => `app.${name} has no file in db/routines`),
    ...routineless.map((name) => `db/routines/${name}.sql has no routine in the database`),
    ...different.flatMap(([name, list]) => list.map((text) => `db/routines/${name}.sql differs, ${text}`)),
  ];
}

const BY_HAND =
  'CREATE OR REPLACE cannot make this change. Write the DROP, and what depends on it, in a migration by hand, run make db-reset, and run this again for the rest.';

export function migration(files, head, named = []) {
  for (const name of named) if (!(name in files)) refuse(`db/routines/${name}.sql does not exist`);
  const wanted = applied(files, true);
  const { unapplied, fileless, routineless, different } = compare(files, wanted, head);
  if (unapplied.length)
    refuse([...unapplied.map(([name, message]) => `db/routines/${name}.sql: ${message}`), BY_HAND].join('\n'));
  const versions = different.filter(([name]) => byName(wanted.after).get(name).length > 1);
  if (versions.length) refuse([...versions.map(([name, [text]]) => `app.${name}: ${text}`), BY_HAND].join('\n'));
  const names = new Set([...routineless, ...different.map(([name]) => name), ...named]);
  const changed = Object.fromEntries(Object.entries(files).filter(([name]) => names.has(name)));
  const real = applied(changed, false);
  const [got, want] = [byName(real.after), byName(wanted.after)];
  const kept = Object.keys(changed).flatMap((name) =>
    got.has(name) ? differences(got.get(name), want.get(name)).map((text) => `app.${name}, ${text}`) : [`app.${name} was not made`],
  );
  if (kept.length)
    refuse([...kept, 'The file does not take this away. Add the REVOKE, the owner or the COMMENT to the file.'].join('\n'));
  return {
    sql: real.applied.map((name) => `${withoutComments(files[name]).trim()}\n`).join('\n'),
    names: real.applied,
    fileless,
  };
}

function main([command, ...args]) {
  const head = headOf(MIGRATIONS);
  if (command === 'check' && !args.length) {
    const files = readRoutines(ROUTINES);
    const problems = check(files, head);
    if (problems.length) {
      console.error(problems.join('\n'));
      console.error('The file is where a function or view is changed. Edit it, run make db-reset, then make db-migration N=short_name, which writes the migration.');
      return 1;
    }
    console.log(`${Object.keys(files).length} files in db/routines match the database at migration ${head}`);
    return 0;
  }
  if (command === 'migration' && /^[a-z0-9_]+$/.test(args[0] ?? '')) {
    const [name, ...named] = args;
    const { sql, names, fileless } = migration(readRoutines(ROUTINES), head, named);
    if (names.length) {
      const file = `${String(head + 1).padStart(6, '0')}_${name}.up.sql`;
      if (existsSync(join(MIGRATIONS, file))) refuse(`db/migrations/${file} exists`);
      writeFileSync(join(MIGRATIONS, file), sql);
      console.log(`db/migrations/${file} holds ${names.join(', ')}`);
    } else console.log('No file in db/routines differs from the database.');
    for (const gone of fileless) console.log(`app.${gone} has no file. If it goes, add its DROP to the migration by hand.`);
    return 0;
  }
  console.error('usage: PSQL=<psql command> routines.mjs check | migration <short_name> [<routine>...]');
  return 2;
}

if (isEntryPoint(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    console.error(error.message);
    process.exitCode = 1;
  }
}
