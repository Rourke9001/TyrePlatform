#!/usr/bin/env node
// TYRE-498. Cases for pipeline-usage.mjs on transcripts planted in a temp
// folder, and in a folder in the repo for the make cases. Each expected number
// is worked out by hand in a comment beside it, never read back from the
// script, so a wrong sum cannot agree with itself.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const SCRIPT = join(fileURLToPath(new URL('.', import.meta.url)), 'pipeline-usage.mjs');
// The space stands for a temp path that holds one, on every host (TYRE-498).
const root = mkdtempSync(join(tmpdir(), 'pipeline usage-'));
const dir = join(root, 'transcripts');

const LEAD = 'aaaaaaaa-0000-4000-8000-000000000001';
const PLANNER = 'bbbbbbbb-0000-4000-8000-000000000002';
const OTHER = 'cccccccc-0000-4000-8000-000000000003';
const T0 = Date.parse('2026-11-25T08:00:00Z');
const at = (seconds) => new Date(T0 + seconds * 1000).toISOString();

const usage = (input, write5m, write1h, read, output, iterations) => ({
  input_tokens: input,
  cache_creation_input_tokens: write5m + write1h,
  cache_read_input_tokens: read,
  output_tokens: output,
  cache_creation: { ephemeral_5m_input_tokens: write5m, ephemeral_1h_input_tokens: write1h },
  ...(iterations ? { iterations } : {}),
});
const iteration = (type, input, write5m, write1h, read, output, model = null) => ({
  ...usage(input, write5m, write1h, read, output),
  type,
  model,
});
const user = (sessionId, seconds, content) => ({
  type: 'user',
  sessionId,
  timestamp: at(seconds),
  message: { role: 'user', content },
});
const assistant = (sessionId, seconds, id, model, effort, use) => ({
  type: 'assistant',
  sessionId,
  timestamp: at(seconds),
  effort,
  message: { id, model, role: 'assistant', usage: use },
});
const write = (path, lines) =>
  writeFileSync(
    path,
    lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n',
  );

mkdirSync(join(dir, LEAD, 'subagents'), { recursive: true });

// The lead. m1 is on three lines, as a reply with three content blocks is,
// and the first line carries the streamed partial's smaller output count.
write(join(dir, `${LEAD}.jsonl`), [
  user(
    LEAD,
    -5,
    '<command-message>pipeline</command-message>\n<command-name>/pipeline</command-name>\n<command-args>TYRE-1</command-args>',
  ),
  assistant(LEAD, -86400, 'm0', 'claude-fable-5-2', 'high', usage(7, 0, 700, 0, 70)),
  assistant(LEAD, 0, 'm1', 'claude-fable-5-2', 'high', usage(10, 0, 1000, 0, 40)),
  assistant(LEAD, 0, 'm1', 'claude-fable-5-2', 'high', usage(10, 0, 1000, 0, 100)),
  assistant(LEAD, 1, 'm1', 'claude-fable-5-2', 'high', usage(10, 0, 1000, 0, 100)),
  '{"type":"assistant","message":{"id":"cut-off',
  {
    type: 'assistant',
    sessionId: LEAD,
    timestamp: at(30),
    message: { id: 'syn', model: '<synthetic>', usage: usage(0, 0, 0, 0, 0) },
  },
  assistant(
    LEAD,
    60,
    'm2',
    'claude-fable-5-2',
    'high',
    usage(3, 0, 80, 2050, 80, [
      iteration('message', 1, 0, 50, 1000, 20),
      iteration('advisor_message', 2000, 0, 0, 0, 300, 'claude-fable-5-2'),
      iteration('message', 2, 0, 30, 1050, 60),
    ]),
  ),
]);

// A fixer. s3 follows a 7 minute wait and s4 a 30 second one, and both find
// nothing in the cache.
write(join(dir, LEAD, 'subagents', 'agent-x1.jsonl'), [
  user(LEAD, 119, 'You fix review findings for TYRE-1'),
  assistant(LEAD, 120, 's1', 'claude-opus-5-5', 'medium', usage(5, 2000, 0, 0, 50)),
  assistant(LEAD, 180, 's2', 'claude-opus-5-5', 'medium', usage(5, 100, 0, 2000, 50)),
  assistant(LEAD, 600, 's3', 'claude-opus-5-5', 'medium', usage(5, 2200, 0, 0, 50)),
  assistant(LEAD, 630, 's4', 'claude-opus-5-5', 'medium', usage(5, 2300, 0, 0, 50)),
]);
writeFileSync(
  join(dir, LEAD, 'subagents', 'agent-x1.meta.json'),
  JSON.stringify({ agentType: 'general-purpose', description: 'Fix round 1' }),
);

// A session on a model the price table does not hold, opened by a prompt.
write(join(dir, `${PLANNER}.jsonl`), [
  user(
    PLANNER,
    200,
    'You are the planner for TYRE-1. The spec is `docs/superpowers/specs/x-design.md`. Use superpowers:writing-plans',
  ),
  assistant(PLANNER, 210, 'p1', 'claude-haiku-5-5', 'low', usage(4, 400, 0, 0, 40)),
]);

// Another session in the window, for the --session filter to leave out.
write(join(dir, `${OTHER}.jsonl`), [
  user(OTHER, 300, 'an unrelated question'),
  assistant(OTHER, 310, 'o1', 'claude-opus-5-5', 'high', usage(9, 0, 900, 0, 90)),
]);

// Session labels, in their own folder so the sums above stay as worked out.
// Each session opens as Claude Code writes one: a meta caveat before a
// command Claude Code ran itself, a local command's output, a skill's
// expanded text marked meta.
const labels = join(root, 'labels');
mkdirSync(labels, { recursive: true });
const meta = (entry) => ({ ...entry, isMeta: true });
const CAVEAT =
  '<local-command-caveat>Caveat: the command below ran in Claude Code.</local-command-caveat>';
// A command Claude Code ran itself, as it writes one.
const local = (name) =>
  `<command-name>/${name}</command-name>\n<command-message>${name}</command-message>\n` +
  '<command-args></command-args>';
const REVIEW = 'dddddddd-0000-4000-8000-000000000004';
const CLEARED = 'eeeeeeee-0000-4000-8000-000000000005';
const LEAD2 = 'ffffffff-0000-4000-8000-000000000006';
write(join(labels, `${REVIEW}.jsonl`), [
  meta(user(REVIEW, 0, CAVEAT)),
  user(REVIEW, 1, local('model')),
  user(REVIEW, 2, '<local-command-stdout>Set model to x</local-command-stdout>'),
  meta(user(REVIEW, 3, CAVEAT)),
  user(REVIEW, 4, '/code-review high --max-findings default 1111111111...2222222222'),
  assistant(REVIEW, 10, 'r1', 'claude-opus-5-5', 'high', usage(1, 0, 0, 0, 1)),
]);
write(join(labels, `${CLEARED}.jsonl`), [
  meta(user(CLEARED, 0, CAVEAT)),
  user(CLEARED, 1, local('clear')),
  meta(user(CLEARED, 2, '<system-reminder>A fresh session.</system-reminder>')),
  user(CLEARED, 3, 'Sum the usage of the last run'),
  assistant(CLEARED, 10, 'c1', 'claude-opus-5-5', 'high', usage(1, 0, 0, 0, 1)),
  user(CLEARED, 20, 'A later prompt'),
  assistant(CLEARED, 30, 'c2', 'claude-opus-5-5', 'high', usage(1, 0, 0, 0, 1)),
]);
write(join(labels, `${LEAD2}.jsonl`), [
  user(
    LEAD2,
    0,
    '<command-message>pipeline</command-message>\n<command-name>/pipeline</command-name>\n<command-args>TYRE-2</command-args>',
  ),
  meta(user(LEAD2, 1, 'You are the lead for TYRE-2.')),
  assistant(LEAD2, 10, 'l1', 'claude-fable-5-2', 'high', usage(1, 0, 0, 0, 1)),
]);
// A local command, then a prompt that is an image with no text.
const PICTURE = '56565656-0000-4000-8000-000000000010';
const IMAGE = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBO' } };
write(join(labels, `${PICTURE}.jsonl`), [
  meta(user(PICTURE, 0, CAVEAT)),
  user(PICTURE, 1, local('model')),
  user(PICTURE, 2, '<local-command-stdout>Set model to x</local-command-stdout>'),
  user(PICTURE, 3, [IMAGE]),
  assistant(PICTURE, 10, 'i1', 'claude-opus-5-5', 'high', usage(1, 0, 0, 0, 1)),
]);
// Line breaks and a tab in a command's arguments and a subagent's description.
const BROKEN = '12121212-0000-4000-8000-000000000008';
write(join(labels, `${BROKEN}.jsonl`), [
  user(
    BROKEN,
    0,
    '<command-message>review-pr</command-message>\n<command-name>/review-pr</command-name>\n<command-args>260\nhigh</command-args>',
  ),
  assistant(BROKEN, 10, 'k1', 'claude-opus-5-5', 'high', usage(1, 0, 0, 0, 1)),
]);
mkdirSync(join(labels, BROKEN, 'subagents'), { recursive: true });
write(join(labels, BROKEN, 'subagents', 'agent-y.jsonl'), [
  user(BROKEN, 11, 'You fix review findings for TYRE-2'),
  assistant(BROKEN, 12, 'k2', 'claude-sonnet-5-5', 'high', usage(1, 0, 0, 0, 1)),
]);
writeFileSync(
  join(labels, BROKEN, 'subagents', 'agent-y.meta.json'),
  JSON.stringify({ agentType: 'general-purpose', description: 'Fix\r\nround\t2 |gate|' }),
);
// A continued session: a reply, its tool's result and the reply after it
// before any prompt, then the prompt and the compaction summary Claude Code
// writes, which is not marked meta.
const continued = join(root, 'continued');
mkdirSync(continued, { recursive: true });
const GOON = '34343434-0000-4000-8000-000000000009';
write(join(continued, `${GOON}.jsonl`), [
  assistant(GOON, 0, 'g0', 'claude-fable-5-2', 'high', usage(1, 0, 0, 0, 1)),
  user(GOON, 1, [{ type: 'tool_result', tool_use_id: 't0', content: 'done' }]),
  assistant(GOON, 2, 'g2', 'claude-fable-5-2', 'high', usage(1, 0, 0, 0, 1)),
  user(GOON, 5, 'Carry on with the review'),
  { ...user(GOON, 6, 'This session is continued from a previous one.'), isCompactSummary: true },
  assistant(GOON, 10, 'g1', 'claude-fable-5-2', 'high', usage(1, 0, 0, 0, 1)),
]);

// Fast mode, which a reply records as `usage.speed`, in its own folder.
const fast = join(root, 'fast');
mkdirSync(fast, { recursive: true });
const FAST = '99999999-0000-4000-8000-000000000007';
const sped = (seconds, id, model, speed, use) =>
  assistant(FAST, seconds, id, model, 'high', { ...use, speed });
write(join(fast, `${FAST}.jsonl`), [
  user(FAST, 0, 'A fast session'),
  sped(10, 'f1', 'claude-opus-5-5', 'fast', usage(10, 100, 0, 1000, 20)),
  sped(20, 'f2', 'claude-opus-5-5', 'standard', usage(10, 0, 0, 1000, 20)),
  sped(30, 'f3', 'claude-fable-5-2', 'fast', usage(1, 0, 10, 100, 2)),
  sped(40, 'f4', 'claude-sonnet-5-5', 'fast', usage(1, 0, 0, 0, 1)),
]);

const run = (...args) => {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
  return { status: r.status, out: r.stdout, err: r.stderr };
};
const json = (...args) => {
  const r = run('--dir', dir, '--json', ...args);
  if (r.status !== 0) throw new Error(`exit ${r.status}: ${r.err}`);
  return JSON.parse(r.out);
};
const SINCE = ['--since', '2026-11-25T07:00:00Z', '--until', '2026-11-25T09:00:00Z'];

// make pipeline-usage, as the owner types it, under a cleared make
// environment. Its folder has a $ in its name and forward slashes, so a
// make or shell expansion of A is the only thing that can change it. The
// recipe splits A at whitespace, so the folder is named relative to the
// repo, where make runs the recipe, and never by a temp path (TYRE-498).
const REPO = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const inRepo = mkdtempSync(join(REPO, '.pipeline-usage-'));
const dollar = `${basename(inRepo)}/cost$x`;
mkdirSync(join(REPO, dollar), { recursive: true });
write(join(REPO, dollar, `${FAST}.jsonl`), [
  user(FAST, 0, 'A session in a folder with a $ in its name'),
  assistant(FAST, 10, 'd1', 'claude-opus-5-5', 'high', usage(1, 0, 0, 0, 1)),
]);
const viaMake = (args, env = {}) => {
  const base = { ...process.env };
  for (const k of ['A', 'LOG', 'PLAN', 'MAKEFLAGS', 'MFLAGS', 'MAKELEVEL']) delete base[k];
  const r = spawnSync('make', ['-s', '-C', REPO, 'pipeline-usage', ...args], {
    encoding: 'utf8',
    env: { ...base, ...env },
    timeout: 60000,
  });
  return { status: r.status, out: r.stdout ?? '', err: r.stderr ?? '' };
};

let failed = 0;
let cases = 0;
const eq = (name, got, want) => {
  cases += 1;
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  if (g === w) return;
  failed += 1;
  console.error(`FAIL ${name}: got ${g}, want ${w}`);
};
const pick = (row, keys) => Object.fromEntries(keys.map((k) => [k, row?.[k]]));

try {
  const all = json(...SINCE);
  const lead = all.rows.find((r) => r.session === 'aaaaaaaa' && r.model === 'claude-fable-5-2');
  const fixer = all.rows.find((r) => r.model === 'claude-opus-5-5' && r.session === 'aaaaaaaa');
  const planner = all.rows.find((r) => r.session === 'bbbbbbbb');

  // m1 once at its largest output, then m2's two message iterations. m0 is a
  // day before the window, and the cut-off line and the synthetic one count
  // for nothing.
  //   input 10 + 1 + 2, 1 h writes 1000 + 50 + 30, reads 0 + 1000 + 1050,
  //   output 100 + 20 + 60.
  eq(
    'lead sums, one count per reply',
    pick(lead, ['calls', 'input', 'write5m', 'write1h', 'read', 'output']),
    { calls: 3, input: 13, write5m: 0, write1h: 1080, read: 2050, output: 180 },
  );
  eq('lead label is its command', lead?.agent, '/pipeline TYRE-1');
  eq('lead effort', lead?.effort, 'high');
  // The three prompts are 1010, 1051 and 1082 tokens, and each reads nearly
  // all of the one before.
  eq('lead peak and cold', pick(lead, ['peak', 'coldCalls']), { peak: 1082, coldCalls: 0 });
  eq(
    'advisor call read from its iteration',
    pick(lead, ['advisorCalls', 'advisorInput', 'advisorOutput']),
    { advisorCalls: 1, advisorInput: 2000, advisorOutput: 300 },
  );
  // Fable per token in nano-USD: input 8000, 1 h write 16000, read 200,
  // output 40000. Own: 13*8000 + 1080*16000 + 2050*200 + 180*40000
  // = 104000 + 17280000 + 410000 + 7200000 = 24994000.
  // Advisor: 2000*8000 + 300*40000 = 28000000.
  eq('lead cost', lead?.nanoUsd, 52994000);

  eq('subagent label from its meta file', fixer?.agent, 'general-purpose: Fix round 1');
  eq(
    'subagent sums, 5 minute writes',
    pick(fixer, ['calls', 'input', 'write5m', 'write1h', 'read', 'output', 'effort']),
    { calls: 4, input: 20, write5m: 6600, write1h: 0, read: 2000, output: 200, effort: 'medium' },
  );
  // s2 reads 2000 of s1's 2005. s3 and s4 read nothing: cold tokens are
  // their writes, 2200 + 2300, and only s3 came after more than 5 minutes.
  eq(
    'cold calls and the ones after a wait',
    pick(fixer, ['peak', 'coldCalls', 'coldTokens', 'coldAfterWait']),
    { peak: 2305, coldCalls: 2, coldTokens: 4500, coldAfterWait: 1 },
  );
  // Opus per token in nano-USD: input 4000, 5 min write 5000, read 200,
  // output 20000. 20*4000 + 6600*5000 + 2000*200 + 200*20000
  // = 80000 + 33000000 + 400000 + 4000000 = 37480000.
  eq('subagent cost', fixer?.nanoUsd, 37480000);

  // The first 48 characters, enough to tell a planner from an implementer.
  eq(
    'session label from its first prompt',
    planner?.agent,
    'You are the planner for TYRE-1. The spec is `doc',
  );
  eq('a model with no price row has no cost', planner?.nanoUsd, null);
  eq('unpriced models are named', all.unpriced, ['claude-haiku-5-5']);
  eq('lines that are not JSON are counted', all.skippedLines, 1);
  // The other session: 9*4000 + 900*8000 + 90*20000 = 9036000.
  // Priced total: 52994000 + 37480000 + 9036000.
  eq('total', pick(all.total, ['calls', 'advisorCalls', 'nanoUsd']), {
    calls: 9,
    advisorCalls: 1,
    nanoUsd: 99510000,
  });
  eq(
    'rows sorted by cost, unpriced last',
    all.rows.map((r) => r.session),
    ['aaaaaaaa', 'aaaaaaaa', 'cccccccc', 'bbbbbbbb'],
  );

  const one = json('--session', 'aaaaaaaa');
  eq(
    '--session keeps a session and its subagents',
    one.rows.map((r) => r.agent),
    ['/pipeline TYRE-1', 'general-purpose: Fix round 1'],
  );
  // With no window, m0 counts too: 4 calls, and 7 more input tokens.
  eq('--session alone takes every time', pick(one.rows[0], ['calls', 'input']), {
    calls: 4,
    input: 20,
  });

  const narrow = json('--since', '2026-11-25T08:00:30Z', '--until', '2026-11-25T08:02:30Z');
  eq('the window cuts inside a session', narrow.total.calls, 3);

  const table = run('--dir', dir, ...SINCE);
  eq('table exit', table.status, 0);
  eq(
    'table has a header, a row per agent and a total',
    table.out.split('\n').filter((l) => l.startsWith('|')).length,
    7,
  );
  eq('table shows dollars to the cent', /\| Total \|.*\| \$0\.10 \|/.test(table.out), true);
  eq('table counts advisor calls', /^Advisor calls: 1$/m.test(table.out), true);
  eq('table names unpriced models', /^No list price for: claude-haiku-5-5$/m.test(table.out), true);

  eq('no window and no session is refused', run('--dir', dir).status, 2);
  eq('a time without Z is refused', run('--dir', dir, '--since', '2026-11-25T08:00:00').status, 2);
  eq('an unknown flag is refused', run('--dir', dir, '--sinse', '2026-11-25').status, 2);
  const missing = run('--dir', join(root, 'nowhere'), ...SINCE);
  eq('a missing folder is refused', missing.status, 2);
  eq('and named', missing.err.includes(join(root, 'nowhere')), true);
  const empty = run('--dir', dir, '--since', '2027-01-01');
  eq('a window with no call is an error, not an empty table', empty.status, 1);

  // A session is named by the prompt its first reply answered.
  const named = JSON.parse(run('--dir', labels, '--json', ...SINCE).out);
  const agentOf = (s) => named.rows.find((r) => s.startsWith(r.session))?.agent;
  // The first 48 characters of the command a caveat introduced.
  eq(
    'a caveat, a local command and its output are passed over',
    agentOf(REVIEW),
    '/code-review high --max-findings default 1111111',
  );
  eq(
    'a local command gives way to the prompt after it',
    agentOf(CLEARED),
    'Sum the usage of the last run',
  );
  eq('a command keeps its name over its expanded text', agentOf(LEAD2), '/pipeline TYRE-2');
  eq('a local command gives way to a prompt with no text', agentOf(PICTURE), '(no prompt)');
  eq(
    'a reply before any prompt waits for the first prompt a reply answers',
    JSON.parse(run('--dir', continued, '--json', ...SINCE).out).rows[0]?.agent,
    'Carry on with the review',
  );
  const agentOn = (model) => named.rows.find((r) => r.session === '12121212' && r.model === model);
  eq(
    'a line break in command arguments is a space',
    agentOn('claude-opus-5-5')?.agent,
    '/review-pr 260 high',
  );
  eq(
    'a line break and a tab in a description are spaces',
    agentOn('claude-sonnet-5-5')?.agent,
    'general-purpose: Fix round 2 |gate|',
  );
  // Six rows, the header, its rule and the total, each on one line.
  const rowLines = run('--dir', labels, ...SINCE).out.split('\n').filter((l) => l.includes('|'));
  eq('each table row is one line', rowLines.length, 9);
  eq('and every one starts the row', rowLines.every((l) => l.startsWith('| ')), true);

  // Fast mode per token in nano-USD, the cache multipliers on top: Opus
  // input 8000, 5 min write 10000, read 400, output 40000; Fable input
  // 16000, 1 h write 32000, read 400, output 80000.
  const fastRun = JSON.parse(run('--dir', fast, '--json', ...SINCE).out);
  const costOf = (model) => fastRun.rows.find((r) => r.model === model)?.nanoUsd;
  // f1 fast: 10*8000 + 100*10000 + 1000*400 + 20*40000 = 2280000.
  // f2 standard: 10*4000 + 1000*200 + 20*20000 = 640000.
  eq('a fast reply is priced at the fast rate', costOf('claude-opus-5-5'), 2920000);
  // 1*16000 + 10*32000 + 100*400 + 2*80000 = 536000.
  eq('fast on Fable', costOf('claude-fable-5-2'), 536000);
  eq('a fast reply with no fast price has no cost', costOf('claude-sonnet-5-5'), null);
  eq('and is named as fast', fastRun.unpriced, ['claude-sonnet-5-5 (fast)']);

  const held = viaMake([`A=--dir ${dollar} --session 99999999`]);
  eq('make passes a $ in A to the script as data', held.status, 0);
  eq('and the table names that folder', held.out.includes(`Transcripts: ${dollar}\n`), true);
  const fn = viaMake(['A=--session x$(shell echo INJECTED >&2)']);
  eq('a make function in A never runs', `${fn.out}${fn.err}`.includes('INJECTED'), false);
  const suffix = viaMake(['A=--session x;echo INJECTED']);
  eq('a shell suffix in A is an argument, refused', suffix.status !== 0, true);
  eq('and never runs', suffix.out.split('\n').includes('INJECTED'), false);
  // An A in the caller's environment, with no A= typed, never reaches it.
  const inherited = viaMake([], { A: `--dir ${dollar} --since 2026-11-25` });
  eq('an inherited A is refused', inherited.status !== 0, true);
  eq('with the script refusing no arguments', inherited.err.includes('give --since'), true);
} finally {
  rmSync(root, { recursive: true, force: true });
  rmSync(inRepo, { recursive: true, force: true });
}

if (failed) {
  console.error(`${failed} of ${cases} pipeline-usage cases failed.`);
  process.exit(1);
}
console.log(`${cases} pipeline-usage cases passed.`);
