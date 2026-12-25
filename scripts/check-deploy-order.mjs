import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const workflow = '.github/workflows/deploy.yml';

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
const IMAGE_NAME = /\b(API|MIGRATE)_IMAGE\b/;
const IMAGE_CHOSEN = /^\[ -n "\$\{(API|MIGRATE)_IMAGE:-\}" \] \|\| \{ echo "::error::[\w $]*"; exit 1; \}$/;
const IMAGE_REF = /\btyre-(api|migrate)[:@]/;
const IMAGE_SET = /\b(api|migrate)Image\b|--image\b|\baz\s+containerapp\s+(?!\s|show\b)/;
const inspected = (repo) => [
  `docker buildx imagetools inspect "$ACR.azurecr.io/tyre-${repo}:$IMAGE_SHA" >/dev/null \\`,
  `|| { echo "::error::tyre-${repo}:$IMAGE_SHA is not in $ACR"; exit 1; }`,
];
const BUILT = [
  'push_once "$ACR.azurecr.io/tyre-api:$IMAGE_SHA" api \\',
  'push_once "$ACR.azurecr.io/tyre-migrate:$IMAGE_SHA" db -f db/migrate.Dockerfile',
];
const STATUS_FN = /\b(always|failure|cancelled|success)\s*\(/;

const unquote = (v) => {
  const m = /^(['"])(.*)\1$/.exec(v);
  return m === null ? v : m[2];
};
const blank = (line) => /^\s*(#.*)?$/.test(line);
const indentOf = (line) => /^ */.exec(line)[0].length;

function readApiJob(lines, file, problems) {
  let inJobs = false;
  let start = -1;
  let end = lines.length;
  lines.forEach((line, i) => {
    if (start >= 0 && end === lines.length && i > start && !blank(line) && indentOf(line) <= 2) end = i;
    if (blank(line)) return;
    if (/^\S/.test(line)) {
      inJobs = /^jobs:\s*(#.*)?$/.test(line);
      return;
    }
    if (inJobs && start < 0 && /^ {2}api:\s*(#.*)?$/.test(line)) start = i;
  });
  if (start < 0) {
    problems.push(`${file}: no api job at the two-space job indent`);
    return null;
  }
  const jobKeys = [];
  const steps = [];
  let stepsLine = -1;
  let itemIndent = -1;
  let step = null;
  for (let i = start + 1; i < end; i++) {
    const line = lines[i];
    if (blank(line)) continue;
    const n = i + 1;
    const ind = indentOf(line);
    if (ind === 4) {
      step = null;
      const m = /^ {4}([A-Za-z_-]+):/.exec(line);
      if (m === null) {
        problems.push(`${file}:${n}: a line in the api job this check cannot place: '${line.trim()}'`);
        continue;
      }
      jobKeys.push({ key: m[1], line: n });
      if (m[1] === 'steps') stepsLine = n;
      continue;
    }
    if (stepsLine < 0 || jobKeys[jobKeys.length - 1].key !== 'steps') continue;
    const item = /^( *)- (.*)$/.exec(line);
    if (item !== null && (itemIndent < 0 || item[1].length === itemIndent)) {
      itemIndent = item[1].length;
      step = { line: n, keys: [] };
      steps.push(step);
      readKey(item[2], n, itemIndent + 2, step, lines, i, file, problems);
      continue;
    }
    if (step === null || ind <= itemIndent) {
      problems.push(`${file}:${n}: a line in the api job's steps this check cannot place: '${line.trim()}'`);
      continue;
    }
    if (ind === itemIndent + 2) readKey(line.trim(), n, ind, step, lines, i, file, problems);
  }
  return { start: start + 1, jobKeys, steps };
}

function readKey(text, n, ind, step, lines, i, file, problems) {
  const m = /^([A-Za-z_-]+):\s?(.*)$/.exec(text);
  if (m === null) {
    problems.push(`${file}:${n}: a step key this check cannot read: '${text}'`);
    return;
  }
  let value = m[2].replace(/\s+#.*$/, '').trim();
  const block = /^[|>][-+]?$/.test(value);
  if (block) {
    const body = [];
    for (let j = i + 1; j < lines.length; j++) {
      if (!blank(lines[j]) && indentOf(lines[j]) <= ind) break;
      body.push(lines[j].trim());
    }
    value = body.filter((l) => l !== '').join('\n');
  }
  step.keys.push({ key: m[1], value: block ? value : unquote(value), block, line: n });
  if (m[1] === 'name') step.name = unquote(value);
}

function imageProblems(lines, steps, file) {
  const problems = [];
  const body = (name, condition) => {
    const found = steps.filter((s) => s.name === name);
    if (found.length !== 1) {
      problems.push(`${file}: the api job must name '${name}' exactly once`);
      return '';
    }
    const values = (key) => found[0].keys.filter((k) => k.key === key).map((k) => k.value);
    if (values('if').join('\n') !== condition) {
      problems.push(`${file}:${found[0].line}: '${name}' must carry exactly if: ${condition}`);
    }
    return values('run').join('\n');
  };

  if (body(PROD_IMAGE, "inputs.target == 'prod'") !== [LOGIN, ...PINNED_API].join('\n')) {
    problems.push(`${file}: '${PROD_IMAGE}' must take API_IMAGE only from the file that deploy-guard.sh image writes`);
  }
  if (!body(STAGING_IMAGE, "inputs.target == 'staging'").split('\n').includes(TAGGED_API)) {
    problems.push(`${file}: '${STAGING_IMAGE}' must be the step that takes API_IMAGE from the tag`);
  }
  const [prod, staging, ...rest] = body(CHOOSE, SKIP).split(/\nelse\n/);
  if (
    rest.length > 0 ||
    prod !== [LOGIN, 'if [ "$TARGET" = prod ]; then', ...PINNED_MIGRATE].join('\n') ||
    !staging?.endsWith(`${TAGGED_MIGRATE}\nfi`)
  ) {
    problems.push(
      `${file}: '${CHOOSE}' must take MIGRATE_IMAGE on prod only from the file that deploy-guard.sh image writes`,
    );
  }

  const once = new Set([
    PINNED_API[1],
    TAGGED_API,
    PINNED_MIGRATE[1],
    TAGGED_MIGRATE,
    ...BUILT,
    ...inspected('api'),
    ...inspected('migrate'),
  ]);
  lines.forEach((line, i) => {
    const text = line.trim();
    if (blank(line)) return;
    if (IMAGE_SET.test(text)) {
      problems.push(`${file}:${i + 1}: this line can set an image past the parameter files: '${text}'`);
    } else if ((IMAGE_NAME.test(text) || IMAGE_REF.test(text)) && !IMAGE_CHOSEN.test(text) && !once.delete(text)) {
      problems.push(`${file}:${i + 1}: this line names an image outside the steps that choose it: '${text}'`);
    }
  });
  return problems;
}

export function check(text, file = workflow) {
  const problems = [];
  const lines = text.split(/\r?\n/);
  const job = readApiJob(lines, file, problems);
  if (job === null) return problems;
  problems.push(...imageProblems(lines, job.steps, file));

  for (const k of job.jobKeys) {
    if (k.key === 'continue-on-error') {
      problems.push(`${file}:${k.line}: continue-on-error on the api job would let it pass a failed migrate (TYRE-434)`);
    }
  }

  const at = new Map();
  for (const name of [...MIGRATE_STEPS, APPLY_APP]) {
    const found = job.steps.map((s, i) => [s, i]).filter(([s]) => s.name === name);
    if (found.length === 0) problems.push(`${file}: the api job has no step named '${name}'`);
    else if (found.length > 1) problems.push(`${file}:${found[1][0].line}: the api job names '${name}' more than once`);
    else at.set(name, found[0][1]);
  }
  if (at.size < 4) return problems;

  const order = MIGRATE_STEPS.map((n) => at.get(n));
  if (!(order[0] < order[1] && order[1] < order[2] && order[2] < at.get(APPLY_APP))) {
    problems.push(
      `${file}: the api job must run '${CHOOSE}', '${APPLY_MIGRATE}' and '${MIGRATE}' in that order, before '${APPLY_APP}'`,
    );
  }

  for (const name of MIGRATE_STEPS) {
    const step = job.steps[at.get(name)];
    const ifs = step.keys.filter((k) => k.key === 'if');
    if (ifs.length !== 1 || ifs[0].block || ifs[0].value !== SKIP) {
      problems.push(`${file}:${step.line}: '${name}' must carry exactly if: ${SKIP}, so only a rollback skips it`);
    }
    for (const k of step.keys) {
      if (k.key === 'continue-on-error') {
        problems.push(`${file}:${k.line}: continue-on-error on '${name}' would let the app template apply after it fails`);
      }
    }
  }

  const migrate = job.steps[at.get(MIGRATE)];
  const runs = migrate.keys.filter((k) => k.key === 'run');
  if (runs.length !== 1 || runs[0].block || runs[0].value !== MIGRATE_RUN) {
    problems.push(`${file}:${migrate.line}: '${MIGRATE}' must run exactly ${MIGRATE_RUN}, on one line`);
  }

  job.steps.slice(at.get(MIGRATE) + 1).forEach((step) => {
    for (const k of step.keys) {
      if (k.key !== 'if') continue;
      if (k.block || STATUS_FN.test(k.value)) {
        problems.push(
          `${file}:${k.line}: '${step.name ?? 'a step'}' runs after '${MIGRATE}' with a status function in its if:, which can run it after a red migrate`,
        );
      }
    }
  });
  return problems;
}

const args = process.argv.slice(2);

if (args.includes('--self-test')) {
  const step = (name, ...rest) => [`      - name: ${name}`, ...rest.map((l) => `        ${l}`)];
  const job = (steps, jobExtra = []) =>
    [
      'on: workflow_call',
      'jobs:',
      '  api:',
      '    runs-on: ubuntu-latest',
      '    timeout-minutes: 80',
      ...jobExtra,
      '    steps:',
      '      - uses: actions/checkout@x # pinned',
      ...steps,
      '  web:',
      '    needs: [api]',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - run: true',
      '',
    ].join('\n');
  const block = (...body) => ['run: |', ...body.map((l) => `  ${l}`)];
  const choose = () => [
    ...step(STAGING_IMAGE, "if: inputs.target == 'staging'", ...block(LOGIN, TAGGED_API)),
    ...step(PROD_IMAGE, "if: inputs.target == 'prod'", ...block(LOGIN, ...PINNED_API)),
    ...step(
      CHOOSE,
      `if: ${SKIP}`,
      ...block(
        LOGIN,
        'if [ "$TARGET" = prod ]; then',
        ...PINNED_MIGRATE.map((l) => `  ${l}`),
        'else',
        `  ${TAGGED_MIGRATE}`,
        'fi',
      ),
    ),
  ];
  const applyM = (...x) => step(APPLY_MIGRATE, `if: ${SKIP}`, 'run: az deployment group create', ...x);
  const mig = (...x) => step(MIGRATE, `if: ${SKIP}`, `run: ${MIGRATE_RUN}`, ...x);
  const applyA = (...x) => step(APPLY_APP, 'env:', '  X: y', 'run: |', '  az deployment group create', ...x);
  const gate = (...x) => step('Gate', 'run: bash scripts/deploy-gate.sh', ...x);
  const good = [...choose(), ...applyM(), ...mig(), ...applyA(), ...gate()];
  const edited = (from, to) => {
    const text = job(good);
    if (text.split(from).length !== 2) throw new Error(`self-test: '${from}' is not in the good job once`);
    return text.replace(from, () => to);
  };
  const outside = 'names an image outside the steps that choose it';
  const past = 'can set an image past the parameter files';

  const cases = [
    ['a good job', job(good), null],
    ['migrate after the app template', job([...choose(), ...applyM(), ...applyA(), ...mig(), ...gate()]), 'in that order'],
    ['continue-on-error: false on Migrate', job([...choose(), ...applyM(), ...mig('continue-on-error: false'), ...applyA(), ...gate()]), "continue-on-error on 'Migrate'"],
    ['continue-on-error on the job', job(good, ['    continue-on-error: true']), 'on the api job'],
    [
      'a migrate step without the rollback skip is refused',
      job([...choose(), ...step(APPLY_MIGRATE, 'run: az deployment group create'), ...mig(), ...applyA(), ...gate()]),
      `'${APPLY_MIGRATE}' must carry exactly if`,
    ],
    [
      'if: always() on Migrate',
      job([...choose(), ...applyM(), ...step(MIGRATE, 'if: always()', `run: ${MIGRATE_RUN}`), ...applyA(), ...gate()]),
      `'${MIGRATE}' must carry exactly if`,
    ],
    [
      'a Migrate that runs something else',
      job([...choose(), ...applyM(), ...step(MIGRATE, `if: ${SKIP}`, 'run: echo skipped'), ...applyA(), ...gate()]),
      'must run exactly',
    ],
    [
      'a Migrate whose call ends in || true',
      job([...choose(), ...applyM(), ...step(MIGRATE, `if: ${SKIP}`, `run: ${MIGRATE_RUN} || true`), ...applyA(), ...gate()]),
      'must run exactly',
    ],
    [
      'a Migrate whose call is a block',
      job([...choose(), ...applyM(), ...step(MIGRATE, `if: ${SKIP}`, 'run: |', `  ${MIGRATE_RUN}`, '  true'), ...applyA(), ...gate()]),
      'must run exactly',
    ],
    ['if: always() on Apply the app template', job([...choose(), ...applyM(), ...mig(), ...applyA('if: always()'), ...gate()]), 'status function'],
    ['if: failure() on Gate', job([...choose(), ...applyM(), ...mig(), ...applyA(), ...gate('if: failure()')]), 'status function'],
    [
      'if: ${{ !cancelled() }} on Apply the app template',
      job([...choose(), ...applyM(), ...mig(), ...applyA('if: ${{ !cancelled() }}'), ...gate()]),
      'status function',
    ],
    [
      'a step named Migrate in another job does not count',
      job([...choose(), ...applyM(), ...applyA(), ...gate()]).replace('      - run: true', `      - name: ${MIGRATE}\n        run: ${MIGRATE_RUN}`),
      `no step named '${MIGRATE}'`,
    ],
    ['a repeated Migrate', job([...choose(), ...applyM(), ...mig(), ...mig(), ...applyA(), ...gate()]), 'more than once'],
    ['CR LF line ends, good', job(good).replace(/\n/g, '\r\n'), null],
    ['production takes the API image from the tag', edited(PINNED_API[1], TAGGED_API), `'${PROD_IMAGE}' must take API_IMAGE only`],
    ['production does not ask the guard for the API image', edited(PINNED_API[0], 'true'), `'${PROD_IMAGE}' must take API_IMAGE only`],
    [
      'production takes the migrate image from the tag',
      edited(PINNED_MIGRATE[1], TAGGED_MIGRATE),
      `'${CHOOSE}' must take MIGRATE_IMAGE on prod only`,
    ],
    [
      'the tag branch of the migrate image runs on prod too',
      edited('if [ "$TARGET" = prod ]; then', 'if [ "$TARGET" = other ]; then'),
      `'${CHOOSE}' must take MIGRATE_IMAGE on prod only`,
    ],
    [
      'the tagged API image is chosen on every target',
      edited("if: inputs.target == 'staging'", "if: inputs.image_sha != ''"),
      `'${STAGING_IMAGE}' must carry exactly if`,
    ],
    [
      'the pinned API image is not chosen on production',
      edited("if: inputs.target == 'prod'", "if: inputs.target == 'staging'"),
      `'${PROD_IMAGE}' must carry exactly if`,
    ],
    ['a later step sets the API image from the tag', job([...good, ...step('Again', `run: ${TAGGED_API}`)]), outside],
    ['a step exports the API image', job([...good, ...step('Again', 'run: export API_IMAGE=x')]), outside],
    ['a step sets the migrate image in its env', job([...good, ...step('Again', 'env:', '  MIGRATE_IMAGE: x', 'run: true')]), outside],
    [
      'the test for a chosen image sets one instead',
      job([...good, ...step('Again', 'run: |', '  [ -n "${API_IMAGE:-}" ] || API_IMAGE=x')]),
      outside,
    ],
    [
      'a step that only tests that an image was chosen',
      job([...good, ...step('Again', 'run: |', '  [ -n "${API_IMAGE:-}" ] || { echo "::error::no image was chosen for $TARGET"; exit 1; }')]),
      null,
    ],
    [
      'the app template takes the tagged image as an inline parameter',
      job([...good, ...step('Again', 'run: |', '  az deployment group create \\', '    -p apiImage="$ACR.azurecr.io/tyre-api:$IMAGE_SHA"')]),
      past,
    ],
    ['a migrate image is an inline parameter', job([...good, ...step('Again', 'run: az deployment group create -p migrateImage="$X"')]), past],
    [
      'a step updates the container app by hand',
      job([...good, ...step('Again', 'run: az containerapp update -g "$RG" -n "$APP" --image "$ACR.azurecr.io/tyre-api:$IMAGE_SHA"')]),
      past,
    ],
    ['a step updates the container app from a file', job([...good, ...step('Again', 'run: az containerapp update --yaml x.yml')]), past],
    ['an image argument on its own line', job([...good, ...step('Again', 'run: |', '  "$cmd" \\', '    --image "$X"')]), past],
    ['a step puts the tagged image in another name', job([...good, ...step('Again', 'run: X="$ACR.azurecr.io/tyre-api:$IMAGE_SHA"')]), outside],
    ['a step names an image by a digest of its own', job([...good, ...step('Again', 'run: X="$ACR.azurecr.io/tyre-migrate@$D"')]), outside],
    [
      'a step that only reads the container app',
      job([...good, ...step('Again', 'run: az containerapp show -g "$RG" -n "$APP" -o tsv')]),
      null,
    ],
    ['no api job', job(good).replace('  api:', '  build:'), 'no api job'],
  ];

  const failures = [];
  let refused = 0;
  let passing = 0;
  for (const [label, text, expect] of cases) {
    const problems = check(text, 't.yml');
    const joined = problems.join('\n');
    if (expect === null) {
      passing++;
      if (problems.length > 0) failures.push(`${label}: expected no problem, got\n${joined}`);
    } else {
      refused++;
      if (!joined.includes(expect)) failures.push(`${label}: expected '${expect}', got\n${joined || '(nothing)'}`);
    }
  }
  if (failures.length > 0) {
    console.error(`deploy order self-test:\n${failures.join('\n')}`);
    process.exit(1);
  }
  console.log(`deploy order self-test: ${refused} planted cases refused, ${passing} good workflows pass`);
  process.exit(0);
}

const problems = check(readFileSync(join(root, workflow), 'utf8'));
if (problems.length > 0) {
  for (const p of problems) console.error(p);
  console.error('Every deploy migrates before the app template applies, and a rollback skips the migrate (TYRE-434, ADR-0028).');
  console.error('On production the workflow takes its images only from the files that deploy-guard.sh writes, by digest and never by tag (ADR-0017).');
  process.exit(1);
}
console.log(
  `deploy order: '${CHOOSE}', '${APPLY_MIGRATE}' and '${MIGRATE}' run before '${APPLY_APP}' in ${workflow}'s api job, each skipped only on a rollback; on production API_IMAGE and MIGRATE_IMAGE come only from deploy-guard.sh, and no line passes an image parameter, --image or an az containerapp write`,
);
