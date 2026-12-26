import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ALERTS = 'infra/platform.bicep';
const APP = 'infra/app.bicep';
const JOB_LOG = 'api/internal/job/log.go';
const REQUEST_LOG = 'api/internal/reqlog/reqlog.go';

const goConstant = (name) => new RegExp(`^\\s*(?:const\\s+)?${name}\\s*=\\s*"([^"]*)"`, 'gm');
const logField = (name) => new RegExp(`tostring\\(\\s*\\w+\\.${name}\\s*\\)\\s*==\\s*"([^"]*)"`, 'g');

const CONTRACTS = [
  { alert: 'dailyJobAlert', clause: 'the log field job', query: logField('job'), file: JOB_LOG, name: 'Name', declared: goConstant('Name') },
  {
    alert: 'dailyJobAlert',
    clause: 'the log field event',
    query: logField('event'),
    file: JOB_LOG,
    name: 'EventSucceeded',
    declared: goConstant('EventSucceeded'),
  },
  {
    alert: 'apiErrorAlert',
    clause: 'the log field level',
    query: logField('level'),
    file: REQUEST_LOG,
    name: 'AlertLevel',
    declared: goConstant('AlertLevel'),
  },
  {
    alert: 'apiErrorAlert',
    clause: 'ContainerAppName_s',
    query: /ContainerAppName_s\s*==\s*"([^"]*)"/g,
    file: APP,
    name: "the container app api's name",
    declared: /resource\s+api\s+'Microsoft\.App\/containerApps@[^']*'\s*=\s*\{\s*name:\s*'([^']*)'/g,
  },
];

function resourceBlock(bicep, name) {
  const lines = bicep.split('\n');
  const start = lines.findIndex((l) => l.startsWith(`resource ${name} `));
  if (start < 0) return null;
  const end = lines.findIndex((l, i) => i > start && l === '}');
  return lines.slice(start, end < 0 ? lines.length : end + 1).join('\n');
}

function check(read) {
  const lf = (path) => read(path).replace(/\r\n/g, '\n');
  const problems = [];
  const agreed = [];
  const single = (text, pattern, where) => {
    const found = [...text.matchAll(pattern)].map((m) => m[1]);
    if (found.length !== 1) problems.push(`${where} is written ${found.length} times, and must be written once`);
    return found.length === 1 ? found[0] : undefined;
  };
  for (const { alert, clause, query, file, name, declared } of CONTRACTS) {
    const block = resourceBlock(lf(ALERTS), alert);
    if (block === null) {
      problems.push(`${ALERTS} declares no ${alert} resource`);
      continue;
    }
    const waitsFor = single(block, query, `${ALERTS}: ${clause} in ${alert}'s query`);
    const written = single(lf(file), declared, `${file}: ${name}`);
    if (waitsFor === undefined || written === undefined) continue;
    if (waitsFor !== written) {
      problems.push(`${ALERTS}: ${alert} waits for ${clause} "${waitsFor}", but in ${file} ${name} is "${written}"`);
    } else {
      agreed.push(`${alert} ${clause} "${written}"`);
    }
  }
  return { problems: [...new Set(problems)], agreed };
}

if (process.argv.includes('--self-test')) {
  const good = {
    [JOB_LOG]: [
      'package job',
      'const (',
      '\tName           = "daily" // the `job` field',
      '\tEventStarted   = "daily_job_started"',
      '\tEventSucceeded = "daily_job_succeeded"',
      ')',
      '',
    ].join('\n'),
    [REQUEST_LOG]: 'package reqlog\n\n// AlertLevel is counted by the alert.\nconst AlertLevel = "ERROR"\n',
    [APP]: "resource api 'Microsoft.App/containerApps@2024-03-01' = {\n  name: 'ca-api-${env}'\n  location: location\n}\n",
    [ALERTS]: [
      "resource dailyJobAlert 'Microsoft.Insights/scheduledQueryRules@2023-12-01' = {",
      "  query: '''",
      'ContainerAppConsoleLogs_CL',
      '| where tostring(entry.job) == "daily" and tostring(entry.event) == "daily_job_succeeded"',
      "'''",
      '}',
      '',
      "resource apiErrorAlert 'Microsoft.Insights/scheduledQueryRules@2023-12-01' = {",
      `  query: 'ContainerAppConsoleLogs_CL | where ContainerAppName_s == "ca-api-\${env}" | where tostring(entry.level) == "ERROR"'`,
      '}',
      '',
    ].join('\n'),
  };
  const failures = [];
  let refused = 0;
  const said = (files) => check((path) => files[path]).problems.join('\n');
  const passes = (label, files) => {
    if (said(files) !== '') failures.push(`${label}: expected no problem, got\n${said(files)}`);
  };
  const refuses = (label, files, ...wants) => {
    refused += 1;
    const got = said(files);
    for (const want of wants) if (!got.includes(want)) failures.push(`${label}: expected '${want}', got\n${got || '(nothing)'}`);
  };
  const swap = (file, from, to) => {
    if (good[file].split(from).length !== 2) throw new Error(`self-test: '${from}' is not once in ${file}`);
    return { ...good, [file]: good[file].replace(from, () => to) };
  };

  passes('every name agrees', good);
  passes('CR LF line ends', Object.fromEntries(Object.entries(good).map(([path, text]) => [path, text.replace(/\n/g, '\r\n')])));
  passes('a constant declared alone', { ...good, [JOB_LOG]: 'const Name = "daily"\nconst EventSucceeded = "daily_job_succeeded"\n' });
  passes('another alert filters the same fields', {
    ...good,
    [ALERTS]: `${good[ALERTS]}resource other 'x' = {\n  query: 'ContainerAppName_s == "x" and tostring(entry.level) == "x" and tostring(entry.job) == "x"'\n}\n`,
  });

  for (const { alert, clause, query, file, name, declared } of CONTRACTS) {
    const inQuery = [...good[ALERTS].matchAll(query)][0][0];
    const inFile = [...good[file].matchAll(declared)][0][0];
    const value = [...good[file].matchAll(declared)][0][1];
    const row = `${alert}, ${clause}`;
    refuses(`${row}: the query waits for another`, swap(ALERTS, inQuery, inQuery.replace(value, 'planted')), alert, clause, name, '"planted"', `"${value}"`);
    refuses(`${row}: the source writes another`, swap(file, inFile, inFile.replace(value, 'planted')), alert, clause, name, '"planted"', `"${value}"`);
    refuses(`${row}: not in the query`, swap(ALERTS, inQuery, `Log_s has "${value}"`), `${clause} in ${alert}'s query is written 0 times`);
    refuses(`${row}: twice in the query`, swap(ALERTS, inQuery, `${inQuery} and ${inQuery}`), `${clause} in ${alert}'s query is written 2 times`);
    refuses(`${row}: not in the source`, swap(file, inFile, ''), `${file}: ${name} is written 0 times`);
    refuses(`${row}: twice in the source`, { ...good, [file]: `${good[file]}\n${inFile}\n` }, `${file}: ${name} is written 2 times`);
    refuses(`${row}: no such alert`, swap(ALERTS, `resource ${alert} `, 'resource gone '), `declares no ${alert} resource`);
  }

  if (failures.length > 0) {
    console.error(`infra contract self-test:\n${failures.join('\n')}`);
    process.exit(1);
  }
  console.log(`infra contract self-test: ${refused} planted cases refused over ${CONTRACTS.length} names`);
  process.exit(0);
}

const { problems, agreed } = check((path) => readFileSync(join(root, path), 'utf8'));
if (problems.length > 0) {
  for (const p of problems) console.error(p);
  console.error('Change both sides together: an alert that waits for a name nothing writes is silent, or fires for nothing.');
  process.exit(1);
}
console.log(`infra contract: the alerts wait for what is written: ${agreed.join(', ')}`);
