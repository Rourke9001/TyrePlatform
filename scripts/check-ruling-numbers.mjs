#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// Migrations up to this one hold some, and a merged migration never changes.
const LAST_WITH_NUMBERS = 81;
const NUMBER = /(?<![\w])(?<!(?:^|[\s'"`])-)U\d{1,3}(?![\w])/g;
const ENCODED = /[A-Za-z0-9+/]{40,}={0,2}/g;

function numbersIn(line) {
  return line.replace(ENCODED, (text) => ' '.repeat(text.length)).match(NUMBER) ?? [];
}

function check(top) {
  let out;
  try {
    out = execFileSync('git', ['grep', '--untracked', '-I', '-n', '-z', '-E', 'U[0-9]', '--', '.'], {
      cwd: top,
      encoding: 'utf8',
      maxBuffer: 1 << 28,
    });
  } catch (error) {
    if (error.status === 1 && error.stdout === '') return [];
    throw error;
  }
  return out.split('\n').flatMap((hit) => {
    const [file, line, ...text] = hit.split('\0');
    if (!line) return [];
    const migration = /^db\/migrations\/(\d+)_/.exec(file);
    if (migration && Number(migration[1]) <= LAST_WITH_NUMBERS) return [];
    return numbersIn(text.join('')).map((number) => `${file}:${line}: ${number}`);
  });
}

if (process.argv.includes('--self-test')) {
  const planted = `U${12}`;
  const encoded = `${'iVBORw0KGgo'.repeat(4)}+${planted}/${'AAAANSUhEUg'.repeat(4)}`;
  const cases = [
    ['a code comment', 'api/a.go', `// The first wins (${planted}).\n`, 1],
    ['a document', 'docs/a.md', `As ${planted} says, and U${1} and U${345} too.\n`, 3],
    ['a JSON file', 'web/a.json', `{"note":"${planted}"}\n`, 1],
    ['a new migration', 'db/migrations/000082_a.up.sql', `COMMENT ON TABLE app.a IS 'kept (${planted})';\n`, 1],
    ['a merged migration', 'db/migrations/000081_a.up.sql', `-- ${planted}\n`, 0],
    ['a number after a word and a dash', 'docs/c.md', `TYRE-${planted} and ruling -- ${planted}.\n`, 2],
    ['the context flag of git', 'scripts/a.sh', "git diff -U0 HEAD\ngit grep -U3 x\n", 0],
    ['that flag in quotes', 'docs/d.md', "Run `git grep` with `-U0`, '-U3' or \"-U10\".\n", 0],
    ['a code point', 'web/a.ts', "const dash = 'U+0041';\n", 0],
    ['a longer number', 'docs/b.md', 'Bolt U1000 fits, and so does EU12.\n', 0],
    ['an icon in base64', 'web/icon.svg', `<image href="data:image/png;base64,${encoded}"/>\n`, 0],
    ['a UUID', 'db/seeds/a.sql', "SELECT 'C0DEU12A-1111-1111-1111-1111111111U1'::text;\n", 0],
  ];
  const work = mkdtempSync(join(tmpdir(), 'ruling-numbers-'));
  let failed = 0;
  try {
    execFileSync('git', ['init', '-q', work]);
    for (const [, file, text] of cases) {
      mkdirSync(dirname(join(work, file)), { recursive: true });
      writeFileSync(join(work, file), text);
    }
    const found = check(work);
    for (const [label, file, , wanted] of cases) {
      const got = found.filter((f) => f.startsWith(`${file}:`)).length;
      if (got === wanted) continue;
      console.error(`${label}: found ${got}, wanted ${wanted}`);
      failed++;
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  if (failed) process.exit(1);
  console.log(`ruling numbers self-test: ${cases.length} cases passed`);
  process.exit(0);
}

const found = check(root);
if (found.length) {
  console.error(found.join('\n'));
  console.error('These read as the number of an owner ruling, and there are no new ones. Say the rule in plain words.');
  process.exit(1);
}
console.log('no ruling number outside the merged migrations');
