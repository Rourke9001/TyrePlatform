#!/usr/bin/env node

import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { stripVTControlCharacters } from 'node:util';

import { isEntryPoint } from './entry-point.mjs';

// Claude Code's Read shrinks a picture that is taller than about 2,500 pixels, and small words are lost.
const PART_HEIGHT = 2400;
const PARTS = 3;
const HELP = `make visual-shots RUN=<run folder> ID=<id> WALK=<file> SIDE=before [FROM=<commit>]
make visual-shots RUN=<run folder> ID=<id> WALK=<file> SIDE=after

SIDE=before runs FROM, or the merge base with origin/develop, and clears the look. SIDE=after runs
your last commit. Both delete visual-<id>.md, so write the report last. Each starts an app of its own
and takes it away again, in about a minute. A walk is your own file, and runs once for each side:

  export default async ({ open, shot, side }) => {
    const page = await open("controller");
    await page.goto("/fleet");
    await page.getByText("SBX-H01").first().waitFor();
    await shot(page, "units");
  };

open(role, { phone })  a signed-in Playwright page for a "controller", "org admin", "depot manager",
                       "technician" or "driver". A driver has a phone with touch, the others a desk.
shot(page, "name")     the screen 390 and 1440 wide, each in daylight and night shift. A third argument,
                       { laptop: true }, adds 1280. Wait first for what you want to see. It is the whole
                       page from the top, in up to ${PARTS} pictures, so filter a long list first. With a dialog,
                       sheet or drawer open, or the page scrolled, it is the window as it stands. A page
                       left at its end is at its end in each width.
side                   "before" or "after". Every name needs both. Where the base has no such step, take
                       its nearest screen under that name. Only a page that the base lacks needs no before.

Sandbox Fleet has 4 rigs, SBX-H01 to SBX-H04 with two trailers each, looked at every two weeks until
yesterday. Two tyres are worn to the removal threshold, with their exceptions and value at risk.
One receipt has no price yet. The driver has SBX-H01 to inspect today. No other tenant may be used.

error    await page.route("/api/vehicles*", (route) => route.fulfill({ status: 500, json: {} })), then
         page.reload(). Begin with /api/: **/api/ also stops the app's own source files.
empty    the same with json: [], or whatever that call sends. loading: (route) => {} in its place
refused  ask the real server, as a role that may not, or with a value it refuses
upload   setInputFiles({ name: "a.jpg", mimeType: "image/jpeg", buffer: await page.screenshot({ type: "jpeg" }) })`;

const SANDBOX = '33333333-3333-3333-3333-333333333333';
const SEED_KEYS = {
  controller: 'sbcontroller1',
  driver: 'sbdriver1',
  'org admin': 'sbadmin1',
  'depot manager': 'sbmanager1',
  technician: 'sbtechnician1',
};
export const SIZES = [
  { form: 'phone', width: 390, height: 844 },
  { form: 'laptop', width: 1280, height: 800 },
  { form: 'desk', width: 1440, height: 900 },
];
export const THEMES = { light: 'daylight', dark: 'night shift' };
const WINDOWS = process.platform === 'win32';
const CLOUD = process.env.CLAUDE_CODE_REMOTE === 'true' || process.env.CLOUD === '1';
const TOP = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
const git = (...args) => execFileSync('git', args, { cwd: TOP, encoding: 'utf8' }).trim();
const md5 = (text) => createHash('md5').update(text).digest('hex');

export const playwright = () => createRequire(join(TOP, 'web', 'package.json'))('@playwright/test');

export function pictureName(side, name, form, theme, part = 1) {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) throw new Error(`"${name}" is no name for a shot: small letters, digits and -`);
  return `${side}-${name}-${form}-${theme}${part > 1 ? `-${part}` : ''}.png`;
}

export const OTHERS = '/other-tenants';
export function onlySandbox() {
  const others = new Set();
  return (request, response, next) => {
    const tenant = request.headers['x-tenant-id'];
    if (request.url === OTHERS) return response.end([...others].join());
    if (!tenant || tenant === SANDBOX) return next();
    others.add(tenant);
    response.writeHead(403).end();
  };
}

export function lacksRoute(routesFile, path) {
  const routes = [...routesFile.matchAll(/\bpath="(\/[^"]*)"/g)].map(([, route]) => route.replace(/:[^/]+/g, '[^/]+'));
  return routes.length > 0 && !routes.some((route) => new RegExp(`^${route}/?$`).test(path));
}

const undo = [];
let stopping;
function stop() {
  stopping ??= (async () => {
    while (undo.length > 0) {
      await undo
        .pop()()
        .catch((error) => {
          console.error(`visual-shots: could not clean up: ${error.message}`);
          process.exitCode = 1;
        });
    }
  })();
  return stopping;
}

function start(command, args, { cwd = TOP, env = {} } = {}) {
  const childEnv = { COMPOSE_PROJECT_NAME: 'tyreplatform', ...process.env, ...env };
  for (const name of ['MAKEFLAGS', 'MFLAGS', 'MAKELEVEL']) delete childEnv[name];
  const child = spawn(command, args, { cwd, env: childEnv, detached: !WINDOWS, shell: WINDOWS && command === 'npm' });
  const started = { child, over: false };
  let log = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => (log = (log + data).slice(-4000)));
  child.stdin.on('error', () => {});
  started.ended = new Promise((done) => {
    child.on('error', done).on('close', done);
  }).then((result) => {
    started.over = true;
    if (result !== 0) started.fault = new Error(`${command} ${args.join(' ').slice(0, 200)} ended with ${result}\n${log}`);
  });
  const exited = new Promise((done) => child.on('error', done).on('exit', done));
  // A program that taskkill misses keeps the pipes open until its database is dropped, so this waits for no output.
  started.kill = async () => {
    if (started.over) return;
    try {
      if (WINDOWS) execFileSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' });
      else process.kill(-child.pid, 'SIGTERM');
    } catch {
      // It ended by itself.
    }
    await exited;
  };
  return started;
}

async function finish(started) {
  await started.ended;
  if (started.fault) throw started.fault;
}

function goOn() {
  if (stopping) throw new Error('stopped');
}

async function run(command, args, options) {
  goOn();
  const started = start(command, args, options);
  undo.push(started.kill);
  await finish(started);
  goOn();
  undo.splice(undo.indexOf(started.kill), 1);
}

async function serve(address, command, args, options) {
  const server = start(command, args, options);
  undo.push(async () => {
    server.child.stdin.end();
    await Promise.race([server.ended, sleep(20_000, undefined, { ref: false })]);
    await server.kill();
  });
  for (const deadline = Date.now() + 300_000; Date.now() < deadline; await sleep(100)) {
    goOn();
    if (server.over) throw server.fault ?? new Error(`${command} ended early`);
    if (await fetch(address).then((response) => response.ok, () => false)) return;
  }
  throw new Error(`nothing answered at ${address} in 5 minutes`);
}

async function freePort() {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  probe.close();
  return port;
}

const WEB_SERVER = `
import { createServer } from 'vite';
const { API, WEB_PORT, TOOL } = process.env;
const { onlySandbox } = await import(TOOL);
const door = { name: 'only-sandbox', configureServer: ({ middlewares }) => void middlewares.use(onlySandbox()) };
const server = await createServer({ plugins: [door], server: { host: '127.0.0.1', port: Number(WEB_PORT), strictPort: true, proxy: { '/api': API } } });
await server.listen();
process.stdin.resume().on('end', () => process.exit());`;

function lock(file) {
  try {
    const pid = Number(readFileSync(file, 'utf8'));
    process.kill(pid, 0);
    throw new Error(`process ${pid} is taking these pictures now. Wait for it, or delete ${file} if it is something else`);
  } catch (error) {
    if (!['ENOENT', 'ESRCH'].includes(error.code)) throw error;
  }
  writeFileSync(file, String(process.pid));
  undo.push(async () => rmSync(file));
}

async function startApp(side, sha, name) {
  const tree = side === 'after' ? TOP : join(tmpdir(), name);
  // A cloud session's own commands name its only database, so that one is borrowed and put back.
  const database = `PG_DB=${CLOUD ? 'tyre' : name}`;
  const dropData = () => finish(start('make', [CLOUD ? 'db-reset' : 'db-drop', database]));
  const removeTree = async () => {
    if (tree === TOP || !existsSync(tree)) return;
    const removed = start('git', ['worktree', 'remove', tree]);
    await removed.ended;
    if (existsSync(join(tree, '.git'))) throw removed.fault;
    rmSync(tree, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  };
  await run('make', ['db-up']);
  if (!CLOUD) await dropData();
  await removeTree();
  undo.push(removeTree, dropData);
  if (tree !== TOP) {
    await run('git', ['worktree', 'add', '--detach', tree, sha]);
    await run('npm', ['ci', '--prefer-offline', '--no-audit', '--no-fund'], { cwd: join(tree, 'web') });
  }
  await run('make', ['db-reset', database], { cwd: tree });
  await run('make', ['db-volume', 'SIZE=small', database]);

  const apiPort = await freePort();
  const api = `http://127.0.0.1:${apiPort}`;
  await serve(`${api}/readyz`, 'make', ['-f', join(TOP, 'Makefile'), 'visual-api', database, `VISUAL_PORT=${apiPort}`], { cwd: tree });
  const webPort = await freePort();
  const app = `http://127.0.0.1:${webPort}`;
  await serve(app, process.execPath, ['--input-type=module', '-e', WEB_SERVER], {
    cwd: join(tree, 'web'),
    env: { API: api, WEB_PORT: String(webPort), TOOL: import.meta.url },
  });
  return app;
}

const NETWORK_CHANGED = 'net::ERR_NETWORK_CHANGED';
const LOADS = 3;

// A container that starts gives this PC a new network address, and Chromium then fails the requests it has waiting.
export function watchPages(browser) {
  const heard = new WeakMap();
  const lost = [];
  const isLost = (request) => request.failure()?.errorText === NETWORK_CHANGED;

  const watch = (page) => {
    const errors = [];
    let losses = 0;
    heard.set(page, errors);
    page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
    page.on('pageerror', (error) => errors.push(String(error)));
    page.on('requestfailed', (request) => isLost(request) && losses++);
    for (const name of ['goto', 'reload']) {
      const load = page[name].bind(page);
      page[name] = async (...args) => {
        const address = name === 'goto' ? args[0] : page.url();
        for (let count = 1; ; count++) {
          const before = { losses, errors: errors.length };
          const [loaded] = await Promise.allSettled([load(...args)]);
          await page.waitForLoadState('networkidle', { timeout: 3_000 }).catch(() => {});
          const hit = losses > before.losses;
          const again = hit && count < LOADS;
          if (hit) console.log(`the network changed while ${address} loaded, ${again ? `so it is loaded again, load ${count + 1} of ${LOADS}` : `and it is not loaded again after ${LOADS} loads`}`);
          if (again) errors.length = before.errors;
          else if (loaded.status === 'rejected') throw loaded.reason;
          else return loaded.value;
        }
      };
    }
  };

  browser.on('context', (context) => {
    context.on('page', watch);
    context.on('requestfailed', (request) => isLost(request) && lost.push(`${request.method()} ${request.url()}`));
  });
  return {
    errors: (page) => heard.get(page),
    networkChanged: () =>
      lost.length > 0 ? `\n${NETWORK_CHANGED} stopped requests during the walk (${lost.length}, the last one ${lost.at(-1)}): a container that starts changes this PC's network` : '',
  };
}

async function takeWalk(walk, side, app, isNew, look) {
  const { chromium, devices } = playwright();
  const browser = await chromium.launch({ handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });
  undo.push(() => browser.close());
  const pages = watchPages(browser);
  const taken = new Map();

  const open = async (role, { phone = role === 'driver' } = {}) => {
    if (!SEED_KEYS[role]) throw new Error(`there is no role "${role}": use ${Object.keys(SEED_KEYS).join(', ')}`);
    const user = md5(SEED_KEYS[role]).replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-');
    const { status } = await fetch(`${app}/api/me`, { headers: { 'X-Tenant-ID': SANDBOX, 'X-User-ID': user } });
    if (status !== 200) throw new Error(`the ${side} side's data has no ${role}: /api/me answered ${status}`);
    const device = phone ? devices['Pixel 7'] : { viewport: { width: 1440, height: 900 } };
    const context = await browser.newContext({ baseURL: app, ...device });
    context.setDefaultTimeout(15_000);
    await context.addInitScript(
      (who) => {
        if (location.href === 'about:blank') return;
        localStorage.setItem('tyre.dev.user-id', who.user);
        localStorage.setItem('tyre.dev.tenant-id', who.tenant);
        const style = Object.assign(document.createElement('style'), { textContent: '.dev-bar{display:none!important}' });
        addEventListener('DOMContentLoaded', () => document.head.append(style));
      },
      { user, tenant: SANDBOX },
    );
    return context.newPage();
  };

  const take = async (page, name, { form, width, height }, theme) => {
    const drawn = await page.evaluate(async () => {
      await document.fonts.ready;
      for (const motion of document.getAnimations()) if (motion.effect.getComputedTiming().endTime < Infinity) motion.finish();
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      const { scrollWidth, clientWidth, scrollHeight } = document.documentElement;
      const inside = new Set();
      let laidOver = false;
      for (const element of document.querySelectorAll('body *')) {
        const { position, overflowX, overflowY, textOverflow } = getComputedStyle(element);
        if (element.clientWidth < 2 || !element.checkVisibility({ visibilityProperty: true })) continue;
        laidOver ||= position === 'fixed';
        const tell = (how) => inside.add(`${how}: ${element.classList.length ? `.${[...element.classList].join('.')}` : element.localName}`);
        const scrolls = /auto|scroll/;
        if (overflowX !== 'visible' && element.scrollWidth > element.clientWidth)
          tell(textOverflow === 'ellipsis' ? 'shortened with dots' : scrolls.test(overflowX) ? 'scrolls sideways' : 'cut off');
        if (overflowY !== 'visible' && element.scrollHeight > element.clientHeight + 1) tell(scrolls.test(overflowY) ? 'scrolls down' : 'cut off below');
      }
      const whole = scrollY === 0 && !laidOver;
      return { whole, width: scrollWidth, height: whole ? scrollHeight : innerHeight, sideways: scrollWidth > clientWidth, inside: [...inside] };
    });
    // As high as the page, so that a bar that stays at the bottom is at the bottom of the picture.
    if (drawn.whole) {
      await page.setViewportSize({ width, height: Math.min(drawn.height, PARTS * PART_HEIGHT) });
      drawn.height = await page.evaluate(() => document.documentElement.scrollHeight);
    }
    for (let part = 1, y = 0; part <= PARTS && y < drawn.height; part++, y += PART_HEIGHT) {
      const file = pictureName(side, name, form, theme, part);
      if (taken.has(file)) throw new Error(`two shots have the name "${name}"`);
      const clip = { x: 0, y, width: drawn.width, height: Math.min(PART_HEIGHT, drawn.height - y) };
      const png = await page.screenshot({ ...(drawn.whole && { fullPage: true, clip }), animations: 'disabled', scale: 'css' });
      const twin = join(look, file.replace(/^after/, 'before'));
      const same = side === 'after' && existsSync(twin) && png.equals(readFileSync(twin));
      const facts = { ...drawn, file, side, name, width, theme, new: isNew(page), same, errors: pages.errors(page).splice(0) };
      taken.set(file, { png, facts });
      const words = [`${file}, ${drawn.whole ? 'the whole page' : 'the window'}`, ...(same ? ['same as before'] : []), ...(drawn.sideways ? ['the page scrolls sideways'] : [])];
      console.log([...words, ...drawn.inside, ...facts.errors.map((error) => `console error: ${error}`)].join('\n  '));
    }
    await page.setViewportSize({ width, height });
    if (drawn.height > PARTS * PART_HEIGHT)
      console.log(`  the page is ${drawn.height} high, and only the first ${PARTS * PART_HEIGHT} were taken`);
  };

  const shot = async (page, name, { laptop = false } = {}) => {
    const viewport = page.viewportSize();
    const atEnd = await page.evaluate(() => scrollY > 0 && scrollY + innerHeight > document.documentElement.scrollHeight - 2);
    for (const size of SIZES.filter(({ form }) => laptop || form !== 'laptop')) {
      await page.setViewportSize({ width: size.width, height: size.height });
      if (atEnd) await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
      for (const theme of Object.keys(THEMES)) {
        await page.emulateMedia({ colorScheme: theme });
        await take(page, name, size, theme);
      }
    }
    await page.emulateMedia({ colorScheme: null });
    await page.setViewportSize(viewport);
  };

  const failure = await Promise.resolve({ open, shot, side }).then(walk).then(() => null, (error) => error);
  const others = await (await fetch(app + OTHERS)).text();
  if (others) throw new Error(`the walk asked for the data of another tenant, ${others}, so no picture was saved`);
  if (failure) throw new Error(`the walk failed, so no picture was saved: ${stripVTControlCharacters(String(failure.stack ?? failure))}${pages.networkChanged()}`);
  return [...taken.values()];
}

function lastCommit() {
  const open = git('status', '--porcelain', '--', 'web', 'api', 'db');
  if (open) throw new Error(`commit these first:\n${open}`);
  return git('rev-parse', 'HEAD');
}

function baseCommit(from) {
  const sha = git('rev-parse', '--verify', `${from || git('merge-base', 'origin/develop', 'HEAD')}^{commit}`);
  if (git('show', `${sha}:Makefile`).includes('PG_DB')) return sha;
  throw new Error(`${sha} cannot run beside another app, because its Makefile has no PG_DB. Name a later commit in FROM`);
}

async function takeSide(side, runFolder, id, walkFile, from) {
  const look = join(resolve(runFolder), `visual-${id}`);
  const shotsFile = join(look, 'shots.json');
  const { default: walk } = await import(pathToFileURL(resolve(walkFile)));
  const sha = side === 'before' ? baseCommit(from) : lastCommit();
  if (side === 'after' && !existsSync(shotsFile)) throw new Error('run SIDE=before first');
  const last = side === 'before' ? { before: sha, pictures: [] } : JSON.parse(readFileSync(shotsFile, 'utf8'));
  const kept = last.pictures.filter((picture) => picture.side === 'before');
  const routes = git('show', `${last.before}:web/src/routes.tsx`);
  const save = (facts) => writeFileSync(shotsFile, JSON.stringify({ before: last.before, ...facts }, null, 1));

  const name = `visual_${side}_${md5(TOP).slice(0, 8)}`;
  lock(join(tmpdir(), `${name}.pid`));
  mkdirSync(look, { recursive: true });
  rmSync(`${look}.md`, { force: true });
  if (side === 'before') rmSync(shotsFile, { force: true });
  else save({ pictures: kept });
  const stale = side === 'before' ? /^(before|after)-.*\.png$/ : /^after-.*\.png$/;
  for (const file of readdirSync(look)) if (stale.test(file)) rmSync(join(look, file));

  const app = await startApp(side, sha, name);
  const taken = await takeWalk(walk, side, app, (page) => lacksRoute(routes, new URL(page.url()).pathname), look);
  if (side === 'after' && lastCommit() !== sha) throw new Error('the checkout moved to another commit during the walk');
  for (const { png, facts } of taken) writeFileSync(join(look, facts.file), png);
  save({ [side]: sha, pictures: [...kept, ...taken.map(({ facts }) => facts)] });
  console.log(`${taken.length} pictures of ${side}, ${sha}, in ${look}`);
}

async function main([side, runFolder, id, walkFile, from]) {
  if (side === '--help') return console.log(HELP);
  if (!['before', 'after'].includes(side) || !runFolder || !/^[\w.-]+$/.test(id ?? '') || !walkFile) {
    console.error(HELP);
    process.exit(2);
  }
  const halt = (words) => {
    if (stopping) return;
    console.error(`visual-shots: ${words}`);
    stop().then(() => process.exit(1));
  };
  process.on('uncaughtException', (error) => halt(error.stack));
  for (const signal of ['SIGINT', 'SIGBREAK', 'SIGTERM', 'SIGHUP']) process.on(signal, () => halt(`${signal}, so it takes the app away and stops`));
  await takeSide(side, runFolder, id, walkFile, from).catch((error) => {
    if (!stopping) console.error(`visual-shots: ${error.message}`);
    process.exitCode = 1;
  });
  await stop();
  process.exit();
}

if (isEntryPoint(import.meta.url)) await main(process.argv.slice(2));
