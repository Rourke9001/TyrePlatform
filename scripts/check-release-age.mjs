#!/usr/bin/env node
// npm applies min-release-age only when it resolves versions. npm ci installs
// the lockfile as written, so the lockfile is checked here.

import { readFileSync } from 'node:fs';
import { argv, exit } from 'node:process';

const DAY = 86_400_000;
const CONCURRENCY = 8;

function arg(flag, fallback) {
  const i = argv.indexOf(flag);
  return i !== -1 && argv[i + 1] ? argv[i + 1] : fallback;
}

const lockPath = arg('--lockfile', 'web/package-lock.json');
const npmrcPath = arg('--npmrc', 'web/.npmrc');

function readNpmrc(path) {
  const out = new Map();
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return out;
  }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    const prev = out.get(key) ?? [];
    out.set(key, prev.concat(value.split(',').map((v) => v.trim()).filter(Boolean)));
  }
  return out;
}

const npmrc = readNpmrc(npmrcPath);
const windowDays = Number(npmrc.get('min-release-age')?.[0]);
if (!Number.isFinite(windowDays) || windowDays <= 0) {
  console.error(`::error::no usable min-release-age in ${npmrcPath}, the gate has nothing to enforce`);
  exit(1);
}
const exempt = new Set(npmrc.get('min-release-age-exclude') ?? []);
const registry = (npmrc.get('registry')?.[0] ?? 'https://registry.npmjs.org').replace(/\/+$/, '');

function nameFromPath(p) {
  const i = p.lastIndexOf('node_modules/');
  return i === -1 ? null : p.slice(i + 'node_modules/'.length);
}

const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
if (lock.lockfileVersion < 2) {
  console.error(`::error::${lockPath} is lockfileVersion ${lock.lockfileVersion}; need >= 2 for resolved versions`);
  exit(1);
}

const versionsByName = new Map();
for (const [path, entry] of Object.entries(lock.packages ?? {})) {
  if (!path) continue;
  if (entry.link) continue;
  const name = entry.name ?? nameFromPath(path);
  if (!name || !entry.version) continue;
  if (entry.resolved && !entry.resolved.startsWith(registry)) continue;
  if (!versionsByName.has(name)) versionsByName.set(name, new Set());
  versionsByName.get(name).add(entry.version);
}

if (versionsByName.size === 0) {
  console.error(`::error::${lockPath} yielded no registry packages to check, refusing to pass vacuously`);
  exit(1);
}

async function packumentTime(name, attempt = 0) {
  const url = `${registry}/${name.replace('/', '%2f')}`;
  try {
    const res = await fetch(url, { headers: { accept: 'application/json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()).time ?? {};
  } catch (err) {
    if (attempt < 3) {
      await new Promise((r) => setTimeout(r, 400 * 2 ** attempt));
      return packumentTime(name, attempt + 1);
    }
    throw new Error(`${name}: ${err.message}`);
  }
}

const names = [...versionsByName.keys()];
const rows = [];
const failures = [];
let cursor = 0;

await Promise.all(
  Array.from({ length: Math.min(CONCURRENCY, names.length) }, async () => {
    while (cursor < names.length) {
      const name = names[cursor++];
      const time = await packumentTime(name);
      for (const version of versionsByName.get(name)) {
        const published = time[version];
        if (!published) {
          failures.push({ name, version, why: 'no publish date in registry' });
          continue;
        }
        const ageDays = (Date.now() - new Date(published).getTime()) / DAY;
        const row = { name, version, ageDays, exempt: exempt.has(name) };
        rows.push(row);
        if (ageDays < windowDays && !row.exempt) {
          failures.push({ name, version, why: `${ageDays.toFixed(1)}d old, needs ${windowDays}d` });
        }
      }
    }
  })
);

rows.sort((a, b) => a.ageDays - b.ageDays);
const fmt = (r) =>
  `  ${r.name}@${r.version}`.padEnd(52) +
  `${r.ageDays.toFixed(1)}d`.padStart(8) +
  (r.exempt ? '   exempt' : '');

console.log(`${rows.length} packages from ${names.length} names, window ${windowDays}d, registry ${registry}`);
console.log('youngest:');
rows.slice(0, 8).forEach((r) => console.log(fmt(r)));

if (exempt.size) {
  console.log(`\nexempt via min-release-age-exclude in ${npmrcPath}: ${[...exempt].join(', ')}`);
}

if (failures.length) {
  console.error(`\n::error::${failures.length} package(s) younger than the ${windowDays}-day window:`);
  for (const f of failures) console.error(`  ${f.name}@${f.version}: ${f.why}`);
  console.error(
    `\nIf one is a security fix that must land early, add its name to ` +
      `min-release-age-exclude in ${npmrcPath} with a comment saying why.`
  );
  exit(1);
}

console.log(`\nOK: nothing younger than ${windowDays} days.`);
