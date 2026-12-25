#!/usr/bin/env node
// Each rule gets a text it must refuse and a near miss it must pass.
// Fixtures live in a temp folder, and refused words are built from parts,
// so this file passes its own check.

import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';

const SCRIPT = join(fileURLToPath(new URL('.', import.meta.url)), 'check-comment-style.mjs');
const SLASH = '/';
const C = SLASH + SLASH; // a real line comment marker, kept out of literal form

const CASES = [
  {
    name: 'the-old-with-modifier',
    file: 'modifier.go',
    content: `${C} the ${'old'} instant-formatter ${'behaviour'} double-escaped every value\nfunc f() {}\n`,
    expectRule: 'change-narration',
    expectFail: true,
  },
  {
    name: 'the-old-unrelated-noun',
    file: 'unrelated-noun.go',
    content: `${C} the old depot still owns every fitment created before the move\nfunc f() {}\n`,
    expectFail: false,
  },
  {
    name: 'is-what-made-clause',
    file: 'retrospective.go',
    content: `${C} this ${'is what'} ${'made'} the same button exist five times in the tree\nfunc f() {}\n`,
    expectRule: 'change-narration',
    expectFail: true,
  },
  {
    name: 'is-what-makes-present-tense',
    file: 'present-tense.go',
    content: `${C} this is what makes a pooled connection unsafe across tenants\nfunc f() {}\n`,
    expectFail: false,
  },
  {
    name: 'plan-step-reference',
    file: 'planstep.go',
    content: `${C} ${'Task'} ${'4'} covers the retry budget for this handler\nfunc f() {}\n`,
    expectRule: 'plan-step-reference',
    expectFail: true,
  },
  {
    name: 'lowercase-task-is-domain-vocabulary',
    file: 'scheduled-task.go',
    content: `${C} a background task retries the outbox on the configured interval\nfunc f() {}\n`,
    expectFail: false,
  },
  {
    name: 'plan-step-reference-plural',
    file: 'planstep-plural.go',
    content: `${C} ${'Tasks'} ${'4'} and 5 share the retry budget for this handler\nfunc f() {}\n`,
    expectRule: 'plan-step-reference',
    expectFail: true,
  },
  {
    name: 'plan-step-reference-suffixed',
    file: 'planstep-suffixed.go',
    content: `${C} ${'Task'} ${'4b'} covers the retry budget for this handler\nfunc f() {}\n`,
    expectRule: 'plan-step-reference',
    expectFail: true,
  },
  {
    name: 'lowercase-plural-tasks-is-domain-vocabulary',
    file: 'scheduled-tasks.go',
    content: `${C} the scheduler runs inspection tasks 2 at a time per tenant\nfunc f() {}\n`,
    expectFail: false,
  },
  {
    // Every alternative must sit inside the group the trailing \b closes; one
    // placed outside it loses its own boundary check and can match a prefix
    // of a longer word.
    name: 'trailing-boundary-not-lost-for-earlier-alternatives',
    file: 'versioning.go',
    content: `${C} the new ${'versioning'} scheme adds a monotonic column\nfunc f() {}\n`,
    expectFail: false,
  },
  {
    name: 'before-this-file-clause',
    file: 'beforethis.go',
    content: `${C} ${'before'} ${'this'} ${'file'}, retries had no ceiling at all\nfunc f() {}\n`,
    expectRule: 'change-narration',
    expectFail: true,
  },
  {
    name: 'before-this-noun-not-in-list',
    file: 'beforethisinsert.go',
    content: `${C} the row must exist before this insert runs\nfunc f() {}\n`,
    expectFail: false,
  },
  {
    name: 'bicepparam-is-checked',
    file: 'prod.bicepparam',
    content: `using './app.bicep'\n${C} the ${'old'} ${'version'} pinned this value\nparam env = 'prod'\n`,
    expectRule: 'change-narration',
    expectFail: true,
  },
  {
    // A URL in a param value reads as a line comment; its text must not trip a rule.
    name: 'bicepparam-url-value-is-clean',
    file: 'clean.bicepparam',
    content: `using './app.bicep'\nparam authIssuer = 'https:${C}login.example.test/v2.0'\n`,
    expectFail: false,
  },
  {
    name: 'dockerfile-suffix-is-checked',
    file: 'bicep.Dockerfile',
    content: `FROM scratch\n# ${'Task'} ${'4'} pins this image\n`,
    expectRule: 'plan-step-reference',
    expectFail: true,
  },
  {
    name: 'dockerfile-suffix-clean-comment',
    file: 'clean.Dockerfile',
    content: `# Renovate cannot see this ADD (TYRE-304)\nFROM scratch\n`,
    expectFail: false,
  },
  {
    // A git hook has no extension, so it is known by its directory (TYRE-482).
    name: 'git-hook-is-checked',
    file: '.githooks/pre-commit',
    content: `#!/bin/sh\n# ${'Task'} ${'4'} refuses the push\nexit 0\n`,
    expectRule: 'plan-step-reference',
    expectFail: true,
  },
  {
    name: 'git-hook-clean-comment',
    file: '.githooks/pre-commit',
    content: `#!/bin/sh\n# Git hands the hook each target after resolving the command (TYRE-473)\nexit 0\n`,
    expectFail: false,
  },
  {
    name: 'no-longer-is-present-tense',
    file: 'no-longer.go',
    content: `${C} a tenant deleted before its visit is no longer listed\nfunc f() {}\n`,
    expectFail: false,
  },
  {
    name: 'todo-without-ticket',
    file: 'todo.go',
    content: `${C} ${'TODO'}: retry\nfunc f() {}\n`,
    expectRule: 'untracked-todo',
    expectFail: true,
  },
  {
    name: 'todo-with-ticket',
    file: 'todo-ticket.go',
    content: `${C} ${'TODO'} TYRE-1: retry\nfunc f() {}\n`,
    expectFail: false,
  },
  {
    name: 'em-dash-in-a-string',
    file: 'dash.ts',
    content: `const a = "one ${String.fromCharCode(0x2014)} two";\n`,
    expectRule: 'em-dash',
    expectFail: true,
  },
  {
    name: 'url-string-then-comment',
    file: 'url.ts',
    content: `const u = "http:${C}example.test"; ${C} ${'previously'} slow\n`,
    expectRule: 'change-narration',
    expectFail: true,
  },
  {
    name: 'sql-backslash-ends-no-string',
    file: 'path.sql',
    content: `SELECT 'C:\\'; -- ${'previously'} slow\n`,
    expectRule: 'change-narration',
    expectFail: true,
  },
  {
    name: 'ticket-before-todo',
    file: 'todo-before.go',
    content: `${C} TYRE-12 ${'TODO'}: retry\nfunc f() {}\n`,
    expectFail: false,
  },
  {
    name: 'lone-em-dash-glyph',
    file: 'glyph.ts',
    content: `const a = "${String.fromCharCode(0x2014)}";\n`,
    expectFail: false,
  },
];


const many = (n) => Array(n).fill('word').join(' ');

const TOUCHED = [
  ['a.go', `${C} Readings are write-once (${'FR-INS'}-012)`, 'id-in-comment'],
  ['b.sql', `-- ${'U2'}80: every deploy migrates first`, 'id-in-comment'],
  ['c.ts', `{/* ${'D'}7: refuses out loud */}`, 'id-in-comment'],
  ['d.go', `${C} raises '${'FR-EXC'}-020' when the rig has no spare`, null],
  ['e.go', `${C} dates are ISO-8601, text is UTF-8`, null],
  ['f.go', `${C} ${'TODO'} TYRE-1: retry`, null],
  ['g.go', `${C} ${many(25)}\n${C} ${many(20)}`, 'long-comment'],
  ['h.go', `${C} ${many(25)}\nfunc f() {}\n${C} ${many(20)}`, null],
  ['i.ts', `const a = "https:${C}example.test/browse/${'TYRE'}-1"`, null],
  ['j.sh', `#!/usr/bin/env bash\n# ${many(39)}`, null],
  ['k.sh', `#!/usr/bin/env bash\n# ${many(41)}`, 'long-comment'],
  ['l.tsx', `<input accept="image/*" />\n<p>${many(45)}</p>`, null],
  ['m.go', `${C} TYRE-12 ${'TODO'}: retry`, null],
  ['n.go', `${C} ${'TODO'} TYRE-1: retry, as ${'FR-INS'}-012 asks`, 'id-in-comment'],
  ['o.go', `${C} amounts round 2 decimals, then Q4 totals`, null],
];

const dir = mkdtempSync(join(tmpdir(), 'comment-style-'));
let failures = 0;

try {
  for (const c of CASES) {
    const path = join(dir, c.file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, c.content);
    let stderr = '';
    let failed = false;
    try {
      execFileSync('node', [SCRIPT, path], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      failed = true;
      stderr = String(err.stderr ?? '');
    }
    if (failed !== c.expectFail) {
      failures++;
      console.error(
        `${c.name}: expected ${c.expectFail ? 'a finding' : 'no finding'}, got ${failed ? 'a finding' : 'none'}`
      );
      continue;
    }
    if (c.expectFail && c.expectRule && !stderr.includes(`[${c.expectRule}]`)) {
      failures++;
      console.error(`${c.name}: expected rule '${c.expectRule}' in output, got: ${stderr.trim()}`);
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

// A comment the branch touched: --since judges only comments on added lines,
// and --list prints them for the review.
const fail = (text) => {
  failures++;
  console.error(text);
};
const repo = mkdtempSync(join(tmpdir(), 'comment-style-since-'));
const run = (...args) => spawnSync('node', [SCRIPT, ...args], { cwd: repo, encoding: 'utf8' });
const git = (...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'core.autocrlf=false', ...args], { cwd: repo, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
};
const put = (file, text) => {
  mkdirSync(dirname(join(repo, file)), { recursive: true });
  writeFileSync(join(repo, file), text + '\n');
};
let checked = 0;
const expect = (name, r, rule) => {
  checked++;
  const ok = rule ? r.status === 1 && r.stderr.includes(`[${rule}]`) : r.status === 0;
  if (!ok) fail(`${name}: expected ${rule ?? 'a pass'}, got exit ${r.status} ${r.stderr.trim()}`);
};

try {
  git('init', '-q');
  put('base.go', `${C} An older comment (${'TYRE'}-1).\nfunc f() {}\n\nfunc g() {}`);
  git('add', 'base.go');
  git('commit', '-qm', 'base');
  for (const [file, text, rule] of TOUCHED) {
    put(`new/${file}`, text);
    expect(`touched ${file}`, run('--since', 'HEAD', `new/${file}`), rule);
  }
  put('base.go', `${C} An older comment (${'TYRE'}-1).\nfunc f() {}\n\nfunc g() { f() }`);
  expect('an untouched comment', run('--since', 'HEAD', 'base.go'), null);
  put('base.go', `${C} An older comment (${'TYRE'}-1).\n${C} One more line.\nfunc f() {}`);
  expect('a line added to an old comment', run('--since', 'HEAD', 'base.go'), 'id-in-comment');
  const listed = run('--since', 'HEAD', '--list', 'base.go');
  checked++;
  if (listed.status !== 0 || !listed.stdout.includes('base.go:1: An older comment')) fail(`--list: got exit ${listed.status} ${listed.stdout}`);
  const missing = run('--since', 'no-such-ref');
  checked++;
  if (missing.status !== 1 || !missing.stderr.includes('cannot compare with no-such-ref') || missing.stderr.includes('    at ')) {
    fail(`a missing ref: got exit ${missing.status} ${missing.stderr}`);
  }
  mkdirSync(join(repo, 'sub'), { recursive: true });
  put('sub/s.go', 'func s() {}');
  git('add', 'sub/s.go');
  git('commit', '-qm', 'sub');
  put('sub/s.go', `${C} A new rule (${'FR-INS'}-012)\nfunc s() {}`);
  const sub = spawnSync('node', [SCRIPT, '--since', 'HEAD', 's.go'], { cwd: join(repo, 'sub'), encoding: 'utf8' });
  expect('a tracked file named from a subfolder', sub, 'id-in-comment');
} finally {
  rmSync(repo, { recursive: true, force: true });
}

if (failures) {
  console.error(`\n${failures} comment-style case(s) failed.`);
  process.exit(1);
}
console.log(`${CASES.length + checked} comment-style cases passed.`);
