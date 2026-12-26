import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const root = new URL('../', import.meta.url);
const { load } = createRequire(new URL('web/package.json', root))('js-yaml');
const DEPLOY = 'deploy.yml';

const CHOOSE = 'Choose the migrate image';
const APPLY_MIGRATE = 'Apply the migrate template';
const MIGRATE = 'Migrate';
const APPLY_APP = 'Apply the app template';
const MIGRATE_STEPS = [CHOOSE, APPLY_MIGRATE, MIGRATE];
const SKIP = "inputs.image_sha == ''";
const MIGRATE_RUN = 'bash scripts/deploy-migrate.sh "$TARGET"';
const STAGING_IMAGE = 'Image exists';
const PROD_IMAGE = 'Staging passed this image';
const LOGIN = 'az acr login --name "$ACR"';
const pinned = (repo, name) => [
  `bash scripts/deploy-guard.sh image "$ACR.azurecr.io" tyre-${repo} "$IMAGE_SHA" "$RUNNER_TEMP/${repo}-image"`,
  `echo "${name}=$(cat "$RUNNER_TEMP/${repo}-image")" >> "$GITHUB_ENV"`,
];
const tagged = (repo, name) => `echo "${name}=$ACR.azurecr.io/tyre-${repo}:$IMAGE_SHA" >> "$GITHUB_ENV"`;
const PINNED_API = pinned('api', 'API_IMAGE');
const PINNED_MIGRATE = pinned('migrate', 'MIGRATE_IMAGE');
const TAGGED_API = tagged('api', 'API_IMAGE');
const TAGGED_MIGRATE = tagged('migrate', 'MIGRATE_IMAGE');
const inspected = (repo) => [
  `docker buildx imagetools inspect "$ACR.azurecr.io/tyre-${repo}:$IMAGE_SHA" >/dev/null \\`,
  `|| { echo "::error::tyre-${repo}:$IMAGE_SHA is not in $ACR"; exit 1; }`,
];
const NAMES_AN_IMAGE = [
  PINNED_API[1],
  TAGGED_API,
  PINNED_MIGRATE[1],
  TAGGED_MIGRATE,
  'push_once "$ACR.azurecr.io/tyre-api:$IMAGE_SHA" api \\',
  'push_once "$ACR.azurecr.io/tyre-migrate:$IMAGE_SHA" db -f db/migrate.Dockerfile',
  ...inspected('api'),
  ...inspected('migrate'),
];
const IMAGE_CHOSEN = /^\[ -n "\$\{(API|MIGRATE)_IMAGE:-\}" \] \|\| \{ echo "::error::[\w $]*"; exit 1; \}$/;
const IMAGE_NAME = /\b(API|MIGRATE)_IMAGE\b|\btyre-(api|migrate)[:@]/;
const AZ_USED =
  'acr login|deployment group create|containerapp show|postgres flexible-server (show|start)|staticwebapp (show|secrets list)';
const IMAGE_SET = new RegExp(`\\b(api|migrate)Image\\b|--image\\b|\\baz\\s+(?!\\s|(${AZ_USED})\\b)`);
const STATUS_FN = /\b(always|failure|cancelled|success)\s*\(/;
const PACKAGE_MANAGER = /\b(npm|npx|pnpm|yarn|corepack|make)\b/;

const linesOf = (text) =>
  String(text)
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '');

function texts(node) {
  if (Array.isArray(node)) return node.flatMap(texts);
  if (node !== null && typeof node === 'object') return Object.entries(node).flatMap(([k, v]) => [k, ...texts(v)]);
  return linesOf(node).filter((l) => !l.startsWith('#'));
}

const grantsToken = (permissions) => permissions === 'write-all' || permissions?.['id-token'] === 'write';

function deployProblems(workflow) {
  const job = workflow.jobs?.api;
  if (!job) return ['no api job'];
  const steps = job.steps ?? [];
  const problems = [];
  const named = (name) => {
    const found = steps.filter((s) => s.name === name);
    if (found.length !== 1) problems.push(`the api job must name '${name}' exactly once`);
    return found[0] ?? {};
  };
  const chosenBy = (name, condition) => {
    const step = named(name);
    if (step.if !== condition) problems.push(`'${name}' must carry exactly if: ${condition}`);
    return linesOf(step.run ?? '').join('\n');
  };

  if (chosenBy(PROD_IMAGE, "inputs.target == 'prod'") !== [LOGIN, ...PINNED_API].join('\n')) {
    problems.push(`'${PROD_IMAGE}' must take API_IMAGE only from the file that deploy-guard.sh image writes`);
  }
  if (!chosenBy(STAGING_IMAGE, "inputs.target == 'staging'").split('\n').includes(TAGGED_API)) {
    problems.push(`'${STAGING_IMAGE}' must be the step that takes API_IMAGE from the tag`);
  }
  const [prod, staging, ...rest] = chosenBy(CHOOSE, SKIP).split('\nelse\n');
  if (
    rest.length > 0 ||
    prod !== [LOGIN, 'if [ "$TARGET" = prod ]; then', ...PINNED_MIGRATE].join('\n') ||
    !staging?.endsWith(`${TAGGED_MIGRATE}\nfi`)
  ) {
    problems.push(`'${CHOOSE}' must take MIGRATE_IMAGE on prod only from the file that deploy-guard.sh image writes`);
  }
  const once = new Set(NAMES_AN_IMAGE);
  for (const text of texts(workflow)) {
    if (IMAGE_SET.test(text)) {
      problems.push(`this line can set an image past the parameter files, or uses az in a way AZ_USED does not list: '${text}'`);
    } else if (IMAGE_NAME.test(text) && !IMAGE_CHOSEN.test(text) && !once.delete(text)) {
      problems.push(`this line names an image outside the steps that choose it: '${text}'`);
    }
  }

  const order = [...MIGRATE_STEPS, APPLY_APP].map((name) => steps.indexOf(named(name)));
  if (order.some((at, i) => i > 0 && at <= order[i - 1])) {
    problems.push(`the api job must run '${CHOOSE}', '${APPLY_MIGRATE}' and '${MIGRATE}' in that order, before '${APPLY_APP}'`);
  }
  for (const [name, step] of [['the api job', job], ...MIGRATE_STEPS.map((n) => [`'${n}'`, named(n)])]) {
    if ('continue-on-error' in step) problems.push(`continue-on-error on ${name} would let the app template apply after a failed migrate`);
    if (step !== job && step.if !== SKIP) problems.push(`${name} must carry exactly if: ${SKIP}, so only a rollback skips it`);
  }
  if (named(MIGRATE).run !== MIGRATE_RUN) problems.push(`'${MIGRATE}' must run exactly ${MIGRATE_RUN}, on one line`);
  for (const step of steps.slice(order[2] + 1)) {
    if (STATUS_FN.test(step.if ?? '')) {
      problems.push(`'${step.name ?? 'a step'}' runs after '${MIGRATE}' with a status function in its if:, which can run it after a red migrate`);
    }
  }
  return problems;
}

function check(file, text) {
  let workflow;
  try {
    workflow = load(text);
  } catch (err) {
    return [`${file}: cannot be read: ${err.message}`];
  }
  const problems = [];
  const jobs = Object.entries(workflow?.jobs ?? {}).map(([id, job]) => [id, job ?? {}]);
  if (jobs.length === 0) problems.push('no jobs');
  if (workflow?.permissions === undefined) {
    problems.push("no workflow-level permissions: key, so a job without its own inherits the caller's or the repository's");
  }
  if (grantsToken(workflow?.permissions)) problems.push('id-token: write at workflow level reaches every job; grant it per job');
  for (const [id, job] of jobs) {
    if (job['runs-on'] === undefined && job.uses === undefined) problems.push(`job '${id}' has neither runs-on nor uses`);
    if (job['runs-on'] !== undefined && !job['timeout-minutes']) {
      problems.push(`job '${id}' has no job-level timeout-minutes; give it at least twice its slowest passing run`);
    }
    const tool = grantsToken(job.permissions ?? workflow.permissions) && PACKAGE_MANAGER.exec(texts(job).join('\n'));
    if (tool) problems.push(`job '${id}' grants id-token: write and runs ${tool[1]}; build in a job without the token`);
  }
  if (file === DEPLOY) problems.push(...deployProblems(workflow));
  return [...new Set(problems)].map((p) => `${file}: ${p}`);
}

if (process.argv.includes('--self-test')) {
  const wf = (jobs, permissions = { contents: 'read' }) => JSON.stringify({ on: 'push', permissions, jobs });
  const job = (...steps) => ({ 'runs-on': 'ubuntu-latest', 'timeout-minutes': 5, steps });
  const holder = (...steps) => ({ ...job(...steps), permissions: { 'id-token': 'write' } });
  const run = (command) => ({ run: command });
  const noTime = { 'runs-on': 'ubuntu-latest', steps: [] };
  const yaml = (...lines) => ['on: push', 'permissions: { contents: read }', 'jobs:', ...lines].join('\n');
  const webRuns = (...lines) => yaml('  web:', '    runs-on: ubuntu-latest', '    timeout-minutes: 5', ...lines);
  const npm = "job 'web' grants id-token: write and runs npm";
  const slow = "job 'web' has no job-level timeout-minutes";

  const step = (name, command, more) => ({ name, run: command, ...more });
  const skip = { if: SKIP };
  const chosen = [
    step(STAGING_IMAGE, [LOGIN, TAGGED_API].join('\n'), { if: "inputs.target == 'staging'" }),
    step(PROD_IMAGE, [LOGIN, ...PINNED_API].join('\n'), { if: "inputs.target == 'prod'" }),
    step(CHOOSE, [LOGIN, 'if [ "$TARGET" = prod ]; then', ...PINNED_MIGRATE, 'else', TAGGED_MIGRATE, 'fi'].join('\n'), skip),
  ];
  const template = step(APPLY_MIGRATE, 'az deployment group create', skip);
  const migrate = (more, command = MIGRATE_RUN) => step(MIGRATE, command, { ...skip, ...more });
  const app = (more) => step(APPLY_APP, 'az deployment group create', more);
  const deploy = (steps, more) => wf({ api: { ...job(...steps), ...more }, web: job(run('true')) });
  const good = [...chosen, template, migrate(), app()];
  const also = (command, more) => deploy([...good, { ...run(command), ...more }]);
  const swapped = (at, from, to) => {
    const text = JSON.stringify(good[at]);
    const [a, b] = [from, to].map((s) => JSON.stringify(s).slice(1, -1));
    if (!text.includes(a)) throw new Error(`self-test: '${from}' is not in the good job`);
    return deploy(good.with(at, JSON.parse(text.replace(a, () => b))));
  };
  const outside = 'names an image outside the steps that choose it';
  const past = 'can set an image past the parameter files';
  const only = (name) => `'${name}' must carry exactly if`;

  const cases = [
    ['a job with a time limit', 'a.yml', wf({ web: job(run('true')) })],
    ['a time limit from an input', 'a.yml', wf({ web: { ...noTime, 'timeout-minutes': '${{ inputs.t }}' } })],
    ['a call of another workflow, with the token', 'a.yml', wf({ web: { uses: './x.yml', permissions: { 'id-token': 'write' } } })],
    ['no time limit', 'a.yml', wf({ web: noTime }), slow],
    ['a second job with no time limit', 'a.yml', wf({ first: job(), web: noTime }), slow],
    ['a time limit on a step only', 'a.yml', wf({ web: { ...noTime, steps: [{ run: 'true', 'timeout-minutes': 5 }] } }), slow],
    ['a time limit in a comment', 'a.yml', yaml('  web:', '    runs-on: x', '    # timeout-minutes: 5', '    steps: []'), slow],
    ['another indent, a quoted id and CR LF', 'a.yml', yaml("    'web':", '        runs-on: x', '        steps: []').replaceAll('\n', '\r\n'), slow],
    ['neither runs-on nor uses', 'a.yml', wf({ web: { steps: [] } }), 'neither runs-on nor uses'],
    ['no jobs', 'a.yml', 'on: push', 'no jobs'],
    ['a file that is not YAML', 'a.yml', 'jobs: [', 'cannot be read'],

    ['npm in a job without the token', 'a.yml', wf({ web: job(run('npm ci')), api: holder(run('az account show')) })],
    ['npm in a comment of a job with the token', 'a.yml', webRuns('    permissions: { id-token: write }', '    # npm ci', '    steps:', '      - run: |', '          # npm ci', '          true')],
    ['id-token: none', 'a.yml', wf({ web: { ...job(run('npm ci')), permissions: { 'id-token': 'none' } } })],
    ...['npm ci', 'npx vite build', 'pnpm install', 'yarn', 'corepack enable', 'make web-bundle'].map((command) => [
      `the token beside ${command}`,
      'a.yml',
      wf({ web: holder(run(command)) }),
      `job 'web' grants id-token: write and runs ${command.split(' ')[0]}`,
    ]),
    ['the token beside an npm cache', 'a.yml', wf({ web: holder({ uses: 'actions/setup-node@x', with: { cache: 'npm' } }) }), npm],
    ['write-all on the job', 'a.yml', wf({ web: { ...job(run('npm ci')), permissions: 'write-all' } }), npm],
    ['no permissions on the workflow', 'a.yml', JSON.stringify({ jobs: { web: job() } }), 'no workflow-level permissions: key'],
    ['the token on the workflow', 'a.yml', wf({ web: job(run('npm ci')) }, { 'id-token': 'write' }), 'at workflow level', npm],
    ['write-all on the workflow', 'a.yml', wf({ web: job() }, 'write-all'), 'at workflow level'],
    ['the token as an alias', 'a.yml', webRuns('    env: { x: &w write }', '    permissions: { id-token: *w }', '    steps: [{ run: npm ci }]'), npm],
    ['the token as an aliased key', 'a.yml', webRuns('    env: { x: &k id-token }', '    permissions: { *k : write }', '    steps: [{ run: npm ci }]'), npm],
    ['the token as a merge key', 'a.yml', webRuns('    env: &t { id-token: write }', '    permissions: { <<: *t }', '    steps: [{ run: npm ci }]'), npm],
    ['npm as an alias', 'a.yml', webRuns('    env: { x: &c npm ci }', '    permissions: { id-token: write }', '    steps: [{ run: *c }]'), npm],

    ['a good deploy', DEPLOY, deploy(good)],
    ['a step that tests that an image was chosen', DEPLOY, also('[ -n "${API_IMAGE:-}" ] || { echo "::error::no image was chosen for $TARGET"; exit 1; }')],
    ['a step that pushes the API image', DEPLOY, also(NAMES_AN_IMAGE[4])],
    ['two steps that push the API image', DEPLOY, also(`${NAMES_AN_IMAGE[4]}\n${NAMES_AN_IMAGE[4]}`), outside],
    ['a step that reads the container app', DEPLOY, also('az containerapp show -g "$RG" -n "$APP" -o tsv')],
    ['no api job', DEPLOY, wf({ web: job() }), 'no api job'],
    ['the app before the migrate', DEPLOY, deploy([...chosen, template, app(), migrate()]), 'in that order'],
    ['Migrate in another job only', DEPLOY, wf({ api: job(...chosen, template, app()), web: job(migrate()) }), `must name '${MIGRATE}' exactly once`],
    ['Migrate twice', DEPLOY, deploy([...good, migrate()]), `must name '${MIGRATE}' exactly once`],
    ['continue-on-error: false on Migrate', DEPLOY, deploy(good.with(4, migrate({ 'continue-on-error': false }))), "continue-on-error on 'Migrate'"],
    ['continue-on-error on the job', DEPLOY, deploy(good, { 'continue-on-error': true }), 'continue-on-error on the api job'],
    ['a migrate template that a rollback runs', DEPLOY, deploy(good.with(3, step(APPLY_MIGRATE, 'true'))), only(APPLY_MIGRATE)],
    ['if: always() on Migrate', DEPLOY, deploy(good.with(4, migrate({ if: 'always()' }))), only(MIGRATE)],
    ...['echo skipped', `${MIGRATE_RUN} || true`, `${MIGRATE_RUN}\ntrue`].map((command) => [
      `Migrate runs ${JSON.stringify(command)}`,
      DEPLOY,
      deploy(good.with(4, migrate({}, command))),
      'must run exactly',
    ]),
    ...['always()', 'failure()', '${{ !cancelled() }}'].map((condition) => [
      `if: ${condition} after Migrate`,
      DEPLOY,
      deploy(good.with(5, app({ if: condition }))),
      'status function',
    ]),
    ['production takes the API image from the tag', DEPLOY, swapped(1, PINNED_API[1], TAGGED_API), `'${PROD_IMAGE}' must take API_IMAGE only`],
    ['production does not ask the guard', DEPLOY, swapped(1, PINNED_API[0], 'true'), `'${PROD_IMAGE}' must take API_IMAGE only`],
    ['production takes the migrate image from the tag', DEPLOY, swapped(2, PINNED_MIGRATE[1], TAGGED_MIGRATE), `'${CHOOSE}' must take MIGRATE_IMAGE on prod only`],
    ['the tag branch runs on production too', DEPLOY, swapped(2, '= prod ]', '= other ]'), `'${CHOOSE}' must take MIGRATE_IMAGE on prod only`],
    ['the tagged API image on every target', DEPLOY, swapped(0, "inputs.target == 'staging'", 'true'), only(STAGING_IMAGE)],
    ['the pinned API image not on production', DEPLOY, swapped(1, "inputs.target == 'prod'", "inputs.target == 'staging'"), only(PROD_IMAGE)],
    ['a step sets a chosen image in its env', DEPLOY, also('true', { env: { MIGRATE_IMAGE: 'x' } }), outside],
    ...[
      TAGGED_API,
      'export API_IMAGE=x',
      '[ -n "${API_IMAGE:-}" ] || API_IMAGE=x',
      'X="$ACR.azurecr.io/tyre-api:$IMAGE_SHA"',
      'X="$ACR.azurecr.io/tyre-migrate@$D"',
    ].map((command) => [`a later step runs ${command}`, DEPLOY, also(command), outside]),
    ...[
      'az deployment group create \\\n  -p apiImage="$X"',
      'az deployment group create -p migrateImage="$X"',
      'az containerapp update --yaml x.yml',
      'az \\\n  containerapp update --yaml x.yml',
      'az resource update --ids "$X"',
      'az bicep install --version v1.2.3',
      '"$cmd" \\\n  --image "$X"',
    ].map((command) => [`a later step runs ${JSON.stringify(command)}`, DEPLOY, also(command), past]),
  ];
  const failures = [];
  for (const [label, file, text, ...wants] of cases) {
    const said = check(file, text).join('\n');
    if (wants.length === 0 ? said !== '' : !wants.every((w) => said.includes(w))) {
      failures.push(`${label}: wanted ${wants.join(' and ') || 'no problem'}, got\n${said || '(nothing)'}`);
    }
  }
  if (failures.length > 0) {
    console.error(`workflows self-test:\n${failures.join('\n')}`);
    process.exit(1);
  }
  const passing = cases.filter((c) => c.length === 3).length;
  console.log(`workflows self-test: ${cases.length - passing} planted cases refused, ${passing} good workflows pass`);
  process.exit(0);
}

const dir = new URL('.github/workflows/', root);
const files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));
const problems = files.flatMap((f) => check(f, readFileSync(new URL(f, dir), 'utf8')));
if (!files.includes(DEPLOY)) problems.push(`no ${DEPLOY}`);
if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`workflows: ${files.length} files. Every job has a time limit, none that holds the deploy token runs a package manager, and ${DEPLOY} migrates before the app and takes production images only from deploy-guard.sh`);
