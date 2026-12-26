#!/usr/bin/env node

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';

import { pageHtml } from './visual-page.mjs';
import { lacksRoute, pictureName, watchTenants } from './visual-shots.mjs';

const request = (path, headers = {}) => ({ url: () => `http://127.0.0.1:5000${path}`, headers: () => headers });
const as = (tenant) => ({ 'x-tenant-id': tenant });

test('a walk may ask for the data of Sandbox Fleet only', () => {
  const context = new EventEmitter();
  const check = watchTenants(context);
  context.emit('request', request('/api/me', as('33333333-3333-3333-3333-333333333333')));
  context.emit('request', request('/src/main.tsx', as('11111111-1111-1111-1111-111111111111')));
  context.emit('request', request('/api/me'));
  check();
  context.emit('request', request('/api/vehicles?x=1', as('11111111-1111-1111-1111-111111111111')));
  assert.throws(check, /another tenant, 11111111-1111-1111-1111-111111111111/);
  context.emit('request', request('/api/me', as('33333333-3333-3333-3333-333333333333')));
  assert.throws(check, /another tenant/);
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
for (const [side, name, part] of [['before', 'units', 1], ['after', 'units', 1], ['after', 'units', 2], ['after', 'rigs', 1]])
  for (const form of ['phone', 'desk'])
    for (const theme of ['light', 'dark']) pictures.push({ side, name, theme, width: FORMS[form], file: pictureName(side, name, form, theme, part) });

test('the page shows the report, then each shot with before beside after', () => {
  const html = pageHtml('/a/2026-12-26-pipeline-TYRE-412', 'F1: <b> & "more"\nVISUAL: findings 1', pictures);
  assert.match(html, /^<!DOCTYPE html>/);
  assert.match(html, /<title>TYRE-412: before and after<\/title>/);
  assert.match(html, /<pre>F1: &#60;b&#62; &#38; &#34;more&#34;\nVISUAL: findings 1<\/pre>/);
  const shown = [...html.matchAll(/src="([^"]+)"/g)].map(([, file]) => file);
  assert.equal(shown.length, pictures.length);
  assert.deepEqual(shown.slice(3, 6), ['before-units-phone-dark.jpg', 'after-units-phone-dark.jpg', 'after-units-phone-dark-2.jpg']);
  assert.equal(html.match(/This page is new\./g).length, 4);
});

test('the page has no script, no link and nothing from outside', () => {
  const html = pageHtml('/a/run', 'See https://github.com/someone/repo/pull/1 and https://example.test/a.', pictures);
  assert.match(html, /<title>run: before and after<\/title>/);
  assert.doesNotMatch(html, /<script|<a |<link|https?:/i);
});
