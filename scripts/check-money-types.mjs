#!/usr/bin/env node

import { readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';

const MONEY = /(price|cost|amount|valuation|rand_?per_?mm|(?<!b)rand(?!om)|casing_?value|tread_?value|total_?value|estimated_?value|proceeds|at_?risk)/i;
const FLOAT = /\b(float(32|64)|NullFloat64|ParseFloat)\b/;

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
  const planted = [
    '\tpurchasePrice *float64',
    '\tCasingValue *float64 `json:"casingValue"`',
    'const q = `SELECT now()`; var treadValue float64',
    '\tTotalValue float32',
    '\tRetreadCost *float64',
    '\tamount float64',
    '\tvaluation float64',
    '\tEstimatedValue *float64',
    '\trandPerMm float64',
    '\tsubRandPerMm float64',
    '\tproceeds float64',
    '\tvalueAtRisk float64',
    '\tRetreadCost sql.NullFloat64',
    '\tcost, err := strconv.ParseFloat(s, 64)',
  ];
  const missed = planted.filter((line) => scan('(self-test)', line) !== 1);
  if (missed.length > 0) {
    console.error(`money gate self-test: no refusal for\n${missed.join('\n')}`);
    process.exit(1);
  }
  const quiet = [
    '\tRetreadCost *string',
    '\tTreadMM float64',
    '\tbrandShare, random float64',
    '// purchasePrice is never a float64',
    '/* purchasePrice float64 */',
    'const q = "purchasePrice float64"',
    'const s = `SELECT purchase_price::float64`',
  ].join('\n');
  if (scan('(self-test)', quiet) !== 0) {
    console.error('money gate self-test: a money string, a tread, a comment or a literal was refused');
    process.exit(1);
  }
  console.log(`money gate self-test: ${planted.length} planted floats refused, good code stays quiet`);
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
