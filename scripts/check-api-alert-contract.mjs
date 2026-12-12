// The API error alert and the API that feeds it name the same two values
// (TYRE-507, NFR-OBS-003). api/internal/reqlog/reqlog.go declares the level
// the alert counts as AlertLevel; infra/app.bicep names the API's container
// app; infra/platform.bicep's apiErrorAlert counts rows of that app whose
// parsed level field equals AlertLevel. A drift between them leaves the alert
// watching nothing, or counting another app's lines, with every deploy green.
//
// A lint and not a Go test, because make api-test mounts only api/ into its
// container (Makefile, GO_RUN), so a Go test cannot read infra/. The Go side
// of the level is held to what slog writes by reqlog_test.go, which a Node
// lint cannot read.
// It reads the Go source by line and not by parsing: AlertLevel must sit on a
// line of its own. Text it cannot place is refused. The alert's values are
// read from its own resource block alone, so another rule's filter is never
// mistaken for it.
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const goPath = 'api/internal/reqlog/reqlog.go';
const appPath = 'infra/app.bicep';
const platformPath = 'infra/platform.bicep';

// One value from every match of re in text; a count other than one is a
// problem, never a guess at which match was meant.
function single(text, re, missing, many) {
  const found = [...text.matchAll(re)].map((m) => m[1]);
  if (found.length === 0) return { problem: missing };
  if (found.length > 1) return { problem: many(found.length) };
  return { value: found[0] };
}

const lf = (s) => s.replace(/\r\n/g, '\n');

// From the line starting `resource apiErrorAlert ` to the next line that is
// exactly `}`, or null when the resource is not there.
function alertBlock(platform) {
  const lines = platform.split('\n');
  const start = lines.findIndex((l) => l.startsWith('resource apiErrorAlert '));
  if (start < 0) return null;
  const end = lines.findIndex((l, i) => i > start && l === '}');
  return lines.slice(start, end < 0 ? lines.length : end + 1).join('\n');
}

function read(goSource, appSource, platformSource) {
  const go = lf(goSource);
  const app = lf(appSource);
  const block = alertBlock(lf(platformSource));

  const level = single(
    go,
    /^\s*(?:const\s+)?AlertLevel\s*=\s*"([^"]*)"/gm,
    `${goPath} declares no AlertLevel on a line of its own`,
    (n) => `${goPath} names ${n} declarations of AlertLevel`,
  );
  const apiName = single(
    app,
    /resource\s+api\s+'Microsoft\.App\/containerApps@[^']*'\s*=\s*\{\s*name:\s*'([^']*)'/g,
    `${appPath} declares no container app resource api`,
    (n) => `${appPath} names ${n} container app resources api`,
  );
  const problems = [level.problem, apiName.problem].filter(Boolean);
  if (block === null) {
    problems.push(`${platformPath} declares no apiErrorAlert resource`);
    return { problems };
  }
  const queryApp = single(
    block,
    /ContainerAppName_s\s*==\s*"([^"]*)"/g,
    `${platformPath}: apiErrorAlert's query names no ContainerAppName_s`,
    (n) => `${platformPath}: apiErrorAlert's query names ${n} ContainerAppName_s clauses`,
  );
  const queryLevel = single(
    block,
    /tostring\(\s*\w+\.level\s*\)\s*==\s*"([^"]*)"/g,
    `${platformPath}: apiErrorAlert's query names no parsed level field`,
    (n) => `${platformPath}: apiErrorAlert's query names ${n} parsed level fields`,
  );
  if (queryApp.problem) problems.push(queryApp.problem);
  if (queryLevel.problem) problems.push(queryLevel.problem);
  if (apiName.value !== undefined && queryApp.value !== undefined && apiName.value !== queryApp.value) {
    problems.push(
      `${platformPath}'s apiErrorAlert reads ContainerAppName_s "${queryApp.value}", but ${appPath} names the API "${apiName.value}"`,
    );
  }
  if (level.value !== undefined && queryLevel.value !== undefined && level.value !== queryLevel.value) {
    problems.push(
      `${platformPath}'s apiErrorAlert counts level "${queryLevel.value}", but ${goPath}'s AlertLevel is "${level.value}"`,
    );
  }
  return { problems, level: level.value, app: apiName.value };
}

export function check(goSource, appSource, platformSource) {
  return read(goSource, appSource, platformSource).problems;
}

const args = process.argv.slice(2);

if (args.includes('--self-test')) {
  const go = (level) => ['package reqlog', '', '// AlertLevel is counted by the alert.', `const AlertLevel = "${level}"`, ''].join('\n');
  const app = (name) =>
    ["resource api 'Microsoft.App/containerApps@2024-03-01' = {", `  name: '${name}'`, '  location: location', '}', ''].join('\n');
  const rule = (where) =>
    [
      "resource apiErrorAlert 'Microsoft.Insights/scheduledQueryRules@2023-12-01' = {",
      "  name: 'alert-tyre-api-errors-${env}'",
      '  properties: {',
      `    query: '${where}'`,
      '  }',
      '}',
      '',
    ].join('\n');
  const where = (appName, level) =>
    `ContainerAppConsoleLogs_CL | where ContainerAppName_s == "${appName}" | extend entry = parse_json(Log_s) | where tostring(entry.level) == "${level}"`;
  const daily = [
    "resource dailyJobAlert 'Microsoft.Insights/scheduledQueryRules@2023-12-01' = {",
    "  name: 'alert-tyre-daily-job-${env}'",
    "  query: 'ContainerAppConsoleLogs_CL | where ContainerAppName_s == \"caj-daily-${env}\"'",
    '}',
    '',
  ].join('\n');
  const goodApp = app('ca-api-${env}');
  const goodRule = rule(where('ca-api-${env}', 'ERROR'));
  const cases = [
    ['all three agree', go('ERROR'), goodApp, goodRule, null],
    [
      'all three agree, CR LF line ends',
      go('ERROR').replace(/\n/g, '\r\n'),
      goodApp.replace(/\n/g, '\r\n'),
      goodRule.replace(/\n/g, '\r\n'),
      null,
    ],
    ['the daily rule also filters ContainerAppName_s', go('ERROR'), goodApp, daily + '\n' + goodRule, null],
    ['app.bicep names the API ca-tyre-api-${env}', go('ERROR'), app('ca-tyre-api-${env}'), goodRule, ['ca-tyre-api-${env}', 'ca-api-${env}']],
    ['the query names ca-web-${env}', go('ERROR'), goodApp, rule(where('ca-web-${env}', 'ERROR')), ['ca-web-${env}', 'ca-api-${env}']],
    ['the query level is error', go('ERROR'), goodApp, rule(where('ca-api-${env}', 'error')), ['"error"', '"ERROR"']],
    ['AlertLevel is WARN', go('WARN'), goodApp, goodRule, ['"WARN"', '"ERROR"']],
    [
      'the query matches Log_s has "ERROR"',
      go('ERROR'),
      goodApp,
      rule('ContainerAppConsoleLogs_CL | where ContainerAppName_s == "ca-api-${env}" | where Log_s has "ERROR"'),
      ['names no parsed level field'],
    ],
    ['no apiErrorAlert resource', go('ERROR'), goodApp, daily, ['declares no apiErrorAlert']],
    [
      'two ContainerAppName_s clauses in the block',
      go('ERROR'),
      goodApp,
      rule(where('ca-api-${env}', 'ERROR') + ' | where ContainerAppName_s == "ca-api-${env}"'),
      ['names 2'],
    ],
    ['AlertLevel declared twice', go('ERROR') + 'const AlertLevel = "ERROR"\n', goodApp, goodRule, ['names 2']],
  ];

  const failures = [];
  let refused = 0;
  let passing = 0;
  for (const [label, goSrc, appSrc, platformSrc, expect] of cases) {
    const problems = check(goSrc, appSrc, platformSrc);
    const joined = problems.join('\n');
    if (expect === null) {
      passing++;
      if (problems.length > 0) failures.push(`${label}: expected no problem, got\n${joined}`);
    } else {
      refused++;
      for (const e of expect) {
        if (!joined.includes(e)) failures.push(`${label}: expected '${e}', got\n${joined || '(nothing)'}`);
      }
    }
  }
  if (failures.length > 0) {
    console.error(`api alert contract self-test:\n${failures.join('\n')}`);
    process.exit(1);
  }
  console.log(`api alert contract self-test: ${refused} planted cases refused, ${passing} agreeing sets pass`);
  process.exit(0);
}

const { problems, level, app } = read(
  readFileSync(join(root, goPath), 'utf8'),
  readFileSync(join(root, appPath), 'utf8'),
  readFileSync(join(root, platformPath), 'utf8'),
);
if (problems.length > 0) {
  for (const p of problems) console.error(p);
  console.error('Change both sides together: the alert counts the level the API writes, from the app it is deployed as (TYRE-507).');
  process.exit(1);
}
console.log(`api alert contract: ${platformPath}'s apiErrorAlert counts level "${level}" (${goPath}) from "${app}" (${appPath})`);
