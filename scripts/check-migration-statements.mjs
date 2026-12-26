#!/usr/bin/env node

import { readdirSync, readFileSync } from 'node:fs';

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

const dir = new URL('../db/migrations/', import.meta.url);
const entries = readdirSync(dir);
const files = entries.filter((f) => NAME.test(f));
const misnamed = entries.filter((f) => !NAME.test(f));
if (misnamed.length > 0) {
  console.error(misnamed.map((f) => `db/migrations/${f}`).join('\n'));
  console.error('A migration is named NNNNNN_short_name.up.sql, in small letters, and the folder holds nothing else.');
  process.exit(1);
}
const problems = files.flatMap((f) =>
  refusals(readFileSync(new URL(f, dir), 'utf8')).map(({ line, word }) => `db/migrations/${f}:${line}: ${word}`),
);
if (files.length === 0) problems.push('no up migration in db/migrations');
if (problems.length > 0) {
  console.error(problems.join('\n'));
  console.error('A migration runs whole or not at all, so it holds no COMMIT, ROLLBACK, VACUUM or CONCURRENTLY. Quote the body of a DO with $$, so that it can be read here.');
  process.exit(1);
}
console.log(`migration statements: ${files.length} files, none ends its own transaction`);
