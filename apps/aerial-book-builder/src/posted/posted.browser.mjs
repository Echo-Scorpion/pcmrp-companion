import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { chromium, expect } from '@playwright/test';

const base = new URL('../../../../tmp/posted-web/', import.meta.url);
const shots = new URL('../../../../tmp/posted-qa/', import.meta.url);
const site = 'https://manuals.example/posted/';
const token = 'A'.repeat(32),
  folder = 'F'.repeat(32),
  session = 'e'.repeat(43);
const pic =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGNgYAAAAAMAASsJTYQAAAAASUVORK5CYII=';
const digest = (b64) => createHash('sha256').update(Buffer.from(b64, 'base64')).digest('hex');
const shot = (page, name) =>
  page.screenshot({ path: fileURLToPath(new URL(name + '.png', shots)), fullPage: true });
const button = (page, name) => page.getByRole('button', { name, exact: true });

async function environment(t, { mobile = false, locked = false, revoked = false } = {}) {
  const browser = await chromium.launch();
  t.after(async () => browser.close());
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 830 },
    serviceWorkers: 'block',
  });
  const state = { locked, revoked, revision: '3', printable: true, calls: [], errors: [] };
  const config = await readFile(new URL('web.config', base), 'utf8');
  const csp = config.match(/Content-Security-Policy" value="([^"]+)"/)[1];
  await mkdir(shots, { recursive: true });
  const source = await browser.newPage();
  await source.setContent('<h1>INS-10</h1><p style="page-break-before:always">Next page</p>');
  const pdf = (await source.pdf({ format: 'Letter' })).toString('base64');
  await source.close();
  page.on('pageerror', (err) => state.errors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error' && /security policy|uncaught|refused/i.test(msg.text()))
      state.errors.push(msg.text());
  });
  await page.route('**/*', async (route) => {
    const req = route.request(),
      url = req.url();
    if (!url.startsWith(site)) {
      state.errors.push('Unexpected URL');
      return route.abort();
    }
    const part = url.slice(site.length).split('?')[0];
    if (!part || /^assets\/[a-zA-Z0-9_.-]+\.(?:css|js|mjs)$/.test(part))
      return route.fulfill({
        path: fileURLToPath(new URL(part || 'index.html', base)),
        ...(part.endsWith('.mjs') ? { contentType: 'text/javascript' } : {}),
        headers: { 'Content-Security-Policy': csp, 'Cache-Control': 'no-store' },
      });
    if (part !== 'api/view' || req.method() !== 'POST') {
      state.errors.push('Unexpected route');
      return route.abort();
    }
    const body = req.postDataJSON();
    const headers = req.headers();
    if (
      headers.authorization ||
      headers.cookie ||
      headers['x-companion-session'] ||
      headers['x-pcmrp-command-id'] ||
      headers.referer ||
      headers.origin !== 'https://manuals.example'
    )
      state.errors.push('Unexpected request details');
    state.calls.push(body.view);
    const ok = (json) =>
      route.fulfill({ status: 200, json, headers: { 'Cache-Control': 'no-store' } });
    if (body.view === 'folder' && body.token === folder)
      return ok({
        status: 'folder',
        title: 'Inspection',
        items: [
          { title: 'Gauge setup', token, revision: '3', printable: true, protected: state.locked },
        ],
      });
    if (
      state.revoked ||
      body.token !== token ||
      (body.revision && body.revision !== state.revision) ||
      (body.view === 'pdf' && !state.printable)
    )
      return route.fulfill({ status: 404, json: { error: 'not_found' } });
    if (state.locked && body.password !== 'practice only' && body.session !== session)
      return ok({ status: 'password' });
    const local = body.language === 'es';
    const data = {
      status: body.view,
      procedure_id: 'INS-10',
      title: local ? 'Verificar la pieza' : 'Gauge setup',
      revision: state.revision,
      language: local ? 'es' : 'en',
      languages: ['en', 'es'],
      printable: state.printable,
      ...(state.locked && body.password ? { session } : {}),
    };
    if (body.view === 'status') {
      // Keep the actual fetch pending after all the usual route and grant checks.
      if (state.holdNextStatus) {
        state.holdNextStatus = false;
        state.replyToStatus = () => ok(data);
        return;
      }
      return ok(data);
    }
    if (body.view === 'pdf')
      return ok({
        ...data,
        data: pdf,
        sha256: digest(pdf),
        name: 'INS-10-rev-3-en.pdf',
        mime: 'application/pdf',
      });
    if (body.view === 'media')
      return ok({ ...data, data: pic, sha256: digest(pic), mime: 'image/png' });
    const steps = [
      {
        title: local ? 'Ajuste' : 'Place the clip in the fixture',
        warning: local ? 'Deténgase si se mueve.' : 'Stop if the fixture moves.',
        instruction: local ? 'Alinee los bordes.' : 'Set the flat edge against the stop.',
        expected: local ? 'Alineada' : 'Both ends sit flat.',
        photo: {
          mime: 'image/png',
          data: state.photo ?? pic,
          alt: local ? 'Borde plano' : 'Flat edge',
        },
        fields: [{ label: 'Why', text: 'A tilted clip changes the reading.' }],
        ...state.firstStep?.[data.language],
      },
      {
        title: 'Measure between the inside faces',
        instruction: 'Read the gauge.',
        expected: '12 to 14 mm',
        critical: true,
        check: { kind: 'measure', unit: 'mm', minimum: '12', maximum: '14' },
        media: [
          {
            mime: 'image/png',
            alt: 'The two marks',
            size: Buffer.from(pic, 'base64').length,
            sha256: digest(pic),
            role: 'good',
          },
        ],
      },
    ];
    return ok({ ...data, steps, full_images: true });
  });
  return { page, state };
}
test('phone steps, exact language, checked illustrations and revision replacement', async (t) => {
  const { page, state } = await environment(t, { mobile: true });
  await page.goto(site + '#steps=' + token);
  await expect(page.getByText('Stop if the fixture moves.')).toBeVisible();
  const inline = page.getByRole('img', { name: 'Flat edge', exact: true });
  await expect(inline).toHaveCSS('object-fit', 'contain');
  assert.ok(await inline.evaluate((node) => node.naturalWidth > 0 && node.clientWidth >= 280));
  await inline.click();
  const enlarged = page.getByRole('dialog');
  await expect(enlarged.getByRole('img', { name: 'Flat edge' })).toBeVisible();
  await enlarged.getByRole('button').click();
  await expect(enlarged).toHaveCount(0);
  assert.equal(page.url(), site);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await shot(page, 'visitor-mobile');
  await button(page, 'Next step').click();
  await expect(page.getByRole('img', { name: 'The two marks' })).toBeVisible();
  const photo = page.locator('article[data-full-images="true"] .pg-photo img');
  await expect(photo).toHaveCSS('object-fit', 'contain');
  assert.ok(await photo.evaluate((node) => node.clientWidth >= 280 && node.naturalWidth > 0));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await page.setViewportSize({ width: 1200, height: 820 });
  assert.ok(
    await photo.evaluate((node) => node.clientWidth > node.closest('article').clientWidth * 0.8),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByText('12 to 14 mm', { exact: true }).first()).toBeVisible();
  await button(page, 'Previous step').click();
  await page.getByLabel('Guide language').selectOption('es');
  await expect(page.getByText('Deténgase si se mueve.')).toBeVisible();
  await expect(page.getByRole('img', { name: 'Borde plano' })).toBeVisible();
  state.revision = '4';
  await button(page, 'Refresh').click();
  await expect(page.getByText(/Revision 4/)).toBeVisible();
  assert.deepEqual(state.errors, []);
});

test('phone steps keep approved emphasis on the exact English and Spanish words', async (t) => {
  const { page, state } = await environment(t, { mobile: true });
  state.firstStep = {
    en: {
      instruction: '🔧 Set the clip.\nCheck the clip.',
      instruction_marks: [{ start: 26, text: 'clip', style: 'bold' }],
      expected: 'Both ends sit flat.',
      expected_marks: [{ start: 14, text: 'flat', style: 'italic' }],
      fields: [
        {
          label: 'Limit',
          text: 'Read <b>12 mm</b> only.',
          marks: [{ start: 5, text: '<b>12 mm</b>', style: 'both' }],
        },
      ],
    },
    es: {
      instruction: '🔧 Fije la pieza.\nRevise la pieza.',
      instruction_marks: [{ start: 27, text: 'pieza', style: 'italic' }],
      expected: 'Los dos extremos quedan planos.',
      expected_marks: [{ start: 24, text: 'planos', style: 'bold' }],
      fields: [
        {
          label: 'Límite',
          text: 'Solo 12 mm.',
          marks: [{ start: 5, text: '12 mm', style: 'both' }],
        },
        {
          label: 'Lectura',
          text: 'Revise el tope.',
          marks: [{ start: 10, text: 'borde', style: 'bold' }],
        },
      ],
    },
  };
  await page.goto(site + '#steps=' + token);
  const article = page.locator('main article');
  for (const language of ['en', 'es']) {
    const spanish = language === 'es';
    if (spanish) await page.getByLabel('Guide language').selectOption(language);
    await expect(article).toHaveAttribute('lang', language);
    const step = state.firstStep[language];
    const instruction = article.locator('.pg-do');
    await expect(instruction).toHaveJSProperty('textContent', step.instruction);
    const marked = instruction.locator(spanish ? 'em' : 'strong');
    await expect(marked).toHaveText(spanish ? 'pieza' : 'clip');
    // The second occurrence is marked, counting the emoji as one code point.
    assert.equal(await marked.evaluate((node) => node.nextSibling.textContent), '.');
    const result = article.locator('.pg-result p');
    await expect(result).toHaveText(step.expected);
    await expect(result.locator(spanish ? 'strong' : 'em')).toHaveText(spanish ? 'planos' : 'flat');
    const fields = article.locator('.pg-field p');
    await expect(fields).toHaveText(step.fields.map((field) => field.text));
    const both = fields.locator('strong > em');
    await expect(both).toHaveText(spanish ? '12 mm' : '<b>12 mm</b>');
    await expect(both).toHaveCSS('font-weight', '700');
    await expect(both).toHaveCSS('font-style', 'italic');
    const textColor = await fields.first().evaluate((p) => getComputedStyle(p).color);
    await expect(both).toHaveCSS('color', textColor);
    await expect(fields.locator('b')).toHaveCount(0);
    if (spanish) await expect(fields.last().locator('strong, em')).toHaveCount(0);
    await checkReaderWidth(page);
  }
  assert.deepEqual(state.errors, []);
});

test('phone clears a guide on a stalled status read and ignores the late reply', async (t) => {
  const { page, state } = await environment(t, { mobile: true });
  await page.clock.install({ time: new Date('2027-01-01T11:59:00Z') });
  await page.clock.pauseAt(new Date('2027-01-01T12:00:00Z'));
  await page.goto(site + '#steps=' + token);
  const warning = page.getByText('Stop if the fixture moves.');
  const photo = page.getByRole('img', { name: 'Flat edge', exact: true });
  await expect(warning).toBeVisible();
  await expect(photo).toBeVisible();
  await expect(button(page, 'Live PDF')).toBeVisible();

  // A browser can cancel the fetch at expiry before the delayed route replies.
  let settled = false;
  function finished(request) {
    if (request.url() === site + 'api/view' && request.postDataJSON()?.view === 'status')
      settled = true;
  }
  page.on('requestfailed', finished);
  page.on('requestfinished', finished);
  state.holdNextStatus = true;
  await page.clock.fastForward(29_999);
  assert.deepEqual(state.calls, ['steps']);
  await page.clock.fastForward(1);
  await expect.poll(() => typeof state.replyToStatus).toBe('function');
  assert.deepEqual(state.calls, ['steps', 'status']);
  await page.clock.fastForward(24_999);
  await expect(warning).toBeVisible();
  await expect(photo).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  assert.equal(settled, false);

  async function expectExpired() {
    await expect(page.getByRole('alert')).toHaveText('The connection timed out. Try again.');
    await expect(button(page, 'Try again')).toBeVisible();
    await expect(button(page, 'Refresh')).toHaveCount(0);
    await expect(button(page, 'Live PDF')).toHaveCount(0);
    await expect(page.locator('main article, main img, main dialog')).toHaveCount(0);
    await expect(page.locator('main')).not.toContainText(
      /INS-10|Gauge setup|Stop if the fixture moves/,
    );
    assert.deepEqual(state.calls, ['steps', 'status']);
    assert.deepEqual(state.errors, []);
  }
  await page.clock.fastForward(1);
  await expectExpired();
  // A valid but late response must not revive the steps or restart polling.
  await state.replyToStatus();
  await expect.poll(() => settled).toBe(true);
  await page.clock.fastForward(30_001);
  await expectExpired();
});

test('folder, protected child, incorrect password, PDF preview and revoked grant', async (t) => {
  const { page, state } = await environment(t, { locked: true });
  await page.goto(site + '#folder=' + folder);
  await page.getByRole('button', { name: /Gauge setup/ }).click();
  await page.getByLabel('Visitor password').fill('incorrect');
  await button(page, 'Open guide').click();
  await expect(page.getByRole('alert')).toContainText(/password/i);
  await page.getByLabel('Visitor password').fill('practice only');
  await button(page, 'Open guide').click();
  await expect(page.getByText('Stop if the fixture moves.')).toBeVisible();
  await shot(page, 'visitor-desktop');
  await button(page, 'Live PDF').click();
  await expect(page.getByText('Page 1 of 2')).toBeVisible();
  await button(page, 'Next page').click();
  await expect(page.getByText('Page 2 of 2')).toBeVisible();
  const files = [];
  page.on('download', (d) => files.push(d.suggestedFilename()));
  await Promise.all([
    page.waitForEvent('download', { timeout: 10000 }),
    button(page, 'Download PDF').click(),
  ]);
  assert.equal(state.calls.at(-1), 'status');
  assert.deepEqual(files, ['INS-10-rev-3-en.pdf']);
  state.revoked = true;
  await button(page, 'Download PDF').click();
  await expect(page.getByRole('alert')).toContainText(/unavailable/);
  await expect(page.locator('canvas')).toHaveCount(0);
  await button(page, 'Folder').click();
  await expect(page.getByRole('heading', { name: 'Inspection' })).toBeVisible();
  assert.deepEqual(files, ['INS-10-rev-3-en.pdf']);
  assert.deepEqual(await page.evaluate(() => [sessionStorage.length, localStorage.length]), [0, 0]);
  assert.deepEqual(state.errors, []);
});
test('a missing or altered fragment never contacts the read handler', async (t) => {
  const { page, state } = await environment(t);
  await page.goto(site + '?untrusted#pdf=' + token);
  await expect(page.locator('body')).toContainText('Scan the full visitor code');
  await button(page, 'Español').click();
  await expect(page.getByRole('alert')).toContainText('Escanee el código de visitante');
  assert.equal(page.url(), site);
  assert.deepEqual(state.calls, []);
  assert.deepEqual(state.errors, []);
});

test('handheld controls · visitor switches language without changing the password, approved guide or step', async (t) => {
  const { page, state } = await environment(t, { mobile: true, locked: true });
  await page.goto(site + '#steps=' + token);
  await page.getByLabel('Visitor password').fill('practice only');
  await button(page, 'Español').click();
  await expect(page.getByLabel('Contraseña de visitante')).toHaveValue('practice only');
  assert.deepEqual(state.calls, ['steps']);
  await button(page, 'Abrir guía').click();
  await expect(page.getByText('Stop if the fixture moves.')).toBeVisible();
  await expect(page.getByLabel('Idioma de la guía')).toHaveValue('en');
  await expect(page.getByText('Resultado esperado')).toBeVisible();
  await shot(page, 'visitor-controls-es');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await button(page, 'Paso siguiente').click();
  await expect(page.getByRole('img', { name: 'The two marks' })).toBeVisible();
  const calls = [...state.calls];
  await button(page, 'English').click();
  await expect(page.getByText('Step 2 of 2')).toBeVisible();
  await expect(page.getByText('Critical check')).toBeVisible();
  assert.deepEqual(state.calls, calls);
  await button(page, 'Previous step').click();
  await page.getByLabel('Guide language').selectOption('es');
  await expect(page.getByText('Deténgase si se mueve.')).toBeVisible();
  await button(page, 'Español').click();
  await expect(page.getByLabel('Idioma de la guía')).toHaveValue('es');
  await button(page, 'PDF vigente').click();
  await expect(page.getByText('Página 1 de 2')).toBeVisible();
  await button(page, 'Página siguiente').click();
  await expect(page.getByText('Página 2 de 2')).toBeVisible();
  await button(page, 'English').click();
  await expect(page.getByText('Page 2 of 2')).toBeVisible();
  await button(page, 'Español').click();
  state.revoked = true;
  await button(page, 'Descargar PDF').click();
  await expect(page.getByRole('alert')).toContainText('Esta guía no está disponible.');
  await expect(page.locator('canvas')).toHaveCount(0);
  assert.equal(page.url(), site);
  assert.equal(await page.evaluate(() => sessionStorage.length + localStorage.length), 0);
  assert.deepEqual(state.errors, []);
});

test('a posted skills board fits a phone, shows current levels, and keeps signoff on the staff site', async (t) => {
  const { page, state } = await environment(t, { mobile: true });
  let revoked = false,
    seen = 0;
  await page.route(site + 'api/matrix', async (route) => {
    const request = route.request();
    const headers = await request.allHeaders();
    assert.equal(request.method(), 'POST');
    assert.deepEqual(request.postDataJSON(), { token });
    assert.equal(headers.origin, new URL(site).origin);
    assert.equal(headers.authorization, undefined);
    assert.equal(headers['x-companion-session'], undefined);
    assert.equal(headers['x-pcmrp-command-id'], undefined);
    assert.equal(headers.cookie, undefined);
    assert.equal(headers.referer, undefined);
    if (revoked) return route.fulfill({ status: 404, json: { error: 'not_found' } });
    seen++;
    return route.fulfill({
      json: {
        name: 'Bay four · Fit & finish',
        checked_at: '2026-12-24T12:15:00-06:00',
        version: '3',
        levels: ['Observe', 'With help', 'On my own', 'Train others'],
        display: 'numbers',
        training_origin: 'https://training.example',
        subjects: [
          { name: 'Check spacing', level: 3, minimum: 2 },
          { name: 'Inspect a clip', level: 2, minimum: 1 },
        ],
        people: [
          {
            name: 'JV · 01',
            index: 0,
            cells: [
              { level: 3, state: 'current' },
              { level: 2, state: 'renew' },
            ],
          },
          {
            name: 'BC · 03',
            index: 2,
            cells: [
              seen === 1 ? { level: 1, state: 'below' } : { level: 3, state: 'current' },
              { level: null, state: 'unassigned' },
            ],
          },
        ],
      },
    });
  });
  await page.goto(site + '#matrix=' + token);
  await expect(page.getByRole('heading', { name: /Bay four/ })).toBeVisible();
  assert.equal(page.url(), site);
  await expect(page.getByText('1 of 2 ready')).toBeVisible();
  await shot(page, 'live-matrix');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await page.getByRole('button', { name: /BC · 03.*Check spacing/ }).click();
  const link = page.getByRole('link', { name: 'Trainer sign-off' });
  await expect(link).toHaveAttribute(
    'href',
    'https://training.example/training/#witness=' + token + '.2.0',
  );
  await expect(link).toHaveAttribute('rel', /noreferrer/);
  await button(page, 'Close details').click();
  await button(page, 'Refresh').click();
  await expect(page.getByText('2 of 2 ready')).toBeVisible();
  await page.getByRole('searchbox').fill('*JV* & *01*');
  await expect(page.getByText('BC · 03', { exact: true })).toHaveCount(0);
  await button(page, 'Español').click();
  await expect(page.getByRole('searchbox')).toHaveValue('*JV* & *01*');
  await expect(page.getByText('2 de 2 con el nivel requerido')).toBeVisible();
  await page.getByRole('button', { name: /JV · 01.*Check spacing.*Listo.*Nivel 3/ }).click();
  await expect(page.getByRole('link', { name: 'Firma del instructor' })).toHaveAttribute(
    'href',
    'https://training.example/training/#witness=' + token + '.0.0',
  );
  await expect(page.getByText(/On my own/)).toBeVisible();
  await button(page, 'Cerrar detalles').click();
  assert.equal(seen, 2);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  revoked = true;
  await button(page, 'Actualizar').click();
  await expect(page.getByRole('alert')).toContainText('Este tablero ya no está disponible.');
  await expect(page.locator('table')).toHaveCount(0);
  assert.equal(await page.evaluate(() => sessionStorage.length + localStorage.length), 0);
  assert.deepEqual(state.errors, []);
});

async function verifyPrintingRemoved(t, onDownload) {
  const { page, state } = await environment(t, { mobile: true });
  const files = [];
  page.on('download', (file) => files.push(file.suggestedFilename()));
  await page.clock.install();
  await page.goto(site + '#pdf=' + token);
  await expect(page.getByText('Page 1 of 2')).toBeVisible();
  await page.getByLabel('Guide language').selectOption('es');
  await expect(page.getByRole('heading', { name: 'Verificar la pieza' })).toBeVisible();
  await expect(button(page, 'Download PDF')).toBeEnabled();

  // The same approval is still readable. Only the paper option has changed.
  const initial = state.calls.length;
  state.printable = false;
  if (onDownload) await button(page, 'Download PDF').click();
  else await page.clock.fastForward(30_000);

  await expect(page.getByText('Deténgase si se mueve.')).toBeVisible();
  await expect(page.getByLabel('Guide language')).toHaveValue('es');
  await expect(page.locator('main canvas')).toHaveCount(0);
  await expect(button(page, 'Download PDF')).toHaveCount(0);
  await expect(button(page, 'Live PDF')).toHaveCount(0);
  assert.deepEqual(state.calls.slice(initial), ['status', 'steps']);
  assert.deepEqual(files, []);

  // A withdrawn guide is different. No reader or print action should survive.
  state.revoked = true;
  await page.clock.fastForward(30_000);
  await expect(page.getByRole('alert')).toContainText(/unavailable/);
  await expect(page.locator('main article, main canvas, main img')).toHaveCount(0);
  await expect(button(page, 'Live PDF')).toHaveCount(0);
  assert.deepEqual(state.calls.slice(initial), ['status', 'steps', 'status']);
  assert.deepEqual(files, []);
  assert.deepEqual(state.errors, []);
}

test('posted PDF · status update keeps steps when printing ends', async (t) => {
  await verifyPrintingRemoved(t, false);
});

test('posted PDF · download check keeps steps when printing ends', async (t) => {
  await verifyPrintingRemoved(t, true);
});

test('posted PDF · a late print check cannot replace a subsequent folder selection', async (t) => {
  const { page, state } = await environment(t);
  const files = [];
  page.on('download', (file) => files.push(file.suggestedFilename()));
  await page.clock.install();
  await page.goto(site + '#folder=' + folder);
  await page.getByRole('button', { name: /Gauge setup/ }).click();
  await button(page, 'Live PDF').click();
  await expect(button(page, 'Download PDF')).toBeEnabled();

  state.printable = false;
  state.holdNextStatus = true;
  await button(page, 'Download PDF').click();
  await expect.poll(() => typeof state.replyToStatus).toBe('function');
  await button(page, 'Folder').click();
  const heading = page.getByRole('heading', { name: 'Inspection' });
  await expect(heading).toBeVisible();
  const afterFolder = state.calls.length;
  await state.replyToStatus();
  await page.clock.fastForward(25_001);
  await expect(heading).toBeVisible();
  await expect(page.locator('main article, main canvas')).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
  assert.deepEqual(state.calls.slice(afterFolder), []);
  assert.deepEqual(files, []);
  assert.deepEqual(state.errors, []);
});

test('posted PDF · a newer approval between the print check and steps needs a fresh choice', async (t) => {
  const { page, state } = await environment(t);
  const files = [];
  const reads = [];
  page.on('download', (file) => files.push(file.suggestedFilename()));
  page.on('request', (request) => {
    if (request.url() !== site + 'api/view') return;
    const { view, language, revision } = request.postDataJSON();
    if (view === 'steps') reads.push({ language, revision });
  });
  await page.goto(site + '#pdf=' + token);
  await page.getByLabel('Guide language').selectOption('es');
  await expect(page.getByRole('heading', { name: 'Verificar la pieza' })).toBeVisible();
  await expect(button(page, 'Download PDF')).toBeEnabled();
  state.printable = false;
  state.holdNextStatus = true;
  await button(page, 'Download PDF').click();
  await expect.poll(() => typeof state.replyToStatus).toBe('function');

  // The captured status describes revision 3. Now only revision 4 exists.
  state.revision = '4';
  await state.replyToStatus();
  await expect(page.getByRole('alert')).toContainText(/unavailable/);
  await expect(page.locator('main canvas, main article')).toHaveCount(0);
  assert.deepEqual(reads, [{ language: 'es', revision: '3' }]);
  assert.deepEqual(files, []);

  await button(page, 'Try again').click();
  await expect(page.getByText(/Revision 4/)).toBeVisible();
  await expect(button(page, 'Live PDF')).toHaveCount(0);
  assert.deepEqual(state.errors, []);
});

test('posted PDF · a late download check cannot reopen the timed-out reader or save a file', async (t) => {
  const { page, state } = await environment(t);
  const files = [];
  page.on('download', (file) => files.push(file.suggestedFilename()));
  await page.clock.install();
  await page.goto(site + '#pdf=' + token);
  await expect(button(page, 'Download PDF')).toBeEnabled();

  // Start just after a successful scheduled read, independent of PDF rendering time.
  const firstCheck = page.waitForResponse(
    (response) =>
      response.url() === site + 'api/view' && response.request().postDataJSON().view === 'status',
  );
  await page.clock.fastForward(30_000);
  await (await firstCheck).finished();
  const baseline = state.calls.length;
  state.holdNextStatus = true;
  await button(page, 'Download PDF').click();
  await expect.poll(() => typeof state.replyToStatus).toBe('function');
  await page.clock.fastForward(25_001);
  const alert = page.getByRole('alert');
  await expect(alert).toHaveText('The connection timed out. Try again.');
  await expect(page.locator('main canvas')).toHaveCount(0);
  await state.replyToStatus();
  await page.clock.fastForward(30_001);
  await expect(alert).toHaveText('The connection timed out. Try again.');
  assert.deepEqual(state.calls.slice(baseline), ['status']);
  assert.deepEqual(files, []);
  assert.deepEqual(state.errors, []);
});

// Render before navigation so the reader receives only a normal in-memory PNG.
function gaugePhoto(page) {
  return page.evaluate(async () => {
    const drawing = `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540">
      <rect width="960" height="540" fill="#e5eef2"/>
      <g fill="none" stroke-width="16">
        <path stroke="#c54018" d="M24 84V24H84"/>
        <path stroke="#16488d" d="M876 24H936V84"/>
        <path stroke="#6c3e9f" d="M24 456V516H84"/>
        <path stroke="#006b64" d="M876 516H936V456"/>
      </g>
      <g stroke="#18364a" stroke-width="8" stroke-linejoin="round">
        <rect x="150" y="432" width="660" height="52" rx="12" fill="#627f93"/>
        <path d="M188 432V88Q188 62 214 62H536V120H251V432Z" fill="#9cb7c8"/>
        <rect x="463" y="217" width="42" height="105" fill="#91abbc"/>
        <path d="M484 320V364" stroke-width="16"/>
        <circle cx="484" cy="162" r="118" fill="#365b71"/>
        <circle cx="484" cy="162" r="101" fill="#fffdf5"/>
        <path d="M405 179A81 81 0 1 1 563 179" stroke="#00776f" stroke-width="13" fill="none"/>
        <path d="M395 162H415M421 99L435 113M484 74V94M547 99L533 113M573 162H553"/>
        <path d="M484 191V89" stroke="#c54018" stroke-width="11"/>
        <circle cx="484" cy="162" r="11" fill="#18364a"/>
        <path d="M321 432V347H364V432Z" fill="#557991"/>
        <path d="M364 432V365H647Q690 365 690 408V432Z" fill="#ffbb46"/>
        <path d="M805 396H723M755 369L723 396L755 423" stroke="#006b64" fill="none" stroke-width="13"/>
      </g>
    </svg>`;
    const image = new Image();
    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(drawing);
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    canvas.getContext('2d').drawImage(image, 0, 0);
    return canvas.toDataURL('image/png').split(',')[1];
  });
}

async function checkReaderWidth(page) {
  const issues = await page.evaluate(() => {
    const clipped = [];
    if (document.documentElement.scrollWidth > innerWidth) clipped.push('document');
    const elements = 'main :is(button, select, h1, h2, p, canvas, figcaption)';
    for (const node of document.querySelectorAll(elements)) {
      if (!node.getClientRects().length) continue;
      const { left, right, width, height } = node.getBoundingClientRect();
      const control = node.matches('button, select');
      if (
        left < -1 ||
        right > innerWidth + 1 ||
        (!node.matches('canvas') && node.scrollWidth > node.clientWidth + 1) ||
        (control && (width < 44 || height < 44))
      )
        clipped.push(node.ariaLabel || node.textContent || node.tagName);
    }
    return clipped;
  });
  assert.deepEqual(issues, []);
}

test('posted PDF · Enter returns to the same Spanish guide on phone and tablet', async (t) => {
  const { page, state } = await environment(t, { mobile: true });
  state.photo = await gaugePhoto(page);
  const capture = (name) =>
    page.screenshot({ path: fileURLToPath(new URL(name + '.png', shots)), fullPage: false });
  const language = page.getByLabel('Guide language');
  const canvas = page.locator('main canvas');
  const revision = page.getByText('INS-10 · Revision 3', { exact: true });
  const title = page.getByRole('heading', { name: 'Verificar la pieza', exact: true });
  await page.goto(site + '#pdf=' + token);
  await expect(page.getByText('Page 1 of 2')).toBeVisible();
  await language.selectOption('es');

  for (const [size, width, height] of [
    ['phone', 390, 844],
    ['tablet', 768, 1024],
  ]) {
    await page.setViewportSize({ width, height });
    if (size === 'tablet') await button(page, 'Live PDF').press('Enter');
    await expect(title).toBeVisible();
    await expect(revision).toBeVisible();
    await expect(language).toHaveValue('es');
    await expect(canvas).toBeVisible();
    await expect(page.getByText('Page 1 of 2', { exact: true })).toBeVisible();
    await expect(button(page, 'Download PDF')).toBeEnabled();
    await language.focus();
    await page.keyboard.press('Tab');
    const steps = button(page, 'Step by step');
    await expect(steps).toBeFocused();
    await expect(steps).toBeInViewport({ ratio: 1 });
    await expect(button(page, 'Download PDF')).toBeInViewport({ ratio: 1 });
    await checkReaderWidth(page);
    await capture('visitor-' + size + '-pdf');

    await page.keyboard.press('Enter');
    const heading = page.getByRole('heading', { name: 'Ajuste', exact: true });
    await expect(heading).toBeFocused();
    await expect(heading).toBeInViewport({ ratio: 1 });
    await expect(title).toBeVisible();
    await expect(revision).toBeVisible();
    await expect(language).toHaveValue('es');
    await expect(page.locator('main article')).toHaveAttribute('lang', 'es');
    await expect(page.getByText('Deténgase si se mueve.', { exact: true })).toBeVisible();
    await expect(page.getByText('Alinee los bordes.', { exact: true })).toBeVisible();
    await expect(canvas).toHaveCount(0);
    await expect(button(page, 'Download PDF')).toHaveCount(0);
    const photo = page.getByRole('img', { name: 'Borde plano', exact: true });
    await expect(photo).toHaveJSProperty('naturalWidth', 960);
    await expect(photo).toHaveJSProperty('naturalHeight', 540);
    await expect(photo).toHaveCSS('object-fit', 'contain');
    await checkReaderWidth(page);
    await capture('visitor-' + size + '-steps');

    await page.keyboard.press('Tab');
    const enlarge = button(page, 'Enlarge Borde plano');
    await expect(enlarge).toBeFocused();
    await enlarge.evaluate((node) => node.scrollIntoView({ block: 'center' }));
    await expect(enlarge).toBeInViewport({ ratio: 1 });
    // The four painted corners must all be clear of the sticky step controls.
    const visible = await photo.evaluate((image) => {
      const bounds = image.getBoundingClientRect();
      return (
        bounds.width >= innerWidth * 0.75 &&
        Math.abs(bounds.height - (bounds.width * image.naturalHeight) / image.naturalWidth) < 1 &&
        [24, 936].every((x) =>
          [24, 516].every(
            (y) =>
              document.elementFromPoint(
                bounds.left + (bounds.width * x) / image.naturalWidth,
                bounds.top + (bounds.height * y) / image.naturalHeight,
              ) === image,
          ),
        )
      );
    });
    assert.ok(visible, size + ' illustration is too small or a corner is covered');
    await capture('visitor-' + size + '-gauge');
    await page.keyboard.press('Tab');
    await expect(button(page, 'Next step')).toBeFocused();
    await expect(button(page, 'Next step')).toBeInViewport({ ratio: 1 });
  }
  assert.deepEqual(state.errors, []);
});
