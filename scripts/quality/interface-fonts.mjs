// Offline synthetic rendering probe. No server, user data, device sign-in or installation.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  languages,
  registeredScopes,
} from '../../apps/aerial-book-builder/scripts/interface-catalog.mjs';

const app = fileURLToPath(new URL('../../apps/aerial-book-builder/', import.meta.url));
const { chromium } = createRequire(resolve(app, 'package.json'))('playwright');
const read = (name) => readFileSync(resolve(app, 'src', name), 'utf8');
const locales = Object.fromEntries(
  Array.from(read('localization/locales.ts').matchAll(/^\s*(\w+): '([^']+)',/gm), (m) => [
    m[1],
    m[2],
  ]),
);
assert.deepEqual(Object.keys(locales), ['en', 'es', ...languages]);
// Evaluate the desktop stack including the local Windows fallback fonts.
const font = read('service/workspace.css').match(/^\s*font-family:\s*([^;]*);/m)?.[1];
assert.ok(font?.includes('sans-serif'));
const inputs = Object.fromEntries(Object.keys(locales).map((code) => [code, new Set()]));
function include(code, text) {
  for (const letter of text) if (/[\p{L}\p{N}\p{P}\p{S}]/u.test(letter)) inputs[code].add(letter);
}
for (const [code, title] of Object.entries(locales)) include(code, title);
const samples = { en: 'Back', es: 'Inventario' };
for (const code of languages) {
  for (const scope of registeredScopes()) {
    const labels = JSON.parse(read('localization/' + scope + '/' + code + '.json'));
    samples[code] ??= labels.Inventory || labels.Back;
    for (const [key, label] of Object.entries(labels)) {
      if (code === languages[0]) include('en', key);
      include(code, label);
    }
  }
  assert.ok(samples[code]);
}
for (const entry of readdirSync(resolve(app, 'src/service/interfaceLanguage'))) {
  if (entry.endsWith('.ts') && !entry.includes('.test.'))
    include('es', read('service/interfaceLanguage/' + entry));
}
const letters = Object.fromEntries(Object.entries(inputs).map(([code, set]) => [code, [...set]]));
assert.ok(
  process.argv.length === 2 || (process.argv.length === 3 && process.argv[2] === '--samples'),
);
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({
    viewport: { width: 1080, height: 720 },
    offline: true,
    serviceWorkers: 'block',
  });
  const output = await page.evaluate(
    async ({ font, locales, letters, samples }) => {
      document.body.style.cssText =
        'display:grid;grid-template-columns:repeat(3,1fr);background:#101012;color:#f5f5f7;gap:9px;margin:20px';
      document.body.style.fontFamily = font;
      for (const [code, title] of Object.entries(locales)) {
        const box = document.createElement('div');
        box.style.cssText =
          'display:flex;align-items:center;justify-content:space-between;background:#1b1b1f;border-radius:6px;color:#dedee3;padding:14px;height:52px;gap:8px;';
        box.lang = code;
        const heading = document.createElement('b');
        heading.style.fontSize = '22px';
        heading.textContent = title;
        const example = document.createElement('span');
        example.style.cssText = 'color:#a9d3ff;font-size:19px';
        example.textContent = samples[code];
        box.append(heading, example);
        document.body.appendChild(box);
      }
      await document.fonts.ready;
      const canvas = document.createElement('canvas');
      canvas.width = 68;
      canvas.height = 70;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      function ink(letter) {
        ctx.clearRect(0, 0, 68, 70);
        ctx.fillText(letter, 34, 47);
        return ctx.getImageData(0, 0, 68, 70).data;
      }
      const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
      const issues = {},
        counts = {};
      for (const [code, chars] of Object.entries(letters)) {
        document.documentElement.lang = code;
        ctx.font = '450 32px ' + font;
        ctx.textAlign = 'center';
        // Compare each symbol with blank, unassigned, noncharacter and replacement markers.
        // Joining forms and the meaning of a translation still need visual review.
        const absent = ['', '\u0378', '\u{10FFFF}', '\uFFFD'].map(ink);
        const fails = (letter) => {
          const data = ink(letter);
          return absent.some((other) => same(other, data));
        };
        if (fails('P') || !fails('\u0378') || !fails('')) throw Error('Invalid rendering controls');
        const missing = chars.filter(fails);
        if (missing.length) issues[code] = missing;
        counts[code] = chars.length;
      }
      return { issues, counts };
    },
    { font, locales, letters, samples },
  );
  if (process.argv[2] === '--samples') {
    writeFileSync('interface-samples.png', await page.screenshot({ fullPage: true }), {
      flag: 'wx',
    });
  }
  console.log(JSON.stringify(output));
  assert.deepEqual(output.issues, {});
} finally {
  await browser.close();
}
