#!/usr/bin/env node
// TYRE-498. Cases for pipeline-usage.mjs on transcripts planted in a temp
// folder. Each expected number is worked out by hand in a comment beside it,
// never read back from the script, so a wrong sum cannot agree with itself.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const SCRIPT = join(fileURLToPath(new URL('.', import.meta.url)), 'pipeline-usage.mjs');
const root = mkdtempSync(join(tmpdir(), 'pipeline-usage-'));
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
} finally {
  rmSync(root, { recursive: true, force: true });
}

if (failed) {
  console.error(`${failed} of ${cases} pipeline-usage cases failed.`);
  process.exit(1);
}
console.log(`${cases} pipeline-usage cases passed.`);
