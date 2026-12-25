#!/usr/bin/env node
// Usage: check-comment-style.mjs [--since <ref>] [--list] [file ...]
// The whole tree gets RULES. A comment touched since <ref> also gets TOUCHED.
// --list prints those touched comments for a reader to judge.

import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { basename, dirname, extname, relative, resolve } from 'node:path';

const SLASH = new Set(['.go', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.bicep', '.bicepparam']);
const HASH = new Set(['.py', '.sh', '.bash', '.yml', '.yaml', '.toml', '.dockerfile']);
const HASH_NAMES = new Set(['Makefile', 'Dockerfile', '.gitignore', '.gitattributes', '.dockerignore', '.editorconfig', '.npmrc']);

// Built from code points so this file passes its own check.
const EM_DASH = String.fromCharCode(0x2014);
const EN_DASH = String.fromCharCode(0x2013);
const CURLY = String.fromCharCode(0x2018, 0x2019, 0x201c, 0x201d);

const MAX_WORDS = 40;

const RULES = [
  {
    name: 'change-narration',
    re: /\b(previously|used to (be|do|have|use|call|run|return)|the old(?:\s+\S+){0,3}\s+(way|version|code|implementation|behaviou?r)|renamed from|moved here from|refactored (from|out of)|instead of the old|the (new|previous) (version|implementation)|is what (made|caused|allowed|forced)|before this (file|change|commit|pr|fix|refactor|patch|branch))\b/i,
    advice: 'tells the history of the code; git holds that. Say what is true now, or delete the comment',
  },
  {
    name: 'process-residue',
    re: /\b(as discussed|per (the )?review|addressing (review )?feedback|review comment)\b/i,
    advice: 'points at a conversation the reader cannot see',
  },
  {
    name: 'plan-step-reference',
    re: /\bTasks? \d+[a-z]?\b/,
    advice: 'cites a step of a plan nobody else has',
  },
  {
    name: 'untracked-todo',
    re: /\b(TODO|FIXME|HACK|XXX)\b/,
    exempt: (text) => /\bTYRE-\d+/.test(text),
    advice: 'needs its ticket on the same line',
  },
  { name: 'em-dash', line: true, re: new RegExp(`(?<!["'\`])${EM_DASH}|${EM_DASH}(?!["'\`])`), advice: 'em dash; end the sentence or use a comma' },
  { name: 'en-dash-as-dash', line: true, re: new RegExp(`\\s${EN_DASH}\\s`), advice: 'en dash used as a dash; end the sentence or use a comma' },
  { name: 'curly-quotes', line: true, re: new RegExp(`[${CURLY}]`), advice: 'curly quote; use a straight one' },
  {
    name: 'filler-vocabulary',
    re: /\b(delv(e|es|ing)|leverag(e|es|ing)|utili[sz](e|es|ing)|facilitat(e|es|ing)|pivotal|testament|tapestry|showcas(e|es|ing)|in order to|it is (important|worth) (to note|noting)|it should be noted)\b/i,
    advice: 'filler; use the plain word',
  },
];

// A quoted ID is program data, such as the exception code 'FR-EXC-020'.
// An owner ruling has two or three digits and a spec decision one or two, so
// "round 2 decimals" or "Q4" in prose is not an ID.
const ID = /\b(?:N?FR-[A-Z]{3}-\d+[a-z]?|[IB]R-[A-Z]+-\d+|DR-\d+[a-z]?|C(?:R|HG|FL)-\d+|OI-\d+|PD-[A-Z]?\d+|TYRE-\d+|U\d{2,3}|D\d{1,2}|[Ll]ead's call \d+)\b/;
const unquoted = (s) => s.replace(/(["'`])[^"'`\n]{1,40}\1/g, ' ');
// The ticket a to-do line names is the one ID a comment may carry.
const withoutTodoTicket = (s) => s.replace(/\b(?:TODO|FIXME|HACK|XXX)\b[^.]*?\bTYRE-\d+|\bTYRE-\d+\b(?=[^.]*?\b(?:TODO|FIXME|HACK|XXX)\b)/g, ' ');

const TOUCHED = [
  {
    name: 'id-in-comment',
    find: (b) => ID.exec(unquoted(withoutTodoTicket(b.text)))?.[0],
    advice: 'say the rule in plain words; the requirement ID goes in the name of the test that proves it',
  },
  {
    name: 'long-comment',
    find: (b) => (b.words > MAX_WORDS ? `${b.words} words` : null),
    advice: `over ${MAX_WORDS} words. Code that needs this much defence wants changing; a real design reason goes in an ADR`,
  },
];

function markersFor(path) {
  const ext = extname(path).toLowerCase();
  if (SLASH.has(ext)) return { line: '//', block: true };
  if (ext === '.css') return { line: null, block: true };
  if (ext === '.sql') return { line: '--', block: true };
  if (HASH.has(ext) || HASH_NAMES.has(basename(path)) || basename(dirname(path)) === '.githooks') return { line: '#', block: false };
  return null;
}

// Where MARKER starts outside a string, or -1; after a colon it is a URL.
// Shell and YAML track no quotes. Quotes are read per line, so a quote in a
// regex or JSX text can hide a later comment.
function find(code, marker, quotes, escapes = true) {
  let quote = null;
  for (let i = 0; i < code.length; i++) {
    const c = code[i];
    if (quote) {
      if (escapes && c === '\\') i++;
      else if (c === quote) quote = null;
    } else if (quotes && (c === '"' || c === "'" || c === '`')) quote = c;
    else if (code.startsWith(marker, i) && code[i - 1] !== ':') return i;
  }
  return -1;
}

function split(line, markers, state) {
  let text = '';
  let code = line;
  if (state.open) {
    const end = code.indexOf('*/');
    if (end === -1) return { text: code, code: '' };
    text = code.slice(0, end);
    code = code.slice(end + 2);
    state.open = false;
  }
  const start = markers.block ? find(code, '/*', true) : -1;
  if (start !== -1) {
    const end = code.indexOf('*/', start + 2);
    state.open = end === -1;
    text += ' ' + code.slice(start + 2, state.open ? undefined : end);
    code = code.slice(0, start) + (state.open ? '' : code.slice(end + 2));
  }
  // SQL doubles a quote to escape it, so a backslash ends nothing there.
  const at = markers.line ? find(code, markers.line, markers.block, markers.line !== '--') : -1;
  if (at !== -1) {
    text += ' ' + code.slice(at + markers.line.length);
    code = code.slice(0, at);
  }
  return { text, code };
}

// Neighbouring lines that hold only a comment are one comment.
function read(path) {
  const markers = markersFor(path);
  const norm = path.replace(/\\/g, '/');
  if (!markers || /(^|\/)docs\//.test(norm)) return null;
  let source;
  try {
    source = readFileSync(path, 'utf8').split(/\r?\n/);
  } catch {
    return null;
  }
  const state = { open: false };
  const blocks = [];
  const lines = source.map((raw, i) => {
    // A shebang is an instruction to the system, not a comment.
    const { text, code } = i === 0 && raw.startsWith('#!') ? { text: '', code: raw } : split(raw, markers, state);
    const alone = code.replace(/[{}\s]/g, '') === '';
    const clean = text.replace(/^[\s*/!#-]+/, '').trim();
    if (clean) {
      const last = blocks.at(-1);
      if (alone && last?.alone && last.end === i) {
        last.end = i + 1;
        last.text += ' ' + clean;
      } else blocks.push({ path, start: i + 1, end: i + 1, alone, text: clean });
    }
    return { raw, text };
  });
  for (const b of blocks) b.words = b.text.split(/\s+/).length;
  return { lines, blocks };
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 28 });

function addedLines(ref, files) {
  let base;
  try {
    base = git('merge-base', ref, 'HEAD').trim();
  } catch {
    console.error(`cannot compare with ${ref}: fetch it (git fetch origin develop), and on a shallow clone add --unshallow`);
    process.exit(1);
  }
  const added = new Map();
  let path = null;
  for (const l of git('diff', '-U0', '-M', '--no-color', '--no-ext-diff', '--dst-prefix=b/', base, '--', ...files).split('\n')) {
    if (l.startsWith('+++ ')) path = l.slice(6);
    const m = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(l);
    if (!m) continue;
    const set = added.get(path) ?? added.set(path, new Set()).get(path);
    for (let i = 0; i < Number(m[2] ?? 1); i++) set.add(Number(m[1]) + i);
  }
  for (const f of git('ls-files', '--others', '--exclude-standard', '--', ...files).split('\n').filter(Boolean)) added.set(f, null);
  return added;
}

const args = process.argv.slice(2);
const list = args.includes('--list');
const at = args.indexOf('--since');
const ref = at === -1 ? null : args[at + 1];
if (at !== -1 && !ref) throw new Error('--since needs a ref');
// Git names files from the repo's root, so the paths are read from there.
let top = process.cwd();
try {
  top = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
} catch {}
const named = args
  .filter((a, i) => a !== '--list' && i !== at && (at === -1 || i !== at + 1))
  .map((a) => relative(top, resolve(a)).replace(/\\/g, '/'));
process.chdir(top);

const findings = [];
const report = (path, line, rule, match) => findings.push(`${path}:${line}: [${rule.name}] "${match}": ${rule.advice}`);

if (!list) {
  for (const path of named.length ? named : git('ls-files', '--cached', '--others', '--exclude-standard').split('\n').filter(Boolean)) {
    read(path)?.lines.forEach(({ raw, text }, i) => {
      for (const rule of RULES) {
        const m = rule.re.exec(rule.line ? raw : text);
        if (m && !rule.exempt?.(text)) report(path, i + 1, rule, m[0]);
      }
    });
  }
}

if (ref) {
  for (const [path, set] of addedLines(ref, named)) {
    for (const b of read(path)?.blocks ?? []) {
      const touched = set === null || Array.from({ length: b.end - b.start + 1 }, (_, i) => b.start + i).some((n) => set.has(n));
      if (!touched) continue;
      if (list) {
        console.log(`${path}:${b.start}: ${b.text}`);
        continue;
      }
      for (const rule of TOUCHED) {
        const hit = rule.find(b);
        if (hit) report(path, b.start, rule, hit);
      }
    }
  }
}

if (findings.length) {
  console.error(findings.join('\n'));
  console.error(`\n${findings.length} comment(s) break docs/comments.md. First ask whether the comment is needed at all.`);
  process.exit(1);
}
