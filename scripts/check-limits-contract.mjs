import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const UNIT_MS = { Millisecond: 1, Second: 1000, Minute: 60_000 };
// A second run of the daily job takes 2, the migration 1 and an admin session 1.
const RESERVED_CONNECTIONS = 4;

const number = (text) => {
  const digits = text.replace(/_/g, '').trim();
  const shift = digits.match(/^(\d+)\s*<<\s*(\d+)$/);
  if (shift) return Number(shift[1]) * 2 ** Number(shift[2]);
  if (!/^\d+(\s*\*\s*\d+)*$/.test(digits)) return NaN;
  return digits.split('*').reduce((product, part) => product * Number(part), 1);
};
const seconds = (text) => number(text) * 1000;
const minutes = (text) => number(text) * 60_000;
const duration = (text) => {
  const parts = text.match(/^(\d+)\s*\*\s*time\.(\w+)$/);
  return parts ? Number(parts[1]) * (UNIT_MS[parts[2]] ?? NaN) : NaN;
};
const colour = (text) => text.replace(/^"|"$/g, '').toLowerCase();

const go = (file, name, parse) => ({
  file: `api/internal/${file}`,
  name,
  parse,
  re: new RegExp(`^\\s*(?:const\\s+|var\\s+)?${name}(?:\\s+\\w+)?\\s*=\\s*([^/\\n]+)`, 'gm'),
});
const web = (file, name, parse) => ({
  file: `web/src/${file}`,
  name,
  parse,
  re: new RegExp(`^(?:export\\s+)?const\\s+${name}\\s*=\\s*([^;\\n]+);`, 'gm'),
});
const bicep = (file, name, parse, re) => ({ file: `infra/${file}`, name, parse, re });

const LIMITS = {
  webRequest: web('api/deadline.ts', 'REQUEST_TIMEOUT_SECONDS', seconds),
  webUpload: web('api/photos.ts', 'PHOTO_UPLOAD_TIMEOUT_MS', number),
  webPhotoBytes: web('api/photos.ts', 'PHOTO_MAX_BYTES', number),
  webBrand: web('theme/tokens.ts', 'PLATFORM_BRAND', colour),
  apiRequest: go('httpapi/httpapi.go', 'requestBound', duration),
  apiBody: go('httpapi/httpapi.go', 'requestBodyDeadline', duration),
  apiEvaluate: go('httpapi/evaluate.go', 'evaluateDeadline', duration),
  apiPhotoRead: go('httpapi/photos.go', 'photoReadDeadline', duration),
  apiPhotoBytes: go('httpapi/photos.go', 'maxPhotoBytes', number),
  apiReady: go('httpapi/readyz.go', 'readyTimeout', duration),
  apiBrand: go('httpapi/tenant.go', 'defaultPrimaryColor', colour),
  apiPool: go('store/store.go', 'defaultMaxConns', number),
  jobPool: go('job/process.go', 'poolSize', number),
  jobRun: go('job/process.go', 'runDeadline', duration),
  probe: bicep('app.bicep', "the Readiness probe's timeoutSeconds", seconds, /type: 'Readiness'(?:(?!type: ')[^])*?timeoutSeconds: (\d+)/g),
  replicas: bicep('app.bicep', 'maxReplicas', number, /maxReplicas: (\d+)/g),
  jobTimeout: bicep('app.bicep', 'replicaTimeout', seconds, /replicaTimeout: (\d+)/g),
  migrateTimeout: bicep('migrate.bicep', "the migration job's replicaTimeout", seconds, /replicaTimeout: (\d+)/g),
  migrateWait: { file: 'scripts/deploy-migrate.sh', name: 'bound', parse: seconds, re: /\bbound=\$\{2:-([^}]*)\}/g },
  deployTimeout: {
    file: '.github/workflows/deploy.yml',
    name: "the api job's timeout-minutes",
    parse: minutes,
    re: /^  api:\n(?:(?: {4}.*)?\n)*? {4}timeout-minutes: (\d+)$/gm,
  },
  connections: bicep('platform.bicep', 'metadata pgUserConnections', number, /^metadata pgUserConnections = (\d+)/gm),
};

const below = (low, high, why) => ({
  why,
  uses: [low, high],
  holds: (v) => v[low] < v[high],
  says: `${LIMITS[low].name} must be below ${LIMITS[high].name}`,
});
const equal = (one, two, why) => ({
  why,
  uses: [one, two],
  holds: (v) => v[one] === v[two],
  says: `${LIMITS[one].name} must equal ${LIMITS[two].name}`,
});

const RULES = [
  below('apiRequest', 'webRequest', 'the API answers before the page gives up'),
  below('apiEvaluate', 'webRequest', 'a submitted sheet is judged before the page gives up'),
  below('webRequest', 'apiBody', 'the page gives up before the API stops reading its body'),
  below('webUpload', 'apiPhotoRead', 'the page gives up before the API stops reading a photograph'),
  equal('webPhotoBytes', 'apiPhotoBytes', 'the page shrinks a photograph to the size the API takes'),
  equal('apiBrand', 'webBrand', 'a tenant with no colour of its own gets one colour on both sides'),
  below('apiReady', 'probe', 'the readiness check answers before Azure gives up on it'),
  below('jobRun', 'jobTimeout', 'the daily job stops itself before Azure kills it'),
  below('migrateTimeout', 'migrateWait', 'Azure ends a migration before the deploy stops watching it'),
  below('migrateWait', 'deployTimeout', 'the deploy says what became of a migration before GitHub ends the job'),
  {
    why: 'a rolling deploy runs twice maxReplicas, beside the daily job',
    uses: ['apiPool', 'jobPool', 'replicas', 'connections'],
    holds: (v) => 2 * v.replicas * v.apiPool + v.jobPool <= v.connections - RESERVED_CONNECTIONS,
    says: `2 x maxReplicas x defaultMaxConns + poolSize must leave ${RESERVED_CONNECTIONS} of the server's pgUserConnections free`,
  },
];

function check(sources) {
  const problems = [];
  const values = {};
  for (const [key, { file, name, parse, re }] of Object.entries(LIMITS)) {
    const found = [...sources[file].replace(/\r\n/g, '\n').matchAll(re)].map((m) => m[1].trim());
    if (found.length !== 1) {
      problems.push(`${file} declares ${name} ${found.length} times, not once`);
      continue;
    }
    const value = parse(found[0]);
    if (Number.isNaN(value)) problems.push(`${file}: cannot read ${name} from "${found[0]}"`);
    else values[key] = value;
  }
  for (const { uses, holds, says, why } of RULES) {
    if (uses.some((key) => !(key in values)) || holds(values)) continue;
    const read = uses.map((key) => `${LIMITS[key].name} = ${values[key]} (${LIMITS[key].file})`).join(', ');
    problems.push(`${says}, so that ${why}: ${read}`);
  }
  return problems;
}

function selfTest() {
  const good = {
    'web/src/api/deadline.ts': 'export const REQUEST_TIMEOUT_SECONDS = 10;\n',
    'web/src/api/photos.ts': 'export const PHOTO_MAX_BYTES = 1024 * 1024;\nconst PHOTO_UPLOAD_TIMEOUT_MS = 120_000;\n',
    'web/src/theme/tokens.ts': 'export const PLATFORM_BRAND = "#14586e";\n',
    'api/internal/httpapi/httpapi.go':
      'const requestBound = 8 * time.Second\n\nconst requestBodyDeadline = 15 * time.Second\n\nctx := f(requestBound)\n',
    'api/internal/httpapi/evaluate.go': 'const evaluateDeadline = 3 * time.Second\n',
    'api/internal/httpapi/photos.go': 'const (\n\tmaxPhotoBytes     = 1 << 20\n\tphotoReadDeadline = 150 * time.Second\n)\n',
    'api/internal/httpapi/readyz.go': 'const readyTimeout = 2 * time.Second\n',
    'api/internal/httpapi/tenant.go': 'const defaultPrimaryColor = "#14586E"\n',
    'api/internal/store/store.go': 'const defaultMaxConns = 7\n',
    'api/internal/job/process.go': 'const poolSize int32 = 2\n\nconst runDeadline = 9 * time.Minute // below the replica limit\n',
    'infra/app.bicep': [
      "{ type: 'Liveness', timeoutSeconds: 1 }",
      "{ type: 'Readiness'\n  timeoutSeconds: 3 }",
      'scale: { minReplicas: 1, maxReplicas: 2 }',
      'replicaTimeout: 600',
      '',
    ].join('\n'),
    'infra/migrate.bicep': 'replicaRetryLimit: 0\nreplicaTimeout: 1800\n',
    'scripts/deploy-migrate.sh': 'target=$1 bound=${2:-2100} poll=${MIGRATE_POLL_SECONDS:-10}\n',
    '.github/workflows/deploy.yml':
      'jobs:\n  api:\n    name: API\n\n    timeout-minutes: 80\n    steps:\n  web:\n    timeout-minutes: 30\n',
    'infra/platform.bicep': 'metadata pgUserConnections = 35\n',
  };
  const cases = [
    ['the API answers after the page gave up', 'httpapi/httpapi.go', 'requestBound = 8', 'requestBound = 10', 'requestBound must be below'],
    ['a sheet is judged after the page gave up', 'httpapi/evaluate.go', '3 *', '12 *', 'evaluateDeadline must be below'],
    ['the API stops reading a body before the page gives up', 'httpapi/httpapi.go', '15 *', '9 *', 'must be below requestBodyDeadline'],
    ['an upload limit of 160 s', 'api/photos.ts', '120_000', '160_000', 'must be below photoReadDeadline'],
    ['a smaller size on the page', 'api/photos.ts', '1024 * 1024', '512 * 1024', 'PHOTO_MAX_BYTES must equal'],
    ['a larger size in the API', 'httpapi/photos.go', '1 << 20', '1 << 21', 'must equal maxPhotoBytes'],
    ['another colour', 'httpapi/tenant.go', '#14586E', '#14586F', 'defaultPrimaryColor must equal'],
    ['a readiness check as long as its probe', 'httpapi/readyz.go', '2 *', '3 *', 'readyTimeout must be below'],
    ['a job timeout of 500 s', 'app.bicep', '600', '500', 'must be below replicaTimeout'],
    ['a migration that outlives the wait for it', 'migrate.bicep', '1800', '2100', 'must be below bound'],
    ['a deploy job of 35 minutes', 'deploy.yml', '80', '35', "must be below the api job's timeout-minutes"],
    ['a deploy job with no limit', 'deploy.yml', '    timeout-minutes: 80\n', '', "the api job's timeout-minutes 0 times"],
    ['three replicas', 'app.bicep', 'maxReplicas: 2', 'maxReplicas: 3', 'must leave 4'],
    ['a pool of 8', 'store/store.go', '7', '8', 'must leave 4'],
    ['a smaller server', 'platform.bicep', '35', '33', 'must leave 4'],
    ['a limit that is gone', 'httpapi/readyz.go', 'readyTimeout', 'probeTimeout', 'readyTimeout 0 times'],
    ['a limit declared twice', 'api/deadline.ts', '10;', '10;\nconst REQUEST_TIMEOUT_SECONDS = 9;', 'REQUEST_TIMEOUT_SECONDS 2 times'],
    ['a limit it cannot read', 'job/process.go', '9 * time.Minute', 'limit()', 'cannot read runDeadline'],
    ['a Readiness probe with no timeout', 'app.bicep', 'timeoutSeconds: 3', '', 'timeoutSeconds 0 times'],
  ];
  const failures = [];
  const wrap = (label, sources, expect) => {
    const problems = check(sources);
    const right = expect === null ? problems.length === 0 : problems.length === 1 && problems[0].includes(expect);
    if (!right) failures.push(`${label}: expected ${expect ?? 'no problem'}, got\n${problems.join('\n') || '(nothing)'}`);
  };
  wrap('limits that agree', good, null);
  wrap('CR LF line ends', Object.fromEntries(Object.entries(good).map(([f, s]) => [f, s.replace(/\n/g, '\r\n')])), null);
  for (const [label, suffix, from, to, expect] of cases) {
    const file = Object.keys(good).find((f) => f.endsWith(suffix));
    if (!good[file].includes(from)) failures.push(`${label}: the good source holds no ${from}`);
    wrap(label, { ...good, [file]: good[file].replace(from, () => to) }, expect);
  }
  if (failures.length > 0) {
    console.error(`limits self-test:\n${failures.join('\n')}`);
    process.exit(1);
  }
  console.log(`limits self-test: ${cases.length} planted cases refused, 2 agreeing sets pass`);
}

if (process.argv.includes('--self-test')) {
  selfTest();
} else {
  const files = [...new Set(Object.values(LIMITS).map((limit) => limit.file))];
  const problems = check(Object.fromEntries(files.map((file) => [file, readFileSync(join(root, file), 'utf8')])));
  if (problems.length > 0) {
    for (const problem of problems) console.error(problem);
    process.exit(1);
  }
  console.log(`limits: ${RULES.length} rules hold between the web app, the API, the jobs, the deploy and Azure`);
}
