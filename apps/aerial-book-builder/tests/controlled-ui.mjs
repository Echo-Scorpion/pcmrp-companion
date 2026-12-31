// Run from the app directory with node tests/controlled-ui.mjs for the offline smoke.
// The opt-in signed case runs through python/pilot_tests/controlled_browser.py.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { createServer as freePort } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { chromium, expect } from '@playwright/test';
import tailwind from '@tailwindcss/vite';

const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const stamp = { sid: context.actor_sid, name: 'Test operator', at: '2026-12-24T01:00:00Z' };
const records = [],
  links = [],
  entries = [],
  failures = [];
let original;
function fixture({ path, commandId, body: text }) {
  const body = JSON.parse(text);
  assert.deepEqual(body.expected_context, context);
  const [, system, action] = path.split('/');
  const forms = system === 'forms';
  assert.equal(Boolean(commandId), !['detail', 'list', 'content'].includes(action));
  switch (action) {
    case 'list': {
      const rows = body.view === 'links' ? links : records;
      const items = rows
        .filter(
          (row) =>
            (row.publication.kind === 'form') === forms &&
            (!body.code || body.code === row.publication.code),
        )
        .filter((row) => body.view !== 'catalog' || row.publication.status === 'current');
      return { items, next_offset: null };
    }
    case 'detail': {
      const item = body.link_id
        ? links.find((row) => row.link.link_id === body.link_id)
        : records.find(
            (row) =>
              row.publication.code === body.code &&
              (!body.revision || row.publication.revision === body.revision),
          );
      assert.ok(item);
      return {
        ...item,
        entry: body.link_id
          ? (entries.findLast(
              (row) =>
                row.linkId === body.link_id &&
                (!body.version || row.entry.version === body.version),
            )?.entry ?? null)
          : null,
      };
    }
    case 'upload':
      assert.ok(!text.includes('private-filename'));
      original = { file: body.file, data_base64: body.data_base64 };
      return { upload_id: body.upload_id, received: body.file.byte_length };
    case 'content':
      assert.equal(body.sha256, original.file.sha256);
      return { ...original, code: body.code, revision: body.revision };
    case 'approve': {
      assert.equal(body.confirmed, true);
      const revision = String(Number(body.expected_revision) + 1);
      const { code, label, title, reason, scope, instructions, source, reference, source_version } =
        body;
      for (const row of records.filter((row) => row.publication.code === code))
        Object.assign(row.publication, {
          status: 'superseded',
          latest_revision: revision,
          latest_label: label,
        });
      const publication = {
        code,
        revision,
        label,
        title,
        scope,
        reason,
        kind: forms ? 'form' : body.kind,
        approved: stamp,
        withdrawn: null,
        withdrawal_reason: null,
        latest_revision: revision,
        latest_label: label,
        status: 'current',
      };
      const definition = {
        instructions,
        source,
        reference,
        source_version,
        file: forms ? null : original.file,
        pages: forms ? null : 1,
        fields: body.fields ?? [],
      };
      records.unshift({ publication, definition, link: null });
      return { code, revision };
    }
    case 'pin':
    case 'issue': {
      const { code, revision, scope, note } = body;
      const link_id = randomUUID();
      const record = records.find(
        (row) => row.publication.code === code && row.publication.revision === revision,
      );
      assert.ok(record);
      links.unshift({
        ...record,
        link: {
          scope,
          note,
          link_id,
          issued: stamp,
          version: '0',
          stage: null,
          updated: null,
          exceptions: [],
        },
      });
      return { code, revision, link_id, version: '0' };
    }
    case 'respond': {
      const issue = links.find((row) => row.link.link_id === body.link_id);
      assert.equal(body.expected_version, issue.link.version);
      assert.equal(body.signed, body.stage !== 'draft');
      const version = String(Number(body.expected_version) + 1);
      const { answers, stage, note, reason, link_id } = body;
      entries.push({
        linkId: link_id,
        entry: { version, stage, note, reason, answers, recorded: stamp, exceptions: [] },
      });
      Object.assign(issue.link, { stage, version, updated: stamp });
      return {
        version,
        code: issue.publication.code,
        revision: issue.publication.revision,
        link_id,
      };
    }
    case 'withdraw': {
      const { code, revision, reason } = body;
      const record = records.find(
        (row) => row.publication.code === code && row.publication.revision === revision,
      );
      Object.assign(record.publication, {
        status: 'withdrawn',
        withdrawn: stamp,
        withdrawal_reason: reason,
      });
      return { code, revision };
    }
    default:
      throw new Error('Unexpected fixture route ' + path);
  }
}

const appRoot = fileURLToPath(new URL('../', import.meta.url));
assert.equal(
  await realpath(process.cwd()),
  await realpath(appRoot),
  'Run this fixture from the app directory.',
);
const scratch = resolve(appRoot, '../../tmp');
await mkdir(scratch, { recursive: true });
const cacheDir = await mkdtemp(join(scratch, 'controlled-vite-'));
const listener = freePort();
await new Promise((resolve) =>
  listener.listen(Number(process.env.CONTROLLED_PORT ?? 0), '127.0.0.1', resolve),
);
const port = listener.address().port;
await new Promise((resolve) => listener.close(resolve));
const screenshots = process.env.CONTROLLED_SCREENSHOTS
  ? resolve('../../tmp/controlled-shots')
  : undefined;
if (screenshots) await mkdir(screenshots, { recursive: true });
const server = await createServer({
  configFile: false,
  envFile: false,
  cacheDir,
  mode: 'test',
  server: { host: '127.0.0.1', port, watch: null, hmr: false, strictPort: true },
  esbuild: { jsx: 'automatic' },
  plugins: [
    {
      name: 'controlled-focus',
      enforce: 'pre',
      transform(code, id) {
        if (id.endsWith('/src/index.css'))
          return code.replace(
            "@import 'tailwindcss';",
            "@import 'tailwindcss' source(none);\n@source './components/PageHeader.tsx';",
          );
      },
    },
    tailwind(),
    {
      name: 'controlled-test-shell',
      configureServer(server) {
        server.middlewares.use('/controlled-test', (_request, response) => {
          response.setHeader('Content-Type', 'text/html');
          response.end(
            '<!doctype html><html lang="en"><head><meta charset="UTF-8"></head><body><div id="root"></div><script type="module" src="/tests/fixtures/controlledEntry.tsx"></script></body></html>',
          );
        });
      },
    },
  ],
  optimizeDeps: {
    noDiscovery: true,
    include: [
      'react',
      'react-dom',
      'react-dom/client',
      'react/jsx-runtime',
      'react/jsx-dev-runtime',
      'lucide-react',
      'big.js',
      '@tauri-apps/api/core',
    ],
  },
});
let browser;
try {
  await server.listen();
  const url = 'http://127.0.0.1:' + server.httpServer.address().port + '/controlled-test';
  browser = await chromium.launch({
    headless: true,
    args: ['--disable-gpu', '--renderer-process-limit=1'],
  });
  const page = await browser.newPage({
    viewport: { width: 1260, height: 835 },
    hasTouch: process.argv.includes('--signed'),
  });
  page.setDefaultTimeout(30000);
  page.setDefaultNavigationTimeout(120000);
  page.on('requestfailed', (request) =>
    console.error(
      'Browser request failed',
      request.failure()?.errorText,
      request.url().split('/').pop(),
    ),
  );
  page.on('pageerror', (error) => {
    failures.push(error);
    console.error(error.message);
  });
  page.on('console', (message) => {
    if (message.type() === 'error') console.error(message.text().slice(0, 360));
  });
  const signed = process.argv.includes('--signed')
    ? await (await import('./fixtures/controlledWorkflow.mjs')).serviceFixture()
    : null;
  await page.exposeFunction('fixtureRequest', (method, params) => {
    try {
      if (signed) return signed.invoke(method, params);
      assert.equal(method, 'service.http');
      const data = { contract: 'companion-v1', context, ...fixture(params) };
      return {
        status: 200,
        headers: { 'content-type': 'application/json' },
        bodyBase64: Buffer.from(JSON.stringify(data)).toString('base64'),
      };
    } catch (error) {
      failures.push(error);
      console.error(error);
      throw error;
    }
  });
  await page.addInitScript((access) => {
    window.fixtureAccess = access;
    window.__TAURI_INTERNALS__ = {
      invoke: (command, { method, params }) => {
        if (command !== 'sidecar_call') throw new Error('Unexpected command');
        return window.fixtureRequest(method, params);
      },
    };
    window.copies = [];
    window.print = () => {
      const sheet = document.querySelector('.cd-paper');
      window.copies.push(sheet.textContent);
      if (!access) return;
      const copy = sheet.cloneNode(true);
      const canvases = sheet.querySelectorAll('canvas');
      copy.querySelectorAll('canvas').forEach((node, index) => {
        const image = document.createElement('img');
        image.src = canvases[index].toDataURL('image/png');
        node.replaceWith(image);
      });
      window.printSheet = copy;
    };
  }, signed?.roles);
  const button = (name) => page.getByRole('button', { name, exact: true });
  const field = (name) => page.getByLabel(name, { exact: true });
  const fill = (name, value) => page.getByRole('textbox', { name, exact: true }).fill(value);
  const visible = (text) =>
    expect(page.getByText(text, { exact: true }).first()).toBeVisible({ timeout: 15000 });
  const snapshot = async (name) => {
    assert.ok(
      await page.evaluate(() =>
        [
          'body',
          '.cd-workspace',
          '.cd-detail',
          '.cd-browser',
          '.cd-list',
          '.cd-scroll',
          '.cd-dialog-content',
        ].every((selector) => {
          const root = document.querySelector(selector);
          return !root || root.scrollWidth <= root.clientWidth + 2;
        }),
      ),
      'Unexpected horizontal overflow in ' + name,
    );
    if (screenshots) await page.screenshot({ path: join(screenshots, name + '.png') });
  };
  async function approve() {
    await button('Review revision').click();
    await page.getByRole('checkbox', { name: /I have reviewed/ }).check();
    await button('Approve revision').click();
    await visible('Revision approved. New work can use this revision.');
  }
  async function design(code, title, forms) {
    await button(forms ? 'Design form' : 'New document').click();
    await fill(forms ? 'Form number *' : 'Document number *', code);
    await fill('Revision label *', 'A');
    await fill('Title *', title);
    await fill('Instructions', 'Check the left bracket before assembly.');
    const required = forms || !signed;
    const reason = required ? 'Reason for approval *' : 'Reason for approval (optional)';
    await expect(field(reason)).toHaveJSProperty('required', required);
    await fill(reason, 'Initial engineering review');
  }
  async function link(forms) {
    await button(forms ? 'Issue form' : 'Pin revision').click();
    await fill('Part number', 'BRACKET');
    await fill(forms ? 'Job *' : 'Job', 'WO-15');
    await fill(forms ? 'Serial *' : 'Serial', '23');
    await fill(forms ? 'Operation *' : 'Operation', '20 WELD');
    await fill('BOM revision', 'D');
    await fill('BOM occurrence', 'ROOT/010/020');
    await fill('Work instructions for this issue', 'Verify the left tab.');
    await button(forms ? 'Confirm issue' : 'Confirm pin').click();
    await visible(forms ? 'Form issued to this operation.' : 'Revision pinned to this work.');
    if (!signed) assert.equal(links[0].link.scope.operation, '20 WELD');
  }
  if (signed) {
    try {
      await signed.run({
        page,
        url,
        button,
        field,
        fill,
        visible,
        design,
        approve,
        link,
        snapshot,
      });
      assert.deepEqual(failures, []);
    } finally {
      signed.close();
    }
  } else await smoke();
  async function smoke() {
    await page.goto(url + '?forms');
    console.log('Opened the isolated form designer.');
    await design('FI-15', 'Bracket inspection', true);
    await fill('Field label *', 'Width');
    await page.getByRole('combobox', { name: 'Field type' }).selectOption('measurement');
    await fill('Unit *', 'mm');
    await fill('Minimum', '3');
    await button('Add field').click();
    const second = page.getByRole('group', { name: 'Field 2', exact: true });
    await second.getByLabel('Field label *').fill('Inspection complete');
    await second.getByRole('combobox', { name: 'Field type' }).selectOption('signoff');
    await snapshot('designer');
    await approve();
    await link(true);
    await fill('Width *', '3.250');
    await button('Save draft').click();
    await visible('Response saved. Version 1 is retained.');
    assert.equal(entries[0].entry.answers[0].value, '3.250');
    await page.reload();
    await expect(field('Width *')).toHaveValue('3.250', { timeout: 15000 });
    await snapshot('issued');
    await field('Inspection complete *').check();
    await page.getByRole('checkbox', { name: /I confirm/ }).check();
    await button('Complete and sign').click();
    await visible('Response saved. Version 2 is retained.');
    await button('Print blank').click();
    await expect.poll(() => page.evaluate(() => window.copies.length)).toBe(1);
    await button('Print filled form').click();
    await expect.poll(() => page.evaluate(() => window.copies.length)).toBe(2);
    const copies = await page.evaluate(() => window.copies);
    for (const copy of copies) {
      assert.match(copy, /ROOT\/010\/020/);
      assert.match(copy, /Verify the left tab\./);
    }
    assert.ok(
      !copies[0].includes('3.250') &&
        copies[1].includes('3.250') &&
        copies[1].includes('Test operator'),
    );
    await button('Correct evidence').click();
    await fill('Width *', '3.500');
    await fill('Reason for correction *', 'Caliper transcription');
    await field('Inspection complete *').check();
    await page.getByRole('checkbox', { name: /I confirm/ }).check();
    await button('Sign correction').click();
    await visible('Response saved. Version 3 is retained.');
    await button('Earlier response').click();
    await visible('3.250 mm');
    await expect(page.getByText(/Historical evidence. Latest response 3/)).toBeVisible();
    await button('Print filled form').click();
    await expect.poll(() => page.evaluate(() => window.copies.length)).toBe(3);
    const priorCopy = await page.evaluate(() => window.copies[2]);
    assert.match(priorCopy, /Historical evidence · Completed · Response 2 of 3/);
    assert.match(priorCopy, /Latest response 3 · Corrected/);
    assert.ok(priorCopy.includes('3.250') && !priorCopy.includes('Approved copy'));
    assert.equal(entries[1].entry.answers[0].value, '3.250');
    assert.equal(entries[2].entry.answers[0].value, '3.500');
    await button('Latest revision').click();
    await button('New revision').click();
    await fill('Revision label *', 'B');
    await fill('Reason for approval *', 'Updated dimensions');
    await fill('Instructions', 'Use updated gauge.');
    await approve();
    await button('Issued forms').click();
    await visible('3.500 mm');
    await visible('Check the left bracket before assembly.');
    await page.setViewportSize({ width: 700, height: 900 });
    await snapshot('history-narrow');
    await button('Revision history').click();
    await page.getByRole('button', { name: /FI-15 · Rev A/ }).click();
    await button('Withdraw').click();
    await expect(page.getByText(/Revision B stays unchanged/)).toBeVisible();
    await fill('Withdrawal reason *', 'Unsafe earlier instructions');
    await button('Confirm withdrawal').click();
    await visible('Retained for evidence only. Do not use for new work.');
    await expect(button('Withdraw')).toHaveCount(0);
    await button('Latest revision').click();
    await expect(button('Issue form')).toBeVisible();
    await visible('Use updated gauge.');
    await button('Issued forms').click();
    await visible('3.500 mm');
    await visible('Retained for evidence only. Do not use for new work.');
    await page.evaluate(() => window.show('member'));
    await visible('3.500 mm');
    await expect(button('Correct evidence')).toHaveCount(0);
    await expect(button('Design form')).toHaveCount(0);
    await page.evaluate(() => window.show('off'));
    await visible('This system is unavailable for the signed-in employee.');
    await expect(page.getByText('3.500 mm')).toHaveCount(0);
    await page.setViewportSize({ width: 1260, height: 835 });
    await page.goto(url + '?documents');
    await design('DW-15', 'Bracket orientation', false);
    await page.getByRole('combobox', { name: 'Source', exact: true }).selectOption('Vault');
    await expect(field('Source reference *')).toHaveJSProperty('required', true);
    await expect(field('Source version *')).toHaveJSProperty('required', true);
    await fill('Source reference *', 'Item 0147');
    await fill('Source version *', '   ');
    await page.locator('input[type=file]').setInputFiles({
      name: 'private-filename.png',
      mimeType: 'image/png',
      buffer: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        'base64',
      ),
    });
    await button('Review revision').click();
    await visible('Enter both the Vault source reference and source version.');
    assert.equal(original, undefined);
    await fill('Source version *', '004.20');
    await approve();
    await link(false);
    // A pinned drawing must never inherit a measurement from the previous form.
    await expect(page.getByText('3.500 mm', { exact: true })).toHaveCount(0);
    await button('Preview original').click();
    await expect(page.getByRole('img', { name: 'DW-15 · Rev A' })).toBeVisible();
    await button('Zoom image in').click();
    await visible('150%');
    await field('Image sheet').focus();
    await page.keyboard.press('0');
    await visible('100%');
    await snapshot('pinned');
    const downloadPromise = page.waitForEvent('download');
    await button('Download original').click();
    const download = await downloadPromise;
    assert.equal(download.suggestedFilename(), 'Companion_DW-15_Rev-A.png');
    await download.delete();
    await button('Print all pages').click();
    await expect.poll(() => page.evaluate(() => window.copies.length)).toBe(1);
    const drawingCopy = await page.evaluate(() => window.copies[0]);
    assert.ok(drawingCopy.includes('Vault · Reference Item 0147 · Source version 004.20'));
    assert.ok(
      drawingCopy.includes('BOM revision D') && drawingCopy.includes('BOM occurrence ROOT/010/020'),
    );
    assert.match(drawingCopy, /Pin instructions · Verify the left tab\./);
    await button('Latest revision').click();
    await button('Withdraw').click();
    await fill('Withdrawal reason *', 'New drawing needed');
    await button('Confirm withdrawal').click();
    await visible('Revision withdrawn. The original and its history are retained.');
    await expect(button('Pin revision')).toHaveCount(0);
    await button('Revision history').click();
    await visible('Retained for evidence only. Do not use for new work.');
    assert.deepEqual(failures, []);
    console.log(
      'Controlled UI passed for upload, preview, download, pin, withdrawal, designer, issue, draft, signing, correction, print, revision history, resizing and loss of access.',
    );
  }
} finally {
  await browser?.close();
  await server.close();
  if (dirname(await realpath(cacheDir)) === (await realpath(scratch)))
    await rm(cacheDir, { recursive: true, force: true });
}
