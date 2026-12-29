#!/usr/bin/env node

import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';

import { pageHtml } from './visual-page.mjs';
import { OTHERS, lacksRoute, onlySandbox, pictureName, playwright, watchPages } from './visual-shots.mjs';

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

const CHANGED = 'net::ERR_NETWORK_CHANGED';
function browserPage(t, tries, url = 'about:blank') {
  const context = new EventEmitter();
  const page = new EventEmitter();
  const printed = [];
  t.mock.method(console, 'log', (words) => printed.push(words));
  const fail = (errorText, method = 'GET', path = '/src/App.tsx') => {
    const request = { failure: () => ({ errorText }), method: () => method, url: () => `http://app${path}` };
    page.emit('console', { type: () => 'error', text: () => `Failed to load resource: ${errorText}` });
    for (const heard of [context, page]) heard.emit('requestfailed', request);
  };
  const loads = [];
  const load = (name) => async (...args) => {
    loads.push([name, ...args]);
    const { atLoad = [], afterLoad = [], refuses } = tries[loads.length - 1] ?? {};
    page.late = [...afterLoad];
    for (const error of atLoad) fail(error);
    if (refuses) throw new Error(`page.${name}: ${refuses}`);
    return `answer ${loads.length}`;
  };
  Object.assign(page, { goto: load('goto'), reload: load('reload'), url: () => url });
  page.waitForLoadState = async () => {
    for (const error of page.late.splice(0)) fail(error);
    throw new Error('page.waitForLoadState: Timeout exceeded');
  };
  const browser = new EventEmitter();
  const pages = watchPages(browser);
  browser.emit('context', context);
  context.emit('page', page);
  return { page, pages, loads, printed, fail };
}

test('a page is loaded again when the network changed during its load, and the tool says so', async (t) => {
  const hits = { 'a start-up file': { atLoad: [CHANGED, CHANGED] }, 'code after the load event': { afterLoad: [CHANGED] }, 'the page itself': { atLoad: [CHANGED], refuses: CHANGED } };
  for (const [what, hit] of Object.entries(hits))
    await t.test(what, async (t) => {
      const { page, pages, loads, printed } = browserPage(t, [hit]);
      assert.equal(await page.goto('/fleet', { timeout: 60_000 }), 'answer 2');
      assert.deepEqual(loads, [['goto', '/fleet', { timeout: 60_000 }], ['goto', '/fleet', { timeout: 60_000 }]]);
      assert.equal(printed.length, 1);
      assert.match(printed[0], /network changed.*\/fleet.*load 2 of 3/);
      assert.deepEqual(pages.errors(page), [], 'the errors of the load that was thrown away');
    });
  await t.test('a reload', async (t) => {
    const { page, loads, printed } = browserPage(t, [{ atLoad: [CHANGED] }], 'http://app/fleet/tyres');
    assert.equal(await page.reload(), 'answer 2');
    assert.deepEqual(loads, [['reload'], ['reload']]);
    assert.match(printed[0], /http:\/\/app\/fleet\/tyres/);
  });
});

test('a page is loaded once when anything else went wrong', async (t) => {
  const others = {
    'a request that failed': { atLoad: ['net::ERR_FAILED'], afterLoad: ['net::ERR_CONNECTION_REFUSED', `${CHANGED}_NOT`] },
    'a request that the walk stops with route.abort': { atLoad: ['net::ERR_FAILED', 'net::ERR_BLOCKED_BY_CLIENT'], afterLoad: ['net::ERR_INTERNET_DISCONNECTED'] },
    'Loading. for ever, with no failed request': {},
  };
  for (const [what, tried] of Object.entries(others))
    await t.test(what, async (t) => {
      const { page, pages, loads, printed } = browserPage(t, [tried]);
      assert.equal(await page.goto('/fleet'), 'answer 1');
      assert.equal(loads.length, 1);
      assert.deepEqual(printed, []);
      assert.equal(pages.errors(page).length, (tried.atLoad ?? []).length + (tried.afterLoad ?? []).length);
      assert.equal(pages.networkChanged(), '');
    });
  await t.test('a server that refuses the page', async (t) => {
    const { page, loads } = browserPage(t, [{ atLoad: ['net::ERR_CONNECTION_REFUSED'], refuses: 'net::ERR_CONNECTION_REFUSED' }]);
    await assert.rejects(page.goto('/fleet'), /ERR_CONNECTION_REFUSED/);
    assert.equal(loads.length, 1);
  });
});

test('a network that changes on every try is given up after three loads, and named', async (t) => {
  const { page, pages, loads, printed } = browserPage(t, Array(9).fill({ atLoad: [CHANGED], refuses: CHANGED }));
  await assert.rejects(page.goto('/fleet'), /ERR_NETWORK_CHANGED/);
  assert.equal(loads.length, 3);
  assert.equal(printed.length, 3);
  assert.match(printed[2], /\/fleet.*not loaded again/);
  assert.equal(pages.errors(page).length, 1);
  assert.match(pages.networkChanged(), /net::ERR_NETWORK_CHANGED stopped requests during the walk \(3,/);
});

test('a save that a changed network stopped is named, and nothing is done again', async (t) => {
  const { page, pages, loads, printed, fail } = browserPage(t, []);
  await page.goto('/fleet');
  fail(CHANGED, 'POST', '/api/vehicles');
  assert.equal(loads.length, 1);
  assert.deepEqual(printed, []);
  assert.match(pages.networkChanged(), /net::ERR_NETWORK_CHANGED.*POST http:\/\/app\/api\/vehicles/);
  await page.goto('/fleet/tyres');
  assert.equal(loads.length, 2);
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
