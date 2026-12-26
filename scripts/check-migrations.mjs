#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const SKIPPED = /--[^\n]*|\b[eE]'(?:[^'\\]|\\[\s\S]|'')*'|'(?:[^']|'')*'|"(?:[^"]|"")*"/y;
const DOLLAR = /(?<![\w$])\$([A-Za-z_]\w*)?\$/y;
const ENDS = /^(COMMIT|END|ROLLBACK|ABORT|VACUUM)\b/i;
const ENDS_IN_A_BLOCK = /(?:^|;|\b(?:BEGIN|THEN|ELSE|LOOP)\b)\s*(COMMIT|ROLLBACK)\b/i;

const NAME = /^\d{6}_[a-z0-9_]+\.up\.sql$/;

function commentEnd(sql, start) {
  let depth = 0;
  for (const mark of sql.slice(start).matchAll(/\/\*|\*\//g)) {
    depth += mark[0] === '/*' ? 1 : -1;
    if (depth === 0) return start + mark.index + 2;
  }
  return sql.length;
}

function read(sql) {
  let code = '';
  const bodies = [];
  let at = 0;
  const match = (pattern) => {
    pattern.lastIndex = at;
    return pattern.exec(sql);
  };
  while (at < sql.length) {
    let end = at;
    const tag = match(DOLLAR);
    if (sql.startsWith('/*', at)) {
      end = commentEnd(sql, at);
    } else if (tag) {
      const close = sql.indexOf(tag[0], at + tag[0].length);
      end = close === -1 ? sql.length : close + tag[0].length;
      bodies.push({ at, text: sql.slice(at + tag[0].length, close === -1 ? sql.length : close) });
    } else {
      end += match(SKIPPED)?.[0].length ?? 0;
    }
    if (end > at) {
      code += sql.slice(at, end).replace(/[^\n]/g, ' ');
      at = end;
    } else {
      code += sql[at];
      at += 1;
    }
  }
  return { code, bodies };
}

function refusals(sql) {
  const { code, bodies } = read(sql);
  const found = [];
  let start = 0;
  let atomicBody = false;
  for (const piece of code.split(';')) {
    const first = start + piece.length - piece.trimStart().length;
    const end = start + piece.length;
    start = end + 1;
    const text = piece.trim();
    const refuse = (word) => found.push({ line: sql.slice(0, first).split('\n').length, word: word.toUpperCase() });
    if (atomicBody && /^END\b/i.test(text)) {
      atomicBody = false;
      continue;
    }
    if (/\bBEGIN\s+ATOMIC\b/i.test(text)) atomicBody = true;
    const word = ENDS.exec(text)?.[1] ?? /\bCONCURRENTLY\b/i.exec(text)?.[0];
    if (word) refuse(word);
    if (/^DO\b/i.test(text)) {
      const own = bodies.filter((b) => b.at >= first && b.at < end);
      if (own.length === 0) refuse('DO without $$');
      for (const body of own) {
        const inside = ENDS_IN_A_BLOCK.exec(read(body.text).code);
        if (inside) refuse(inside[1]);
      }
    }
  }
  return found;
}

if (process.argv.includes('--self-test')) {
  const cases = [
    ['CREATE TABLE a (x int);\nCOMMIT;\nCREATE TABLE b (x int);', '2 COMMIT'],
    ['begin; select 1; commit', '1 COMMIT'],
    ['SELECT 1;\n\nROLLBACK;', '3 ROLLBACK'],
    ['BEGIN; SELECT 1; END;', '1 END'],
    ['ABORT;', '1 ABORT'],
    ['VACUUM (ANALYZE) app.tyre;', '1 VACUUM'],
    ['-- why\n/* a /* b */ c */ VACUUM app.tyre;', '2 VACUUM'],
    ['CREATE INDEX CONCURRENTLY i ON a (x);', '1 CONCURRENTLY'],
    ['DROP INDEX\n  CONCURRENTLY i;', '1 CONCURRENTLY'],
    ["SELECT 'it''s; fine';\nCOMMIT;", '2 COMMIT'],
    ["SELECT E'it\\'s; fine';\nCOMMIT;", '2 COMMIT'],
    ['SELECT $a$ $$ ; $a$;\nCOMMIT;', '2 COMMIT'],
    ['SELECT 1;\nDO $$ BEGIN DELETE FROM a; COMMIT; END $$;', '2 COMMIT'],
    ['DO LANGUAGE plpgsql $x$ BEGIN IF true THEN ROLLBACK; END IF; END $x$;', '1 ROLLBACK'],
    ["SELECT 1;\nDO 'BEGIN CREATE TABLE a (x int); COMMIT; END';", '2 DO WITHOUT $$'],
    ["DO LANGUAGE plpgsql E'BEGIN COMMIT; END';", '1 DO WITHOUT $$'],
    ['CREATE FUNCTION f() RETURNS int BEGIN ATOMIC SELECT 1; END;\nEND;', '2 END'],
    ['-- COMMIT;\n/* ROLLBACK; */ SELECT 1;'],
    ["DO LANGUAGE 'plpgsql' $$ BEGIN PERFORM 1; END $$;"],
    ["COMMENT ON TABLE a IS 'made CONCURRENTLY; COMMIT; VACUUM';"],
    ['ALTER TABLE a ADD COLUMN "commit" text; SELECT "vacuum" FROM a;'],
    ['CREATE TEMP TABLE t (x int) ON COMMIT DROP;'],
    ['CREATE TABLE committed (x int); SELECT commit_at, rollback FROM a;'],
    ['CREATE PROCEDURE p() LANGUAGE plpgsql AS $$ BEGIN COMMIT; END $$;'],
    ["DO $$ BEGIN RAISE NOTICE 'x; COMMIT'; -- ; COMMIT\n END $$;"],
    ['CREATE FUNCTION f() RETURNS int BEGIN ATOMIC SELECT 1; END;'],
  ];
  const wrong = cases.filter(([sql, want = '']) => refusals(sql).map((r) => `${r.line} ${r.word}`).join(', ') !== want);
  if (wrong.length > 0) {
    console.error(`migration statements self-test: wrong answer for\n${wrong.map(([sql]) => sql).join('\n')}`);
    process.exit(1);
  }
  const names = {
    '000082_a_1.up.sql': true,
    '000082_a.up.SQL': false,
    '000082_a.UP.sql': false,
    '000082_a.up.sql.bak': false,
    '82_a.up.sql': false,
    '000082_A.up.sql': false,
    '000082_a.down.sql': false,
    'README.md': false,
  };
  const misread = Object.keys(names).filter((name) => NAME.test(name) !== names[name]);
  if (misread.length > 0) {
    console.error(`migration names self-test: wrong answer for ${misread.join(', ')}`);
    process.exit(1);
  }
  const clean = cases.filter((c) => c.length === 1).length;
  console.log(`migration statements self-test: ${cases.length - clean} planted cases refused, ${clean} clean ones pass`);
  process.exit(0);
}

const FOLDER = 'db/migrations/';
const LIST = 'db/migrations.sum';
const LINE = /^([0-9a-f]{40})  (\S+?)(?:  replaces ([0-9a-f]{40}))?$/;
const RUNBOOK = 'docs/runbooks/environment-release.md, When a migrate fails';

function stop(message, code = 1) {
  console.error(message);
  process.exit(code);
}

const git = (args, options) => spawnSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 26, ...options });

const top = git(['rev-parse', '--show-toplevel']).stdout?.trim() || stop('this is not a git checkout');
const listPath = join(top, LIST);
const numberOf = (name) => Number(/^\d+/.exec(name)?.[0]);

function readTree(ref) {
  const run = git(['ls-tree', '-z', ref, '--', FOLDER], { cwd: top });
  if (run.status !== 0) return null;
  const entries = run.stdout.split('\0').filter((entry) => entry.endsWith('.up.sql'));
  return new Map(entries.map((entry) => [entry.split('\t')[1].slice(FOLDER.length), entry.split(/\s/)[2]]));
}

function needTree(ref) {
  const tree = readTree(ref) ?? stop(`cannot read the migrations of ${ref}. Fetch it: git fetch origin`);
  return tree.size > 0 ? tree : stop(`${ref} holds no migration, so nothing can be compared with it`);
}

function readFolder() {
  const entries = readdirSync(join(top, FOLDER));
  const misnamed = entries.filter((f) => !NAME.test(f));
  if (misnamed.length > 0) {
    stop(`${misnamed.map((f) => FOLDER + f).join('\n')}
A migration is named NNNNNN_short_name.up.sql, in small letters, and the folder holds nothing else.`);
  }
  if (entries.length === 0) stop('no up migration in db/migrations');
  const names = entries.sort();
  const run = git(['hash-object', '--stdin-paths'], { cwd: top, input: names.map((f) => `${FOLDER}${f}\n`).join('') });
  if (run.status !== 0) stop(`git cannot hash the migrations: ${run.stderr}`);
  const ids = run.stdout.trim().split(/\s+/);
  return new Map(names.map((f, i) => [f, ids[i]]));
}

function crlfProblems() {
  const run = git(['ls-files', '--eol', '-z', '--', FOLDER], { cwd: top });
  if (run.status !== 0) stop(`git cannot list the migrations: ${run.stderr}`);
  const committed = run.stdout.split('\0').filter((entry) => /^i\/(crlf|mixed)/.test(entry));
  return committed.map((entry) => `${entry.split('\t')[1]} is in git with Windows line endings. Run git add --renormalize ${FOLDER}`);
}

function readMarks(ref) {
  const lines = git(['show', `${ref}:${LIST}`]).stdout.split(/\r?\n/).map((text) => LINE.exec(text));
  return new Map(lines.filter(Boolean).map(([, , name, replaces]) => [name, replaces]));
}

function readList() {
  if (!existsSync(listPath)) return [];
  const lines = readFileSync(listPath, 'utf8').split(/\r?\n/).filter(Boolean);
  return lines.map((text) => {
    const [, id, name, replaces] = LINE.exec(text) ?? stop(`${LIST}: cannot read the line "${text}"
After a merge, keep the lines of both sides, take out git's markers, and run make fmt. A new migration of yours takes the next free number first.`);
    return { id, name, replaces };
  });
}

function writeList(lines) {
  const sorted = lines.toSorted((a, b) => (a.name < b.name ? -1 : 1));
  const text = sorted.map(({ id, name, replaces }) => `${id}  ${name}${replaces ? `  replaces ${replaces}` : ''}\n`);
  writeFileSync(listPath, text.join(''));
}

function write() {
  const files = readFolder();
  const merged = readTree('origin/develop');
  const old = readList();
  const names = new Set([...files.keys(), ...old.map((line) => line.name)]);
  const lines = [...names].flatMap((name) => {
    const listed = old.filter((line) => line.name === name);
    if (!merged && listed.length > 0) return listed;
    const id = files.get(name);
    const mergedId = merged?.get(name);
    if (!mergedId) return id ? [{ id, name }] : [];
    const mine = listed.find((line) => line.replaces === mergedId);
    if (mine) return [{ ...mine, id: id ?? mine.id }];
    return [listed.find((line) => line.id === mergedId) ?? listed[0] ?? { id: mergedId, name }];
  });
  writeList(lines);
}

function replace(number) {
  const files = readFolder();
  const merged = [...needTree('origin/develop')];
  const [name, id] = merged.find(([f]) => numberOf(f) === number)
    ?? stop(`develop holds no migration ${number}, so there is none to replace. A migration of your own branch may just change.`);
  if (needTree('origin/main').has(name)) stop(`${FOLDER}${name} is on main, so production has run it. Write a new migration.`);
  if (!files.has(name)) stop(`${FOLDER}${name} is not here. Put it back, and correct it under the same name.`);
  writeList([...readList().filter((line) => line.name !== name), { id: files.get(name), name, replaces: id }]);
  const above = merged.map(([f]) => numberOf(f)).filter((n) => n > number);
  console.log(`Staging must have failed on ${number} itself, and no check can see that. If staging has run it, take this back and write a new migration.
Merged above it: ${above.join(', ') || 'none'}.
Correct ${FOLDER}${name} in place, then run make fmt.`);
}

function listProblems(files, lines) {
  const problems = [];
  const listed = new Set(lines.map((line) => line.name));
  const names = [...files.keys()];
  for (const name of names) if (!listed.has(name)) problems.push(`${FOLDER}${name} is not in ${LIST}. Run make fmt`);
  names.forEach((name, i) => {
    if (i > 0 && numberOf(name) === numberOf(names[i - 1])) problems.push(`${FOLDER}${name} has the number of ${names[i - 1]}. Give yours the next free number`);
  });
  lines.forEach(({ id, name, replaces }, i) => {
    if (i > 0 && name <= lines[i - 1].name) problems.push(`${LIST}: ${name} is there twice or out of order. Run make fmt`);
    if (!files.has(name)) problems.push(`${LIST} names ${name}, which is not in ${FOLDER}. Put a merged one back. If it was your own, run make fmt`);
    else if (files.get(name) !== id) problems.push(`${FOLDER}${name} is not what ${LIST} says. Put a merged one back, and write a new migration. If it is your own, run make fmt`);
    else if (replaces === id) problems.push(`${LIST} says that ${name} is replaced, and it has not changed. Correct it, or take the mark out`);
  });
  return problems;
}

function baseProblems(files, lines, base) {
  const merged = needTree(base);
  const marks = new Map(lines.map((line) => [line.name, line.replaces]));
  const baseMarks = readMarks(base);
  const highest = Math.max(...[...merged.keys()].map(numberOf));
  const problems = [];
  const replaced = [];
  for (const [name, id] of merged) {
    if (!files.has(name)) problems.push(`${FOLDER}${name} is merged, and is not here. Put it back, or take in the branch you merge into`);
    else if (files.get(name) === id) {
      if (![undefined, id, baseMarks.get(name)].includes(marks.get(name))) problems.push(`${LIST} says that ${name} is replaced, and it is as it merged. Take the mark out`);
    } else if (marks.get(name) === id) replaced.push(name);
    else problems.push(`${FOLDER}${name} changed after it merged. Put it back, and write a new migration. If it failed on staging: ${RUNBOOK}`);
  }
  if (replaced.length > 1) problems.push(`${replaced.join(' and ')} are both replaced. Only one can have failed, and those below it have run`);
  const main = replaced.length > 0 ? needTree('origin/main') : new Map();
  for (const name of replaced) if (main.has(name)) problems.push(`${FOLDER}${name} is on main, so production has run it. Put it back, and write a new migration`);
  for (const name of files.keys()) {
    if (merged.has(name)) continue;
    if (marks.get(name) && !needTree('origin/develop').has(name)) problems.push(`${LIST} says that ${name} is replaced, and develop does not have it. Run make fmt`);
    if (numberOf(name) <= highest) problems.push(`${FOLDER}${name} is numbered at or below ${highest}, the highest that is merged, so staging would never run it. Give it the next free number`);
  }
  return problems;
}

function check(base) {
  const files = readFolder();
  const ending = [...files.keys()].flatMap((f) =>
    refusals(readFileSync(join(top, FOLDER, f), 'utf8')).map(({ line, word }) => `${FOLDER}${f}:${line}: ${word}`),
  );
  if (ending.length > 0) {
    ending.push('A migration runs whole or not at all, so it holds no COMMIT, ROLLBACK, VACUUM or CONCURRENTLY. Quote the body of a DO with $$, so that it can be read here.');
  }
  const lines = readList();
  const problems = [...ending, ...crlfProblems(), ...listProblems(files, lines), ...(base ? baseProblems(files, lines, base) : [])];
  if (problems.length > 0) stop(problems.join('\n'));
  console.log(`migrations: ${files.size} files match ${LIST}${base ? ` and follow ${base}` : ''}, and none ends its own transaction`);
}

const [command, value, ...rest] = process.argv.slice(2);
if (command === undefined) check();
else if (command === '--write' && value === undefined) write();
else if (command === '--replace' && /^\d+$/.test(value) && rest.length === 0) replace(Number(value));
// GitHub gives a branch's first push a commit of zeros as the one before it.
else if (command === '--base' && value && rest.length === 0) check(/^0+$/.test(value) ? 'origin/main' : value);
else stop('usage: check-migrations.mjs [--self-test | --write | --replace NUMBER | --base REF]', 2);
