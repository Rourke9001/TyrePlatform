#!/usr/bin/env node

import { readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';

const MONEY = /(price|rand_?per_?mm|casing_?value|tread_?value|total_?value|proceeds|at_?risk)/i;
const FLOAT = /\bfloat(32|64)\b/;

function strip(source) {
  let raw = false;
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .split('\n')
    .map((line) => {
      if (raw) {
        const close = line.indexOf('`');
        if (close === -1) {
          return '';
        }
        raw = false;
        line = line.slice(close + 1);
      }
      line = line.replace(/`[^`]*`/g, "''").replace(/"(?:[^"\\]|\\.)*"/g, '""');
      const open = line.indexOf('`');
      if (open !== -1) {
        raw = true;
        line = line.slice(0, open);
      }
      return line.replace(/\/\/.*$/, '');
    });
}

function scan(name, source) {
  let hits = 0;
  const lines = source.split('\n');
  strip(source).forEach((code, i) => {
    if (FLOAT.test(code) && MONEY.test(code)) {
      console.error(`${name}:${i + 1}: money identifier typed as a float: ${lines[i].trim()}`);
      hits += 1;
    }
  });
  return hits;
}

const args = process.argv.slice(2);
if (args.includes('--self-test')) {
  const control = [
    'type row struct {',
    '\tpurchasePrice *float64',
    '\tTyreCount int64 `json:"tyreCount"`',
    '\tCasingValue *float64 `json:"casingValue"`',
    '}',
    'const q = `SELECT now()`',
    'var treadValue float64',
  ].join('\n');
  if (scan('(self-test)', control) !== 3) {
    console.error('money gate self-test: the control did not fire on all three shapes');
    process.exit(1);
  }
  const quiet = [
    '// purchasePrice is never a float64 (rule 2)',
    '/* purchasePrice float64 */',
    'const q = "purchasePrice float64"',
    'const s = `SELECT purchase_price::float64`',
  ].join('\n');
  if (scan('(self-test)', quiet) !== 0) {
    console.error('money gate self-test: a comment or literal was read as code');
    process.exit(1);
  }
  console.log('money gate self-test: control fires, comments and literals stay quiet');
  process.exit(0);
}

const listed = () =>
  execSync('git ls-files api && git ls-files --others --exclude-standard api', { encoding: 'utf8' })
    .split('\n')
    .filter((f) => f.endsWith('.go'));
const files = args.length > 0 ? args : [...new Set(listed())];

let total = 0;
for (const f of files) {
  total += scan(f, readFileSync(f, 'utf8'));
}
if (total > 0) {
  console.error(`${total} money identifier(s) typed as float. Scan numeric as ::text into *string (api/CLAUDE.md).`);
  process.exit(1);
}
console.log(`money gate: ${files.length} Go files, no float on a money path`);
