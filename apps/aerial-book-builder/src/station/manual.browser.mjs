// npm run build:training, then node --test src/station/manual.browser.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { chromium, expect } from '@playwright/test';
import { drawing } from '../../tests/e2e/controlledDrawingFixture.ts';

const root = new URL('../../../../tmp/training-web/', import.meta.url);
const url = 'https://staff.example.invalid/training/';
const context = {
  actor_sid: 'S-1-5-21-1-2-3-1001',
  instance_id: '84cefec0-7858-40d5-9e81-ca6a32fed599',
};
const envelope = { context, contract: 'companion-v1' };
const code = 'INS-10';
const wordMime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

async function trial(kind, exercise) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 360, height: 780 },
      serviceWorkers: 'block',
    });
    const security = (await readFile(new URL('web.config', root), 'utf8')).match(
      /Content-Security-Policy" value="([^"]+)"/,
    )[1];
    // The service tests a real DOCX. The Word response fixture exercises verified byte identity and inert paragraphs here.
    const bytes = kind === 'pdf' ? drawing() : Buffer.from([80, 75, 3, 4, 1, 2, 3, 4]);
    const hash = createHash('sha256').update(bytes).digest('hex');
    const file = {
      media_type: kind === 'pdf' ? 'application/pdf' : wordMime,
      sha256: hash,
      byte_length: bytes.length,
    };
    const state = {
      calls: [],
      blocked: false,
      substitute: false,
      canExport: true,
      changed: false,
      revision: '2',
      reads: 0,
    };
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error' && /security policy|uncaught/i.test(m.text())) errors.push(m.text());
    });
    await page.route('**/*', async (route) => {
      const req = route.request();
      const path = req.url().startsWith(url) ? req.url().slice(url.length) : 'outside';
      if (!path || /^assets\/[a-zA-Z0-9_.-]+\.(?:css|js|mjs)$/.test(path)) {
        return route.fulfill({
          path: fileURLToPath(new URL(path || 'index.html', root)),
          ...(path.endsWith('.mjs') ? { contentType: 'text/javascript' } : {}),
          headers: { 'Content-Security-Policy': security, 'Cache-Control': 'no-store' },
        });
      }
      if (
        !['api/session', 'api/manual'].includes(path) ||
        req.method() !== 'POST' ||
        req.headers()['x-pcmrp-command-id']
      ) {
        errors.push('Unexpected request: ' + path);
        return route.abort();
      }
      if (path === 'api/session') return route.fulfill({ json: envelope });
      const body = req.postDataJSON();
      state.calls.push(body);
      if (state.blocked) return route.fulfill({ status: 403, json: { error: 'denied' } });
      const meta = {
        ...envelope,
        procedure_id: code,
        title: 'Adjust the tracer',
        station: 'Bay 7',
        code: 'DOC-004',
        revision: state.revision,
        document_revision: state.documentRevision ?? '5',
        file,
        can_export: state.canExport,
      };
      if (body.expected_revision) {
        state.reads++;
        const snapshot = {
          ...meta,
          data_base64: (state.substitute ? Buffer.alloc(bytes.length) : bytes).toString('base64'),
          paragraphs:
            kind === 'pdf'
              ? null
              : ['Check the first piece', '<button>Not a real control</button>'],
        };
        if (state.changed) state.revision = '3';
        if (state.nextDocumentRevision) state.documentRevision = state.nextDocumentRevision;
        return route.fulfill({ json: snapshot });
      }
      return route.fulfill({ json: meta });
    });
    await exercise(page, state, hash);
    assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
const scan = (page) => page.goto(url + '#manual=' + code);
const button = (page, name) => page.getByRole('button', { name, exact: true });

test(
  'Staff manual · read both approved PDF pages, zoom, lose permission before download',
  { timeout: 90000 },
  () =>
    trial('pdf', async (page, state, hash) => {
      await scan(page);
      await expect(page.getByRole('status')).toHaveText('Page 1 of 2', { timeout: 20000 });
      assert.equal(page.url(), url);
      const meta = { procedure_id: code, expected_context: context };
      assert.deepEqual(state.calls.slice(0, 3), [
        meta,
        { ...meta, expected_revision: '2', expected_sha256: hash },
        meta,
      ]);
      const ink = () => page.locator('canvas').evaluate((el) => el.toDataURL());
      const first = await ink();
      await button(page, 'Next page').click();
      await expect(page.getByRole('status')).toHaveText('Page 2 of 2');
      assert.notEqual(await ink(), first);
      await button(page, 'Enlarge page').click();
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
      );
      let count = 0;
      page.on('download', () => count++);
      state.blocked = true;
      await button(page, 'Download approved original').click();
      await expect(page.getByRole('alert')).toContainText('unavailable');
      await expect(page.locator('canvas')).toHaveCount(0);
      assert.equal(count, 0);
      state.blocked = false;
      state.canExport = false;
      await button(page, 'Check access again').click();
      await expect(page.getByRole('status')).toHaveText('Page 1 of 2');
      await expect(button(page, 'Download approved original')).toHaveCount(0);
      await button(page, 'Close').click();
      await expect(page.getByText('Adjust the tracer')).toHaveCount(0);
    }),
);

test(
  'Staff manual · a new approval before display, a bad hash and a hidden tab remove all content',
  { timeout: 90000 },
  () =>
    trial('docx', async (page, state) => {
      state.changed = true;
      await scan(page);
      await expect(page.getByRole('alert')).toContainText('unavailable');
      await expect(page.getByText('Check the first piece')).toHaveCount(0);
      state.changed = false;
      state.substitute = true;
      await button(page, 'Check access again').click();
      await expect(page.getByRole('alert')).toContainText('unavailable');
      assert.equal(state.reads, 2);
      state.substitute = false;
      await button(page, 'Check access again').click();
      await expect(page.getByText('Check the first piece')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Not a real control' })).toHaveCount(0);
      await button(page, 'Español').click();
      await expect(page.getByText('Check the first piece')).toBeVisible();
      await expect(page.getByText('Manual para el personal')).toBeVisible();
      await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
      await expect(page.getByRole('alert')).toContainText('Manual oculto');
      await expect(page.getByText('Check the first piece')).toHaveCount(0);
    }),
);

const approvedPdf = async (page) => {
  await scan(page);
  await expect(page.getByRole('status')).toHaveText('Page 1 of 2', { timeout: 20000 });
};
const manualHeader = { procedure_id: code, expected_context: context };
const noManualCopy = async (page) => {
  await expect(page.getByText('Adjust the tracer')).toHaveCount(0);
  await expect(page.locator('canvas')).toHaveCount(0);
  await expect(button(page, 'Download approved original')).toHaveCount(0);
};

test(
  'Staff manual · download the exact approved PDF under its document revision',
  { timeout: 90000 },
  () =>
    trial('pdf', async (page, state) => {
      await approvedPdf(page);
      await button(page, 'Next page').click();
      await expect(page.getByRole('status')).toHaveText('Page 2 of 2');
      const before = state.calls.length;
      const [download] = await Promise.all([
        page.waitForEvent('download', { timeout: 10000 }),
        button(page, 'Download approved original').click(),
      ]);
      assert.equal(download.suggestedFilename(), 'Manual-DOC-004-r5.pdf');
      assert.equal(await download.failure(), null);
      assert.deepEqual(await readFile(await download.path()), drawing());
      assert.deepEqual(state.calls.slice(before), [manualHeader]);
      assert.equal(state.reads, 1);
      await expect(button(page, 'Download approved original')).toBeEnabled();
      await expect(page.getByRole('status')).toHaveText('Page 2 of 2');
    }),
);

test(
  'Staff manual · idle permission loss clears the open PDF at the next check',
  { timeout: 90000 },
  () =>
    trial('pdf', async (page, state) => {
      await page.clock.install();
      await approvedPdf(page);
      const before = state.calls.length;
      state.blocked = true;
      await page.clock.fastForward(30001);
      await expect(page.getByRole('alert')).toContainText('unavailable');
      await noManualCopy(page);
      assert.deepEqual(state.calls.slice(before), [manualHeader]);
      assert.equal(state.reads, 1);
      state.blocked = false;
      state.canExport = false;
      await button(page, 'Check access again').click();
      await expect(page.getByRole('status')).toHaveText('Page 1 of 2', { timeout: 20000 });
      await expect(button(page, 'Download approved original')).toHaveCount(0);
      assert.equal(state.reads, 2);
    }),
);

test('Staff manual · Close discards a late successful export check', { timeout: 90000 }, () =>
  trial('pdf', async (page, state) => {
    await approvedPdf(page);
    const before = state.calls.length;
    const downloads = [];
    page.on('download', (download) => downloads.push(download.suggestedFilename()));
    // Hold one parsed reply. Aborting fetch alone cannot suppress this completed response.
    const gate = await page.evaluateHandle(() => {
      const original = Response.prototype.json;
      const { promise, resolve } = Promise.withResolvers();
      const hold = { received: false, release: resolve };
      Response.prototype.json = async function () {
        const value = await original.call(this);
        if (this.url === new URL('api/manual', location.href).href && this.ok) {
          Response.prototype.json = original;
          hold.received = true;
          await promise;
        }
        return value;
      };
      return hold;
    });
    try {
      await button(page, 'Download approved original').click();
      await expect.poll(() => gate.evaluate((hold) => hold.received)).toBe(true);
      await expect(button(page, 'Checking access…')).toBeDisabled();
      await expect(button(page, 'Refresh')).toBeDisabled();
      await button(page, 'Close').click();
      await expect(page.getByRole('status')).toContainText('Manual closed');
    } finally {
      await gate.evaluate((hold) => hold.release());
      await gate.dispose();
    }
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    await expect(page.getByRole('status')).toContainText('Manual closed');
    await expect(page.getByRole('alert')).toHaveCount(0);
    await noManualCopy(page);
    assert.deepEqual(state.calls.slice(before), [manualHeader]);
    assert.deepEqual(downloads, []);
  }),
);

test(
  'Staff manual · a document revision change during the PDF read requires fresh approval',
  { timeout: 90000 },
  () =>
    trial('pdf', async (page, state, hash) => {
      // Same procedure revision, title, file bytes and SHA. Only the document revision moves.
      state.nextDocumentRevision = '6';
      await scan(page);
      await expect(page.getByRole('alert')).toContainText('unavailable');
      await noManualCopy(page);
      assert.deepEqual(state.calls, [
        manualHeader,
        { ...manualHeader, expected_revision: '2', expected_sha256: hash },
        manualHeader,
      ]);
      await button(page, 'Check access again').click();
      await expect(page.getByRole('status')).toHaveText('Page 1 of 2', { timeout: 20000 });
      await expect(page.getByText('Approved document · DOC-004 · Revision 6')).toBeVisible();
      assert.equal(state.revision, '2');
      assert.equal(state.reads, 2);
    }),
);
