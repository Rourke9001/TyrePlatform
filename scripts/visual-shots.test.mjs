#!/usr/bin/env node

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';

import { pageHtml } from './visual-page.mjs';
import { OTHERS, lacksRoute, onlySandbox, pictureName, playwright } from './visual-shots.mjs';

test('the app answers nobody who asks for the data of another tenant', async (t) => {
  const guard = onlySandbox();
  const app = createServer((request, response) => guard(request, response, () => response.end('data'))).listen(0, '127.0.0.1');
  await once(app, 'listening');
  const asked = await playwright().request.newContext({ baseURL: `http://127.0.0.1:${app.address().port}` });
  t.after(async () => {
    await asked.dispose();
    app.close();
  });
  const get = async (path, tenant) => (await asked.get(path, { headers: tenant ? { 'X-Tenant-ID': tenant } : {} })).status();
  const others = async () => (await asked.get(OTHERS)).text();
  assert.equal(await get('/api/me', '33333333-3333-3333-3333-333333333333'), 200);
  assert.equal(await get('/src/main.tsx'), 200);
  assert.equal(await others(), '');
  assert.equal(await get('/api/vehicles?x=1', '11111111-1111-1111-1111-111111111111'), 403);
  assert.equal(await get('/api/me', '33333333-3333-3333-3333-333333333333'), 200);
  assert.equal(await others(), '11111111-1111-1111-1111-111111111111');
});

test('a picture is named after its side, shot, width and theme', () => {
  assert.equal(pictureName('after', 'units-error', 'phone', 'dark'), 'after-units-error-phone-dark.png');
  assert.equal(pictureName('before', 'units', 'desk', 'light', 2), 'before-units-desk-light-2.png');
  for (const name of ['', 'Units', '../units', 'units error', 'units-']) assert.throws(() => pictureName('after', name, 'desk', 'light'), /no name for a shot/);
});

test('a page is new when the base has no route for it', () => {
  const routes = '<Route path="/" /><Route\n path="/fleet/units/:unitId" /><Route path="*" />';
  for (const path of ['/', '/fleet/units/a-1', '/fleet/units/a-1/']) assert.equal(lacksRoute(routes, path), false, path);
  for (const path of ['/fleet', '/fleet/units', '/fleet/units/a-1/trips']) assert.equal(lacksRoute(routes, path), true, path);
  assert.equal(lacksRoute('routes = somewhere else', '/fleet'), false);
});

const FORMS = { phone: 390, desk: 1440 };
const pictures = [];
const address = { get: (file) => file };
for (const [side, name, part] of [['before', 'units', 1], ['after', 'units', 1], ['after', 'units', 2], ['after', 'rigs', 1]])
  for (const form of ['phone', 'desk'])
    for (const theme of ['light', 'dark']) pictures.push({ side, name, theme, width: FORMS[form], file: pictureName(side, name, form, theme, part) });

test('the page shows the report, then each shot with before beside after', () => {
  const html = pageHtml('/a/2026-12-26-pipeline-TYRE-412', 'F1: <b> & "more"\nVISUAL: findings 1', pictures, address);
  assert.match(html, /^<!DOCTYPE html>/);
  assert.match(html, /<title>TYRE-412: before and after<\/title>/);
  assert.match(html, /<pre>F1: &#60;b&#62; &#38; &#34;more&#34;\nVISUAL: findings 1<\/pre>/);
  const shown = [...html.matchAll(/src="([^"]+)"/g)].map(([, file]) => file);
  assert.equal(shown.length, pictures.length);
  assert.deepEqual(shown.slice(3, 6), ['before-units-phone-dark.png', 'after-units-phone-dark.png', 'after-units-phone-dark-2.png']);
  assert.equal(html.match(/This page is new\./g).length, 4);
});

test('the page leaves out a before picture that is the same as after', () => {
  const same = pictures.map((picture) => ({ ...picture, same: picture.side === 'after' && picture.name === 'units' && picture.theme === 'dark' }));
  const html = pageHtml('/a/run', '', same, address);
  assert.equal(html.match(/The same\./g).length, 2);
  assert.doesNotMatch(html, /before-units-\w+-dark/);
  assert.match(html, /before-units-phone-light/);
});

test('the page shows a laptop only where a shot has one', () => {
  const laptop = pictures.slice(0, 1).map((picture) => ({ ...picture, name: 'wide', width: 1280 }));
  const html = pageHtml('/a/run', '', [...pictures, ...laptop], address);
  assert.equal(html.match(/<div class="laptop">/g).length, 2);
});

test('the page has no script, no link and nothing from outside', () => {
  const html = pageHtml('/a/run', 'See https://github.com/someone/repo/pull/1 and https://example.test/a.', pictures, address);
  assert.match(html, /<title>run: before and after<\/title>/);
  assert.doesNotMatch(html, /<script|<a |<link|https?:/i);
});
