#!/usr/bin/env node

import { existsSync, readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const RELEVANT = [
  /(^|\/)go\.mod$/,
  /^Makefile$/,
  /(^|\/)(Dockerfile|[^/]+\.Dockerfile)$/,
  /(^|\/)(docker-)?compose[^/]*\.ya?ml$/,
  /^\.github\/workflows\/[^/]+\.ya?ml$/,
];
const relevant = (rel) => RELEVANT.some((re) => re.test(rel));

const GO_LINE = /^(go|toolchain)\s+(?:go)?(\d+\.\d+)\S*\s*$/gm;
const IMAGE_REF = /\bgolang[:@][^\s'"`,}\])]*/g;
const IMAGE = /^golang:(\d+\.\d+)([\w.-]*)(?:@(sha256:[0-9a-f]{64}))?$/;
const SETUP_GO = /\buses:\s*['"]?actions\/setup-go@/g;
const GO_VERSION = /(?<![\w-])go-version:\s*['"]?([^'"\s,}#]*)/g;
const BICEP = /(?:tyre-bicep:|\/bicep\/releases\/download\/v|bicep install --version v)(\d+\.\d+\.\d+)/g;
const MINOR = /^(\d+\.\d+)(?:\.(?:\d+|x))?$/;

const lineOf = (text, index) => text.slice(0, index).split('\n').length;

const uncommented = (rel, text) =>
  /(^|\/)go\.mod$/.test(rel) ? text.replace(/\/\/.*$/gm, '') : text.replace(/(^|\s)#.*$/gm, '$1');

function check(files) {
  const pins = [];
  const problems = [];
  const digests = new Map();
  let goLines = 0;
  let goImage = false;
  let buildStage = false;
  let setupGo = 0;
  const bicep = [];
  for (const [rel, raw] of files) {
    const text = uncommented(rel, raw);
    const at = (index) => `${rel}:${lineOf(text, index)}`;
    if (/(^|\/)go\.mod$/.test(rel)) {
      for (const m of text.matchAll(GO_LINE)) {
        pins.push({ where: at(m.index), what: m[0].trim(), minor: m[2] });
        if (m[1] === 'go') goLines += 1;
      }
      continue;
    }
    for (const m of text.matchAll(BICEP)) bicep.push({ where: at(m.index), version: m[1] });
    for (const ref of text.matchAll(IMAGE_REF)) {
      const m = IMAGE.exec(ref[0]);
      if (!m) {
        problems.push(`${at(ref.index)}: golang image '${ref[0]}' names no Go minor this check can compare`);
        continue;
      }
      m.index = ref.index;
      const tag = m[1] + m[2];
      pins.push({ where: at(m.index), what: `golang:${tag}`, minor: m[1] });
      const before = text.slice(text.lastIndexOf('\n', m.index) + 1, m.index);
      if (rel === 'Makefile' && /^GO_IMAGE\s*\?=/.test(before)) goImage = true;
      if (/Dockerfile$/.test(rel) && /^FROM\s/i.test(before)) buildStage = true;
      const byDigest = digests.get(tag) ?? new Map();
      const digest = m[3] ?? '(no digest)';
      byDigest.set(digest, [...(byDigest.get(digest) ?? []), at(m.index)]);
      digests.set(tag, byDigest);
    }
    if (/^\.github\/workflows\//.test(rel)) {
      const steps = [...text.matchAll(SETUP_GO)].length;
      const versions = [...text.matchAll(GO_VERSION)];
      setupGo += steps;
      if (versions.length !== steps) {
        problems.push(
          `${rel}: ${steps} setup-go step(s) but ${versions.length} go-version value(s); each setup-go step names its Go minor in go-version`,
        );
      }
      for (const m of versions) {
        const v = MINOR.exec(m[1]);
        if (v) {
          pins.push({ where: at(m.index), what: `go-version: '${m[1]}'`, minor: v[1] });
        } else {
          problems.push(`${at(m.index)}: go-version '${m[1]}' is not a Go release this check can compare`);
        }
      }
    }
  }
  if (goLines === 0) problems.push('no go line in any go.mod');
  if (!goImage) problems.push("no golang image on the Makefile's GO_IMAGE line");
  if (!buildStage) problems.push('no Dockerfile builds FROM a golang image');
  if (setupGo === 0) problems.push('no setup-go step in .github/workflows');
  if (bicep.length < 3 || new Set(bicep.map((b) => b.version)).size > 1) {
    problems.push(`infra/bicep.Dockerfile, the Makefile and deploy.yml must name one Bicep version, found:`);
    for (const b of bicep) problems.push(`  ${b.where}: ${b.version}`);
  }
  const minors = [...new Set(pins.map((p) => p.minor))];
  if (minors.length > 1) {
    problems.push(`the Go pins name ${minors.length} minors (${minors.join(', ')}):`);
    for (const p of pins) problems.push(`  ${p.where}: ${p.what} -> ${p.minor}`);
  }
  for (const [tag, byDigest] of digests) {
    if (byDigest.size > 1) {
      problems.push(`golang:${tag} carries ${byDigest.size} digests:`);
      for (const [digest, where] of byDigest) problems.push(`  ${digest}: ${where.join(', ')}`);
    }
  }
  return { pins, problems };
}

const args = process.argv.slice(2);
if (args.includes('--self-test')) {
  const D1 = `sha256:${'1'.repeat(64)}`;
  const D2 = `sha256:${'2'.repeat(64)}`;
  const ci = (a, b) =>
    [
      '      - uses: actions/setup-go@0000000000000000000000000000000000000000 # v7.0.0',
      '        with:',
      `          go-version: ${a}`,
      '      - uses: actions/setup-go@0000000000000000000000000000000000000000 # v7.0.0',
      `        with: { go-version: ${b}, cache-dependency-path: api/go.sum }`,
    ].join('\n');
  const tree = (over) =>
    new Map(
      Object.entries({
        'api/go.mod': 'module x\n\ngo 1.27\n\nrequire (\n)\n',
        Makefile: `# golang:*-alpine has no C toolchain\nGO_IMAGE ?= golang:1.27-alpine@${D1}\n`,
        'infra/bicep.Dockerfile': `ADD https://github.com/Azure/bicep/releases/download/v0.47.16/bicep-linux-x64 /b\n`,
        'docker-compose.yml': 'image: tyre-bicep:0.47.16\n',
        '.github/workflows/deploy.yml': 'run: az bicep install --version v0.47.16\n',
        'api/Dockerfile': `FROM golang:1.27-alpine@${D1} AS build\nFROM gcr.io/distroless/static\n`,
        '.github/workflows/ci.yml': ci("'1.27'", '"1.27"'),
        ...over,
      }).filter(([, text]) => text !== null),
    );
  const planted = { Makefile: `GO_IMAGE ?= golang:1.26-alpine@${D1}\n` };
  const cases = [
    ['the pins agree', {}, null],
    ['one Bicep version moves alone', { '.github/workflows/deploy.yml': 'run: az bicep install --version v0.48.1\n' }, 'one Bicep version'],
    ['a Bicep pin is gone', { 'infra/bicep.Dockerfile': null }, 'one Bicep version'],
    ['go.mod names a patch', { 'api/go.mod': 'module x\n\ngo 1.27.0\n' }, null],
    ['go.mod names a matching toolchain', { 'api/go.mod': 'go 1.27\ntoolchain go1.27.3\n' }, null],
    ['GO_IMAGE moves alone', planted, 'minors'],
    ['the Dockerfile moves alone', { 'api/Dockerfile': `FROM golang:1.28-alpine@${D1}\n` }, 'minors'],
    ['one go-version moves alone', { '.github/workflows/ci.yml': ci("'1.27'", "'1.26'") }, 'minors'],
    ['go.mod moves alone', { 'api/go.mod': 'go 1.28\n' }, 'minors'],
    ['the toolchain line moves alone', { 'api/go.mod': 'go 1.27\ntoolchain go1.28.1\n' }, 'minors'],
    ['the Dockerfile takes another digest', { 'api/Dockerfile': `FROM golang:1.27-alpine@${D2}\n` }, 'digests'],
    ['the Dockerfile drops its digest', { 'api/Dockerfile': 'FROM golang:1.27-alpine\n' }, 'digests'],
    [
      'a setup-go step reads go-version-file',
      { '.github/workflows/ci.yml': ci("'1.27'", "'1.27'").replace(/go-version: '1.27', /, 'go-version-file: api/go.mod, ') },
      'go-version value',
    ],
    ['a go-version is not a release', { '.github/workflows/ci.yml': ci("'1.27'", 'stable') }, 'not a Go release'],
    ['no workflow uses setup-go', { '.github/workflows/ci.yml': null }, 'no setup-go'],
    ['no GO_IMAGE', { Makefile: '# GO_IMAGE ?= golang:1.27-alpine\n' }, 'GO_IMAGE'],
    ['no golang build stage', { 'api/Dockerfile': 'FROM alpine:3\n' }, 'no Dockerfile'],
    ['no go.mod', { 'api/go.mod': null }, 'no go line'],
    ['a golang image names no minor', { Makefile: 'GO_IMAGE ?= golang:alpine\n' }, 'names no Go minor'],
    ['a golang image is pinned by digest alone', { 'api/Dockerfile': `FROM golang@${D1} AS build\n` }, 'names no Go minor'],
    [
      'a comment names another golang tag',
      { Makefile: `# moved from golang:1.24-alpine\nGO_IMAGE ?= golang:1.27-alpine@${D1}\n` },
      null,
    ],
    ['a workflow comment holds a go-version', { '.github/workflows/ci.yml': `${ci("'1.27'", "'1.27'")}\n# go-version: '1.26'\n` }, null],
    ["go.mod's go line carries a comment", { 'api/go.mod': 'module x\n\ngo 1.27 // keep\n' }, null],
  ];
  const failures = [];
  for (const [name, over, expect] of cases) {
    const { problems } = check(tree(over));
    const said = problems.join('\n');
    if (expect === null && problems.length > 0) failures.push(`${name}: refused an agreeing tree:\n${said}`);
    if (expect !== null && !said.includes(expect)) failures.push(`${name}: expected "${expect}", got:\n${said || '(nothing)'}`);
  }
  const paths = ['api/go.mod', 'Makefile', 'api/Dockerfile', 'infra/bicep.Dockerfile', '.github/workflows/ci.yml', 'docker-compose.yml'];
  const ignored = ['docs/adr/0016-identity-provider-and-token-to-actor.md', 'api/internal/auth/auth.go', 'web/package.json', 'renovate.json'];
  for (const p of paths) if (!relevant(p)) failures.push(`${p} is not scanned`);
  for (const p of ignored) if (relevant(p)) failures.push(`${p} is scanned`);
  if (failures.length > 0) {
    console.error(`go pins self-test:\n${failures.join('\n')}`);
    process.exit(1);
  }
  console.log('go pins self-test: a GO_IMAGE moved alone is refused with');
  for (const line of check(tree(planted)).problems) console.log(`  | ${line}`);
  const agreeing = cases.filter(([, , expect]) => expect === null).length;
  console.log(
    `go pins self-test: ${cases.length - agreeing} planted disagreements refused, ${agreeing} agreeing trees pass`,
  );
  process.exit(0);
}

const files = new Map(
  [
    ...new Set(
      execSync('git ls-files && git ls-files --others --exclude-standard', { cwd: root, encoding: 'utf8' }).split('\n'),
    ),
  ]
    .filter((rel) => relevant(rel) && existsSync(join(root, rel)))
    .map((rel) => [rel, readFileSync(join(root, rel), 'utf8')]),
);
const { pins, problems } = check(files);
if (problems.length > 0) {
  for (const line of problems) console.error(line);
  console.error('Move every pin of one tool in one change.');
  process.exit(1);
}
console.log(`go pins: ${pins[0].minor} in ${pins.length} places (${pins.map((p) => p.where).join(', ')}), one Bicep version in three`);
