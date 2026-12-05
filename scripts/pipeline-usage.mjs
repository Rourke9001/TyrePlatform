#!/usr/bin/env node
// TYRE-498. Sums the token usage Claude Code recorded for a pipeline run, one
// row per agent and model, so a change to what a run spends is judged on a
// measurement. It reads the session transcripts, whose shape Claude Code does
// not document and may change between releases; the fields read here are the
// ones 2.1.332 writes.
//
// usage: node scripts/pipeline-usage.mjs --since <UTC time> [--until <UTC time>]
//          [--session <id prefix>]... [--dir <transcript folder>] [--json]
// A time is what `date -u +%FT%TZ` prints, or a bare date. Give --since,
// --session or both. Exits 0 with a table, 1 when no call matched, 2 when
// refused.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const USAGE =
  'usage: node scripts/pipeline-usage.mjs --since <UTC time> [--until <UTC time>]' +
  ' [--session <id prefix>]... [--dir <transcript folder>] [--json]';

// API list prices in nano-USD per token, whole numbers so no sum is a float.
// They are Anthropic's published prices as of 3 Nov 2026, and
// https://platform.claude.com/docs/en/about-claude/pricing holds today's. A
// 5 minute cache write is 1.25 times input and a 1 hour write twice. They
// rank agents against each other; a plan's limits may weigh a model
// differently, which the Claude Code docs do not say. A model with no row
// here shows its tokens and no cost.
const PRICES = {
  'claude-fable-5-2': { input: 8000, output: 40000, read: 200 },
  'claude-opus-5-5': { input: 4000, output: 20000, read: 200 },
  'claude-sonnet-5-5': { input: 2000, output: 10000, read: 100 },
};
// A reply whose usage.speed is "fast" is priced at fast mode's rates, with the
// cache multipliers on top (the same page, Fast mode pricing). A model with no
// row here shows a fast reply's tokens and no cost.
const FAST_PRICES = {
  'claude-fable-5-2': { input: 16000, output: 80000, read: 400 },
  'claude-opus-5-5': { input: 8000, output: 40000, read: 400 },
};
const price = (model, speed) => {
  const table = speed === 'fast' ? FAST_PRICES : PRICES;
  const p = table[Object.keys(table).find((k) => model.startsWith(k))];
  return p && { ...p, write5m: (p.input * 5) / 4, write1h: p.input * 2 };
};

// A subagent's and a teammate's cache lasts 5 minutes by default
// (https://code.claude.com/docs/en/prompt-caching.md, Which TTL each request
// gets), so a cold call after a longer wait is one that default expired.
const WAIT_MS = 5 * 60 * 1000;
const LABEL_CHARS = 48;

function refuse(message) {
  console.error(message);
  console.error(USAGE);
  process.exit(2);
}

function time(flag, value) {
  const ok = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z)?$/.test(value ?? '');
  const ms = ok ? Date.parse(value) : NaN;
  if (Number.isNaN(ms))
    refuse(`${flag} '${value ?? ''}' is not a UTC time such as 2026-11-25T08:00:00Z`);
  return ms;
}

function args(argv) {
  const opts = { since: -Infinity, until: Infinity, sessions: [], dir: null, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--json') opts.json = true;
    else if (flag === '--since') opts.since = time(flag, argv[(i += 1)]);
    else if (flag === '--until') opts.until = time(flag, argv[(i += 1)]);
    else if (flag === '--session' && argv[i + 1]) opts.sessions.push(argv[(i += 1)]);
    else if (flag === '--dir' && argv[i + 1]) opts.dir = argv[(i += 1)];
    else refuse(`unknown or incomplete argument '${flag}'`);
  }
  // Without either, the sum would be every session this checkout ever ran.
  if (opts.since === -Infinity && opts.sessions.length === 0)
    refuse('give --since, --session or both');
  return opts;
}

// Claude Code names a checkout's transcript folder after its path, with each
// character that is not a letter or a digit turned into a hyphen.
function defaultDir() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const config = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
  return join(config, 'projects', root.replace(/[^A-Za-z0-9]/g, '-'));
}

// Sessions sort ahead of the subagent files under them, so a reply a fork
// copied from its parent is counted for the parent.
function transcripts(dir) {
  const found = [];
  const walk = (d, depth) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.name.endsWith('.jsonl')) found.push({ path: p, depth });
    }
  };
  walk(dir, 0);
  return found.sort((a, b) => a.depth - b.depth || (a.path < b.path ? -1 : 1)).map((f) => f.path);
}

const promptText = (content) => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.find((b) => b?.type === 'text' && typeof b.text === 'string')?.text ?? '';
};

// A user entry is a prompt, text or not, unless it is only tool results,
// which answer a reply (TYRE-498).
const isPrompt = (content) =>
  typeof content === 'string' ||
  (Array.isArray(content) && content.some((b) => b?.type !== 'tool_result'));

// A local command's caveat and its output, which no reply answers.
const LOCAL_COMMAND_TEXT = /^\s*<local-command-(caveat|stdout|stderr)>/;

// A label is one table cell, so each run of whitespace in it, a line break
// included, is one space.
const flat = (s) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : '');

function label(path, firstPrompt) {
  if (basename(dirname(path)) === 'subagents') {
    const meta = path.replace(/\.jsonl$/, '.meta.json');
    if (existsSync(meta)) {
      try {
        const m = JSON.parse(readFileSync(meta, 'utf8'));
        if (flat(m.agentType))
          return [m.agentType, m.description].map(flat).filter(Boolean).join(': ');
      } catch {
        // An unreadable meta file costs the row its name, not its numbers.
      }
    }
    return basename(path, '.jsonl');
  }
  const name = /<command-name>([^<]*)<\/command-name>/.exec(firstPrompt)?.[1];
  if (flat(name))
    return flat(`${name} ${/<command-args>([^<]*)<\/command-args>/.exec(firstPrompt)?.[1] ?? ''}`);
  return flat(firstPrompt).slice(0, LABEL_CHARS) || '(no prompt)';
}

const count = (u) => ({
  input: u.input_tokens ?? 0,
  write5m: u.cache_creation?.ephemeral_5m_input_tokens ?? 0,
  write1h: u.cache_creation?.ephemeral_1h_input_tokens ?? 0,
  read: u.cache_read_input_tokens ?? 0,
  output: u.output_tokens ?? 0,
});

// One reply is one API request, or several when it called the advisor: each
// request is an iteration of type `message`. The iterations are summed, not
// the reply's top-level usage, whose 5 minute and 1 hour split drops a later
// iteration's write. An advisor call is an iteration of its own that the
// top-level usage leaves out, so it is read here or not at all.
function requests(usage) {
  const its = Array.isArray(usage.iterations) ? usage.iterations : [];
  const own = its.filter((i) => i?.type === 'message').map(count);
  const advisor = its
    .filter((i) => i?.type === 'advisor_message')
    .map((i) => ({ ...count(i), model: typeof i.model === 'string' ? i.model : '' }));
  return { own: own.length ? own : [count(usage)], advisor };
}

function read(dir, opts) {
  const replies = new Map();
  const files = [];
  let skippedLines = 0;
  for (const path of transcripts(dir)) {
    // A session is named by the first prompt a reply answered, so a meta
    // entry (a caveat, a skill's expanded text), a compaction summary and a
    // local command's output never name it, and a local command such as /clear
    // gives way to the prompt after it, text or not.
    const file = { path, session: null, prompt: null, firstPrompt: null };
    files.push(file);
    for (const line of readFileSync(path, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        // A session that died mid-write leaves a cut-off last line.
        skippedLines += 1;
        continue;
      }
      if (typeof entry.sessionId === 'string') file.session ??= entry.sessionId;
      const said = entry.isMeta !== true && entry.isCompactSummary !== true;
      const content = entry.message?.content;
      if (entry.type === 'user' && file.firstPrompt === null && said && isPrompt(content)) {
        const text = promptText(content);
        if (!LOCAL_COMMAND_TEXT.test(text)) file.prompt = text;
      }
      const m = entry.message;
      if (entry.type !== 'assistant' || !m?.usage || typeof m.id !== 'string') continue;
      if (typeof m.model !== 'string' || m.model.startsWith('<')) continue;
      file.firstPrompt ??= file.prompt;
      const at = Date.parse(entry.timestamp);
      // A reply is written once per content block with the same usage, and a
      // streamed partial can carry a smaller output count, so each id counts
      // once, at its largest.
      const seen = replies.get(m.id);
      if (!seen) {
        replies.set(m.id, { file, at, model: m.model, effort: entry.effort, usage: m.usage });
      } else {
        if (at < seen.at) seen.at = at;
        if ((m.usage.output_tokens ?? 0) > (seen.usage.output_tokens ?? 0)) seen.usage = m.usage;
      }
    }
    file.session ??= basename(path, '.jsonl');
  }
  const wanted = (r) =>
    r.at >= opts.since &&
    r.at < opts.until &&
    (opts.sessions.length === 0 || opts.sessions.some((s) => r.file.session.startsWith(s)));
  return {
    replies: [...replies.values()].filter(wanted).sort((a, b) => a.at - b.at),
    skippedLines,
  };
}

const ZERO = {
  calls: 0,
  input: 0,
  write5m: 0,
  write1h: 0,
  read: 0,
  output: 0,
  coldCalls: 0,
  coldTokens: 0,
  coldAfterWait: 0,
  advisorCalls: 0,
  advisorInput: 0,
  advisorOutput: 0,
};

function cost(model, c, speed) {
  const p = price(model, speed);
  if (!p) return null;
  const writes = c.write5m * p.write5m + c.write1h * p.write1h;
  return c.input * p.input + writes + c.read * p.read + c.output * p.output;
}

function sum(replies) {
  const rows = new Map();
  const last = new Map();
  const unpriced = new Set();
  // A row on a model with no price has no cost. An advisor on one leaves the
  // row its own cost, and the model is named under the table either way.
  const charge = (row, model, c, own, speed) => {
    const v = cost(model, c, speed);
    if (v === null) {
      unpriced.add(speed === 'fast' ? `${model} (fast)` : model);
      if (own) row.nanoUsd = null;
    } else if (row.nanoUsd !== null) row.nanoUsd += v;
  };
  for (const r of replies) {
    const key = `${r.file.path}\n${r.model}`;
    if (!rows.has(key)) {
      rows.set(key, {
        session: r.file.session.slice(0, 8),
        agent: label(r.file.path, r.file.firstPrompt ?? ''),
        model: r.model,
        efforts: new Set(),
        peak: 0,
        nanoUsd: 0,
        ...ZERO,
      });
    }
    const row = rows.get(key);
    if (r.effort) row.efforts.add(r.effort);
    const { own, advisor } = requests(r.usage);
    own.forEach((c, i) => {
      const prompt = c.input + c.write5m + c.write1h + c.read;
      const before = last.get(r.file.path);
      // Cold: the call read less than half of the prompt before it from the
      // cache, so it paid to write again what a warm call reads. A
      // compaction reads cold too, with no wait before it.
      if (before && c.read * 2 < before.prompt) {
        row.coldCalls += 1;
        row.coldTokens += c.write5m + c.write1h;
        if (i === 0 && r.at - before.at > WAIT_MS) row.coldAfterWait += 1;
      }
      last.set(r.file.path, { prompt, at: r.at });
      row.calls += 1;
      for (const k of Object.keys(c)) row[k] += c[k];
      charge(row, r.model, c, true, r.usage.speed);
      row.peak = Math.max(row.peak, prompt);
    });
    for (const a of advisor) {
      row.advisorCalls += 1;
      row.advisorInput += a.input + a.write5m + a.write1h + a.read;
      row.advisorOutput += a.output;
      charge(row, a.model || '(advisor, model not recorded)', a, false);
    }
  }
  const out = [...rows.values()].map(({ efforts, ...row }) => ({
    ...row,
    effort: [...efforts].join('/') || '-',
  }));
  const tokens = (r) => r.input + r.write5m + r.write1h + r.read + r.output;
  out.sort((a, b) => (b.nanoUsd ?? -1) - (a.nanoUsd ?? -1) || tokens(b) - tokens(a));
  const total = { ...ZERO, nanoUsd: 0 };
  for (const row of out) {
    for (const k of Object.keys(ZERO)) total[k] += row[k];
    total.nanoUsd += row.nanoUsd ?? 0;
  }
  return { rows: out, total, unpriced: [...unpriced].sort() };
}

const n = (v) => v.toLocaleString('en-US');
function usd(nano) {
  if (nano === null) return 'n/a';
  const cents = Math.round(nano / 1e7);
  return `$${n(Math.floor(cents / 100))}.${String(cents % 100).padStart(2, '0')}`;
}

function table({ rows, total, unpriced, skippedLines }, dir) {
  const head = [
    'session',
    'agent',
    'model',
    'effort',
    'calls',
    'input',
    'write 5m',
    'write 1h',
    'read',
    'output',
  ];
  head.push('peak', 'cold', 'cold tokens', 'cold after 5 min', 'advisor', 'USD');
  const cells = (r, lead) => [
    ...lead,
    n(r.calls),
    n(r.input),
    n(r.write5m),
    n(r.write1h),
    n(r.read),
    n(r.output),
    r.peak === undefined ? '' : n(r.peak),
    n(r.coldCalls),
    n(r.coldTokens),
    n(r.coldAfterWait),
    n(r.advisorCalls),
    usd(r.nanoUsd),
  ];
  const line = (c) => `| ${c.join(' | ')} |`;
  const lines = [
    `Transcripts: ${dir}`,
    '',
    line(head),
    line(head.map(() => '---')),
    ...rows.map((r) => line(cells(r, [r.session, r.agent.replace(/\|/g, '/'), r.model, r.effort]))),
    line(cells(total, ['Total', '', '', ''])),
    '',
    `Advisor calls: ${total.advisorCalls}`,
    'Token columns are counts. USD is API list price, the advisor included, for ranking agents and not a bill.',
    'peak: the largest prompt the agent sent.',
    'cold: calls that read under half of the prompt before them from the cache, and the tokens they wrote again.',
  ];
  if (unpriced.length) lines.push(`No list price for: ${unpriced.join(', ')}`);
  if (skippedLines) lines.push(`Lines that were not JSON, skipped: ${skippedLines}`);
  return lines.join('\n');
}

const opts = args(process.argv.slice(2));
const dir = opts.dir ?? defaultDir();
if (!existsSync(dir)) refuse(`no transcript folder at ${dir}; name it with --dir`);
const { replies, skippedLines } = read(dir, opts);
if (replies.length === 0) {
  console.error(`no call in ${dir} matched; check the times are UTC and the session id`);
  process.exit(1);
}
const result = { dir, ...sum(replies), skippedLines };
console.log(opts.json ? JSON.stringify(result, null, 2) : table(result, dir));
