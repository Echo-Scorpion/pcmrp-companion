// Run from apps/aerial-book-builder with node --test src/service/procedureImport/browser.mjs.
// Playwright serves the synthetic page, PDF worker and packaged resources from memory.
// No server, production service, installed app, real files or credentials are needed.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { chromium } from '@playwright/test';
import { build } from 'esbuild';

const origin = 'https://procedure-import.test';
const assets = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
let browser, bundle;

before(async () => {
  bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: [
        "import {StrictMode,useState} from 'react';",
        "import {createRoot} from 'react-dom/client';",
        "import './src/service/workspace.css';",
        "import {LeanDraftContext} from './src/service/leanDrafts';",
        "import ProcedureImport from './src/service/procedureImport';",
        "import {readSource} from './src/service/procedureImport/source';",
        "import {mapDraft} from './src/service/procedureImport/mapping';",
        "import {newProcedure,newStep} from './src/service/procedureWork';",
        "const root=createRoot(document.getElementById('root'));",
        "const book={values:new Map(),scope:'review'};",
        "const word=async(file,signal)=>{window.signal=signal; if(window.hold)await new Promise(resolve=>window.release=resolve); return ['Check label','Signal A\\tSignal B'];};",
        'function Editor({disabled}){const [draft,setDraft]=useState(newProcedure({}));return <form onSubmit={e=>{e.preventDefault();window.submitted=true}}><ProcedureImport readWord={word} draft={draft} disabled={disabled} apply={(content,at)=>{window.applied={content,at};setDraft(content)}} /></form>}',
        "window.render=(disabled=false,scope='review')=>root.render(<StrictMode><LeanDraftContext.Provider key={scope} value={{...book,scope}}><Editor disabled={disabled}/></LeanDraftContext.Provider></StrictMode>);",
        'window.render();',
        "window.load = async (text,name='test.pdf') => {",
        ' const source=await readSource(new File([text],name), async()=>[],new AbortController().signal);',
        " const draft={...newProcedure({}),translations:[{language:'fr',title:'Essai',steps:[newStep()]}]};",
        " return {source,draft:mapDraft(draft,source,'fill').content}",
        '};',
      ].join('\n'),
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'in-memory',
    format: 'esm',
    define: { 'process.env.NODE_ENV': '"development"', 'import.meta.env.DEV': 'false' },
    plugins: [
      {
        name: 'pdf-worker-url',
        setup(build) {
          build.onResolve({ filter: /pdf\.worker\.min\.mjs\?url$/ }, () => ({
            path: 'worker',
            namespace: 'pdf-worker',
          }));
          build.onLoad({ filter: /.*/, namespace: 'pdf-worker' }, () => ({
            contents: "export default '/worker.mjs'",
          }));
        },
      },
    ],
  });
  browser = await chromium.launch();
});
after(async () => browser?.close());

async function openPage(t) {
  const page = await browser.newPage({ offline: true, serviceWorkers: 'block' });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.setDefaultTimeout(25_000);
  await page.route('**/*', async (route) => {
    const { origin: host, pathname } = new URL(route.request().url());
    if (host === origin) {
      if (pathname === '/')
        return route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><html><head><link rel="stylesheet" href="/stdin.css"></head><body><main class="companion-workspace lean-area" id="root"></main><script type="module" src="/stdin.js"></script></body></html>',
        });
      if (pathname === '/worker.mjs')
        return route.fulfill({
          contentType: 'application/javascript',
          body: await readFile(join(assets, 'build/pdf.worker.min.mjs')),
        });
      const resource = /^\/drawing-assets\/(cmaps|standard_fonts|wasm|iccs)\/([\w.-]+)$/.exec(
        pathname,
      );
      if (resource)
        return route.fulfill({ body: await readFile(join(assets, resource[1], resource[2])) });
      const file = bundle.outputFiles.find((f) => f.path.endsWith(pathname.slice(1)));
      if (file)
        return route.fulfill({
          contentType: pathname.endsWith('.css') ? 'text/css' : 'application/javascript',
          body: Buffer.from(file.contents),
        });
    }
    errors.push('Unexpected request ' + route.request().url());
    return route.abort();
  });
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  await page.goto(origin);
  return page;
}

// A two-page manual with a text layer on the first page, and only raster pixels on the second.
function manual() {
  function stream(value, extra = '') {
    return '<< /Length ' + value.length + ' ' + extra + ' >>\nstream\n' + value + '\nendstream';
  }
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 360 540] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 540 360] /Resources << /XObject << /Scan 8 0 R >> >> /Contents 7 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    stream('BT /F1 18 Tf 40 480 Td (Check the label) Tj 0 -30 Td (A-205, 0.025 mm) Tj ET'),
    stream('q 540 0 0 360 0 0 cm /Scan Do Q'),
    stream(
      '00ff00>',
      '/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /ASCIIHexDecode',
    ),
  ];
  let pdf = '%PDF-1.7\n';
  const offsets = objects.map((content, i) => {
    const offset = pdf.length;
    pdf += i + 1 + ' 0 obj\n' + content + '\nendobj\n';
    return String(offset).padStart(10, '0') + ' 00000 n \n';
  });
  return (
    pdf +
    'xref\n0 9\n0000000000 65535 f \n' +
    offsets.join('') +
    'trailer\n<< /Size 9 /Root 1 0 R >>\nstartxref\n' +
    pdf.length +
    '\n%%EOF\n'
  );
}

test('uses packaged PDF.js for ordered text, an opt-in photo and an editable scan with a matching translated caption', async (t) => {
  const page = await openPage(t);
  const value = await page.evaluate(async (pdf) => {
    const { source, draft } = await window.load(pdf);
    const photo = draft.steps[1].photo;
    const image = new Image();
    image.src = 'data:' + photo.mime + ';base64,' + photo.data;
    await image.decode();
    const ctx = new OffscreenCanvas(1, 1).getContext('2d');
    ctx.drawImage(image, 0, 0, 1, 1);
    return {
      text: draft.steps[0].instruction,
      scan: draft.steps[1].instruction,
      expected: draft.steps[1].expected,
      optional: !!source.rows[0].parts[0].photo && !draft.steps[0].photo,
      captions: draft.translations[0].steps[1].captions,
      size: atob(photo.data).length,
      width: image.width,
      height: image.height,
      rgb: Array.from(ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)),
      filename: JSON.stringify(draft).includes('test.pdf'),
    };
  }, manual());
  assert.equal(value.text, 'Check the label\nA-205, 0.025 mm');
  assert.equal(value.scan, '');
  assert.equal(value.expected, '');
  assert.ok(value.optional);
  assert.deepEqual(value.captions, ['']);
  assert.ok(
    value.size > 0 && value.size <= 120_000 && value.width <= 1600 && value.width > value.height,
  );
  assert.ok(value.rgb[1] > 240 && value.rgb[0] < 10 && value.rgb[2] < 10);
  assert.equal(value.filename, false);
});

const button = (page, name) => page.getByRole('button', { name, exact: typeof name === 'string' });
const picker = (page) => page.locator('input[type=file]');
const fixture = (name, text = 'synthetic') => ({
  name,
  mimeType: 'application/octet-stream',
  buffer: Buffer.from(text),
});

test('the queue isolates failures, keeps unselected work, and writes only after explicit review', async (t) => {
  const page = await openPage(t);
  await button(page, 'Import files').click();
  await picker(page).setInputFiles([
    fixture('A.txt', 'Gate A\nGate B'),
    fixture('B.docx'),
    fixture('bad.doc'),
  ]);
  await page.getByText(/Choose a PDF, DOCX or UTF-8 TXT file/).waitFor();
  await page.getByLabel('Step title', { exact: true }).fill('Read the gauge');
  await page.getByLabel('Instruction', { exact: true }).fill('Face the label.');
  await page.getByLabel('Expected result', { exact: true }).fill('Mark visible.');
  await page.getByLabel('Expected result', { exact: true }).press('Enter');
  await page.getByLabel('Expected result', { exact: true }).fill('Mark visible.');
  await button(page, 'Only this step').click();
  await button(page, 'Review 1 step').click();
  assert.equal(await button(page, 'Add 1 step to draft').isEnabled(), false);
  assert.equal(await page.evaluate(() => !!window.applied || !!window.submitted), false);
  await page.getByLabel(/I checked/).check();
  await button(page, 'Add 1 step to draft').click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  const result = await page.evaluate(() => window.applied);
  assert.equal(result.at, 0);
  assert.deepEqual(result.content.steps, [
    {
      title: 'Read the gauge',
      instruction: 'Face the label.',
      expected: 'Mark visible.',
      warning: null,
    },
  ]);
  await button(page, /Import files/).click();
  await page.getByText('Gate B', { exact: true }).first().waitFor();
  await page.getByLabel('Source file', { exact: true }).selectOption({ index: 1 });
  await button(page, 'Review 2 steps').click();
  await page
    .getByText(/different procedure/i)
    .first()
    .waitFor();
  await page.getByLabel(/I checked/).check();
  await button(page, 'Add 2 steps to draft').click();
  const next = await page.evaluate(() => window.applied);
  assert.equal(next.at, 1);
  assert.equal(next.content.steps[2].instruction, 'Signal A\tSignal B');
  assert.equal(next.content.steps[2].expected, '');
});

test('the dialog cancels a late reader, keeps successful files across remounts and isolates changes of access', async (t) => {
  const page = await openPage(t);
  await page.evaluate(() => (window.hold = true));
  await button(page, 'Import files').click();
  await picker(page).setInputFiles([fixture('Steps.txt', 'Inspect pin'), fixture('Later.docx')]);
  await page.waitForFunction(() => !!window.release);
  await button(page, 'Stop reading').click();
  await page.evaluate(() => window.release());
  await page.getByLabel('Step title', { exact: true }).fill('Keep this edit');
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.signal.aborted), true);
  assert.equal(
    await button(page, 'Import files · 1 queued').evaluate((el) => el === document.activeElement),
    true,
  );
  await page.evaluate(() => window.render(true));
  await page.locator('button:disabled').first().waitFor();
  await page.evaluate(() => window.render());
  await button(page, 'Import files · 1 queued').click();
  assert.equal(await page.getByLabel('Step title', { exact: true }).inputValue(), 'Keep this edit');
  await page.evaluate(() => {
    window.release = null;
  });
  await picker(page).setInputFiles([fixture('Late.docx')]);
  await page.waitForFunction(() => !!window.release);
  await page.evaluate(() => window.render(false, 'other-person'));
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  await page.evaluate(() => window.release());
  assert.equal(await page.evaluate(() => window.signal.aborted), true);
  await button(page, 'Import files').click();
  await button(page, 'Choose files').waitFor();
  assert.equal(await page.getByLabel('Source file', { exact: true }).count(), 0);
});

test('the PDF photo, caption and scan survive mapping on wide and narrow screens', async (t) => {
  const page = await openPage(t);
  await page.setViewportSize({ width: 1280, height: 800 });
  await button(page, 'Import files').click();
  await picker(page).setInputFiles([fixture('Assembly manual.pdf', manual())]);
  await button(page, 'Actual size').waitFor();
  const dialog = page.getByRole('dialog');
  const fits = () => dialog.evaluate((el) => el.scrollWidth === el.clientWidth);
  assert.ok(await fits());
  const fitsPhoto = () =>
    page
      .getByRole('region', { name: 'Page photo' })
      .evaluate((el) => el.scrollHeight === el.clientHeight);
  const seesAction = () =>
    button(page, 'Review 2 steps').evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return document.elementFromPoint(rect.left + 4, rect.top + 4) === el;
    });
  assert.ok(await fitsPhoto());
  assert.ok(await seesAction());
  await page.getByLabel('Attach this page as a photo').check();
  await page.getByLabel('Photo description', { exact: true }).fill('Label location');
  await button(page, 'Next step').click();
  assert.equal(await page.getByLabel('Attach this page as a photo').isChecked(), true);
  await page.setViewportSize({ width: 390, height: 720 });
  assert.ok(await fits());
  assert.ok(await fitsPhoto());
  assert.ok(await seesAction());
  await button(page, 'Actual size').click();
  assert.ok(await fits());
  await page.getByLabel('Instruction', { exact: true }).fill('Check the mark');
  await page.getByLabel('Expected result', { exact: true }).fill('Green mark visible');
  await page.getByLabel('Photo description', { exact: true }).fill('Sample');
  await button(page, 'Review 2 steps').click();
  assert.ok(await fits());
  await page.getByLabel(/I checked/).check();
  await button(page, 'Add 2 steps to draft').click();
  await dialog.waitFor({ state: 'detached' });
  const result = await page.evaluate(() => window.applied.content.steps);
  assert.deepEqual(
    result.map((step) => step.photo.alt),
    ['Label location', 'Sample'],
  );
  assert.equal(result[1].instruction, 'Check the mark');
  assert.equal(result[1].expected, 'Green mark visible');
});

test('large sources require an explicit subset, and a rejected split leaves edits intact', async (t) => {
  const page = await openPage(t);
  await page.setViewportSize({ width: 360, height: 740 });
  await button(page, 'Import files').click();
  const label = 'Bulk SOP';
  const many = Array.from({ length: 42 }, (_, i) => 'Read mark ' + (i + 1));
  await picker(page).setInputFiles([fixture(label + '.txt', many.join('\n'))]);
  await page.getByText(/Only 40 more steps fit/).waitFor();
  assert.equal(await button(page, 'Review 42 steps').isEnabled(), false);
  await page.setViewportSize({ width: 1280, height: 800 });
  const list = page.getByRole('navigation', { name: 'Steps in file' });
  const first = button(list, '1 · Read mark 1');
  await first.press('ArrowDown');
  await page.waitForFunction(
    () => document.activeElement?.textContent.includes('2 · Read mark 2'),
    null,
    { timeout: 3000 },
  );
  await page.keyboard.press('Tab');
  assert.equal(await list.evaluate((el) => el.contains(document.activeElement)), false);
  await button(page, 'Previous step').click();
  await page.setViewportSize({ width: 360, height: 740 });
  await button(page, 'First 40 steps').click();
  assert.ok(await button(page, 'Review 40 steps').isEnabled());
  await button(page, 'Only this step').click();
  const instruction = page.getByLabel('Instruction', { exact: true });
  await instruction.fill('0'.repeat(1500));
  await button(page, 'Split long instructions').click();
  await page.getByText(/No safe break/).waitFor();
  assert.equal((await instruction.inputValue()).length, 1500);
  await instruction.fill('Check 12.04±0.003. '.repeat(95));
  await button(page, 'Split long instructions').click();
  await button(page, 'Review 2 steps').click();
  await page.getByText(/41 left in this file/).waitFor();
  await button(page, 'Edit step 2').click();
  await page.waitForFunction(
    () => document.activeElement?.getAttribute('aria-label') === 'Step title',
    null,
    { timeout: 3000 },
  );
  assert.equal(await page.getByLabel('Step in source').inputValue(), '1');
  await button(page, 'Remove file').click();
  await button(page, 'Keep').click();
  assert.equal(await page.getByLabel('Step in source').inputValue(), '1');
  await button(page, 'Remove file').click();
  await button(page, 'Discard file').click();
  await button(page, 'Choose files').waitFor();
  assert.equal(await page.evaluate(() => !!window.applied || !!window.submitted), false);
});

test('a bad PDF never leaks an incomplete draft or blocks the next file', async (t) => {
  const page = await openPage(t);
  await button(page, 'Import files').click();
  await picker(page).setInputFiles([
    fixture('broken.pdf', '%PDF-1.7\ntruncated'),
    fixture('valid.txt', 'Read the drawing'),
  ]);
  await page.getByText(/could not be opened/).waitFor();
  await page.getByLabel('Instruction', { exact: true }).waitFor();
  assert.equal(
    await page.getByLabel('Instruction', { exact: true }).inputValue(),
    'Read the drawing',
  );
  assert.equal(await page.getByLabel('Source file', { exact: true }).locator('option').count(), 1);
});
