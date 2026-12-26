#!/usr/bin/env node

import { readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { SIZES, THEMES, playwright } from './visual-shots.mjs';

const LIMIT_MB = 16;
const escaped = (text) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

export function pageHtml(run, report, pictures, address) {
  const title = `${[...new Set(basename(run).match(/TYRE-\d+/g))].join(' ') || basename(run)}: before and after`;
  const figure = (side, name, { form, width }, theme) => {
    const of = (wanted) => pictures.filter((p) => p.side === wanted && p.name === name && p.width === width && p.theme === theme);
    const same = side === 'before' && of('after').length > 0 && of('after').every((p) => p.same);
    const images = same ? [] : of(side).map(({ file }) => `<img src="${address.get(file)}" alt="${name}, ${side}" loading="lazy">`);
    const none = same ? 'The same.' : side === 'before' ? 'This page is new.' : 'No picture.';
    return `<figure><figcaption>${side}, ${form}, ${THEMES[theme]}</figcaption>${images.join('') || none}</figure>`;
  };
  const pair = (name, size, theme) =>
    `<div class="${size.form}">${figure('before', name, size, theme)}${figure('after', name, size, theme)}</div>`;
  const sections = [...new Set(pictures.map(({ name }) => name))].map((name) => {
    const sizes = SIZES.filter(({ width }) => pictures.some((p) => p.name === name && p.width === width));
    const pairs = sizes.flatMap((size) => Object.keys(THEMES).map((theme) => pair(name, size, theme)));
    return `<h2>${name}</h2>\n${pairs.join('\n')}`;
  });
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escaped(title)}</title>
<meta name="claude:search" content="Screens of an app before and after a change, side by side, under the report of the check.">
<style>
:root{color-scheme:light dark}
body{margin:0;padding:16px;font:16px/1.5 system-ui,sans-serif}
pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;max-width:80ch}
.phone{display:inline-grid;width:min(100%,640px);margin-right:16px}.laptop,.desk{display:grid}
.phone,.laptop,.desk{grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
figure{margin:0 0 16px}img{display:block;width:100%}figcaption{font-size:14px}
</style></head><body>
<h1>${escaped(title)}</h1>
<pre>${escaped(report.replace(/\bhttps?:\/\/\S+/g, '(link left out)'))}</pre>
${sections.join('\n')}
</body></html>
`;
}

async function shrink(pictures, look) {
  const twins = new Set(pictures.filter((p) => p.same).map((p) => p.file.replace(/^after/, 'before')));
  const address = new Map();
  const browser = await playwright().chromium.launch();
  try {
    const sheet = await browser.newPage();
    for (const { file, same } of pictures.filter((p) => !twins.has(p.file))) {
      const data = await sheet.evaluate(async (png) => {
        const image = Object.assign(new Image(), { src: `data:image/png;base64,${png}` });
        await image.decode();
        const scale = Math.min(1, 960 / image.width);
        const canvas = Object.assign(document.createElement('canvas'), { width: image.width * scale, height: image.height * scale });
        const pen = Object.assign(canvas.getContext('2d'), { imageSmoothingQuality: 'high' });
        pen.drawImage(image, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL('image/webp', 0.7);
      }, readFileSync(join(look, file), 'base64'));
      address.set(file, data);
      if (same) address.set(file.replace(/^after/, 'before'), data);
    }
    return address;
  } finally {
    await browser.close();
  }
}

async function main(runFolder, id) {
  if (!runFolder || !id) throw new Error('usage: make visual-page RUN=<run folder> ID=<id>');
  const look = join(resolve(runFolder), `visual-${id}`);
  const { pictures } = JSON.parse(readFileSync(join(look, 'shots.json'), 'utf8'));
  const html = pageHtml(resolve(runFolder), readFileSync(`${look}.md`, 'utf8'), pictures, await shrink(pictures, look));
  const megabytes = html.length / 1e6;
  console.log(`${pictures.length} pictures, ${megabytes.toFixed(1)} MB`);
  if (megabytes > LIMIT_MB) throw new Error(`a page of more than ${LIMIT_MB} MB cannot be published, so take fewer shots`);
  writeFileSync(`${look}.html`, html);
  console.log(`${look}.html`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await main(...process.argv.slice(2)).catch((error) => {
    console.error(`visual-page: ${error.message}`);
    process.exitCode = 1;
  });
