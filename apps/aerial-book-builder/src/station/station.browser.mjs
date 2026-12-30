// Run npm run build:training first. The private browser never resolves the synthetic origin.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { readFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';

const root = new URL('../../../../tmp/training-web/', import.meta.url);
const shots = new URL('../../../../tmp/training-qa/', import.meta.url);
const origin = 'https://training.example';
const path = origin + '/training/';
const host = 'D'.repeat(32),
  first = 'C'.repeat(32),
  second = 'A'.repeat(32);
const grid = [
  '1111111010001011001111111',
  '1000001000011110001000001',
  '1011101001111000101011101',
  '1011101011000011101011101',
  '1011101011111110101011101',
  '1000001011000100101000001',
  '1111111010101010101111111',
  '0000000010111011100000000',
  '1000101110010110111111001',
  '1001000101110010000100110',
  '1110101100010001110000011',
  '0010100111000100100011101',
  '0000111111001011001110001',
  '1101110010001110011111110',
  '0011001110010000100100101',
  '0010110110100011110101001',
  '1101111101011110111111000',
  '0000000011101101100010010',
  '1111111011100011101010110',
  '1000001001010000100010101',
  '1011101010000010111110001',
  '1011101001000110001110011',
  '1011101000110100111101010',
  '1000001001011101110001111',
  '1111111011101110100100101',
];
const context = {
  actor_sid: 'S-1-5-21-1-2-3-1001',
  instance_id: '84cefec0-7858-40d5-9e81-ca6a32fed599',
};
const envelope = { context, contract: 'companion-v1' };
const desk = { station: host, ticket: first };
const item = {
  skill_id: 'GAUGE',
  skill: 'Read the gauge',
  level: 2,
  check: 'quiz',
  material: 'Compare the measurement to the work order.',
  procedure_id: 'GAUGE-1',
  procedure_revision: '6',
  questions: [{ prompt: 'Where do you measure?', choices: ['Outside', 'Inside'] }],
};
const result = { skill_id: 'GAUGE', remaining: 2, state: 'open' };
const read = {
  skill_id: 'CARD',
  skill: 'Locate the job card',
  level: 1,
  material: 'Compare the job number and the card number.',
  check: 'self',
};
const base = {
  ...envelope,
  today: '2026-12-25',
  assignment: {
    station_pass: true,
    code: '1A2B3C4D5E6F',
    employee_id: 'E-20',
    employee: 'Sample Learner',
    course_id: 'BAY4',
    title: 'Measure spacing',
    revision: '1',
    version: '1',
    planned_on: null,
    due_on: '2026-12-31',
    total: 2,
    done: 0,
    waiting: 0,
    archived: false,
    cancelled: false,
  },
  course: {
    title: 'Measure spacing',
    description: 'Practice with a sample job at Bay 4.',
    course_id: 'BAY4',
    minutes: 12,
    require_signature: true,
    sections: [{ title: 'Practice', items: [item, read] }],
  },
  results: [result, { skill_id: 'CARD', remaining: 1, state: 'open' }],
  blocked: {},
};
const content = {
  ...envelope,
  full_images: true,
  link_change_warning: true,
  skill_id: 'GAUGE',
  content: {
    procedure_id: 'GAUGE-1',
    title: 'Inspect a bracket',
    language: 'en',
    steps: [
      {
        title: 'Check the clearance',
        instruction: 'Measure the inside faces.',
        photo: {
          mime: 'image/png',
          alt: 'Gauge faces',
          data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGNgYAAAAAMAASsJTYQAAAAASUVORK5CYII=',
        },
        expected: 'The number agrees with your job card.',
        warning: 'Stop if anything moves.',
      },
    ],
  },
};
const button = (page, name) => page.getByRole('button', { name, exact: true });
const retained = content.content.steps[0].photo.data;
const media = {
  mime: 'image/png',
  sha256: createHash('sha256').update(Buffer.from(retained, 'base64')).digest('hex'),
  size: Buffer.from(retained, 'base64').length,
  role: 'good',
  alt: 'Gauge example',
};
async function prepare(
  browser,
  { mobile = false, personal = false, translated = false, lastActivity = false } = {},
) {
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 820 },
    serviceWorkers: 'block',
  });
  const calls = [];
  const errors = [];
  const traffic = [];
  let version = lastActivity ? 2 : 1;
  let lost = false;
  let revoked = false;
  const csp = (await readFile(new URL('web.config', root), 'utf8')).match(
    /Content-Security-Policy" value="([^"]+)"/,
  )[1];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (record) => {
    if (record.type() === 'error' && /security policy|uncaught/i.test(record.text()))
      errors.push(record.text());
  });
  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = req.url();
    traffic.push(url);
    if (!url.startsWith(path)) {
      errors.push('Unexpected URL');
      return route.abort();
    }
    const file = url.slice(path.length);
    if (file === '' || /^assets\/[a-zA-Z0-9_.-]+\.(?:css|js)$/.test(file)) {
      return route.fulfill({
        path: fileURLToPath(new URL(file || 'index.html', root)),
        headers: { 'Content-Security-Policy': csp, 'Cache-Control': 'no-store' },
      });
    }
    if (!file.startsWith('api/')) {
      errors.push('Unexpected path');
      return route.abort();
    }
    const body = req.postDataJSON();
    const headers = await req.allHeaders();
    const key = headers['x-pcmrp-command-id'];
    calls.push({ url: file, body, key, headers, method: req.method() });
    if (file === 'api/session') return route.fulfill({ json: envelope });
    if (
      revoked ||
      body.station !== (personal ? 'PERSONAL' : host) ||
      ![first, second].includes(body.ticket)
    )
      return route.fulfill({ status: 409, json: { error: 'lean_missing' } });
    const guest = body.ticket === first;
    if (file === 'api/lesson') {
      const lesson = structuredClone(base);
      if (personal) {
        delete lesson.assignment.station_pass;
        lesson.course.require_photo = true;
        lesson.course.trainee_photo = true;
      }
      if (!guest) {
        lesson.assignment.employee = 'Another Person';
        lesson.assignment.employee_id = 'E-21';
        lesson.assignment.code = 'FFFFFFFFFFFF';
        lesson.course.sections[0].items = [read];
        lesson.results = [lesson.results[1]];
        lesson.assignment.total = 1;
      } else if (version === 2) {
        lesson.results[0] = { ...result, remaining: 1, state: 'done', score: 1 };
        lesson.assignment.done = 1;
        lesson.assignment.version = '2';
      }
      return route.fulfill({ json: lesson });
    }
    if (
      file === 'api/media' &&
      personal &&
      body.sha256 === media.sha256 &&
      body.skill_id === 'GAUGE'
    )
      return route.fulfill({
        json: { ...envelope, mime: media.mime, sha256: media.sha256, data: retained },
      });
    if (file === 'api/page') {
      const page = structuredClone(content);
      if (personal) page.content.steps[0].media = [media];
      if (translated)
        page.content.translations = [
          {
            language: 'es',
            title: 'Inspeccionar un soporte',
            steps: [
              {
                title: 'Verifique la holgura',
                instruction: 'Mida las caras interiores.',
                captions: ['Caras del calibrador'],
                expected: 'El valor coincide con la tarjeta de trabajo.',
                warning: 'Deténgase si algo se mueve.',
              },
            ],
          },
        ];
      return route.fulfill({ json: page });
    }
    if (file === 'api/answer') {
      const receipt = {
        ...envelope,
        reference: 'TR/' + body.code,
        outcome: 'assessed',
        revision: String(Number(body.expected_version) + 1),
      };
      if (guest && body.skill_id === 'GAUGE') {
        version = 2;
        if (!lost) {
          lost = true;
          return route.abort('failed');
        }
      }
      return route.fulfill({ json: receipt });
    }
    return route.abort();
  });
  await page.clock.install();
  if (personal) {
    await page.goto(path + '#personal=' + first);
    await expect(page.getByRole('heading', { name: 'Your course link' })).toBeVisible();
    assert.equal(page.url(), path);
  } else {
    await page.goto(path + '#desk=' + host);
    await expect(page.getByRole('heading', { name: 'Set up this device' })).toBeVisible();
    assert.equal(page.url(), path);
    await button(page, 'Use this station').click();
    await expect(page.getByLabel('Your training code')).toBeVisible();
  }
  async function check() {
    assert.deepEqual(errors, []);
    assert.ok(
      !traffic.some((url) => url.includes(host) || url.includes(first) || url.includes(second)),
    );
    assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
    for (const row of calls) {
      assert.equal(row.method, 'POST');
      assert.equal(row.headers.origin, origin);
      assert.equal(row.headers['x-pcmrp-contract'], 'companion-v1');
      if (row.url === 'api/session') assert.deepEqual(row.body, {});
      else {
        assert.deepEqual(row.body.expected_context, context);
        assert.equal(row.body.station, personal ? 'PERSONAL' : host);
      }
    }
  }
  return {
    page,
    calls,
    revoke: () => {
      revoked = true;
    },
    check,
  };
}

async function picture(page, name) {
  await mkdir(shots, { recursive: true });
  assert.ok(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    'The viewport must not scroll horizontally',
  );
  await page.screenshot({ path: fileURLToPath(new URL(name + '.png', shots)), fullPage: true });
}
async function scan(page) {
  const data = await page.evaluate((rows) => {
    const canvas = document.createElement('canvas');
    const size = 12;
    canvas.width = canvas.height = (rows.length + 8) * size;
    const c = canvas.getContext('2d');
    c.fillStyle = '#fff';
    c.fillRect(0, 0, canvas.width, canvas.height);
    c.fillStyle = '#000';
    for (const [y, row] of rows.entries())
      for (const [x, v] of Array.from(row).entries())
        if (v === '1') c.fillRect((x + 4) * size, (y + 4) * size, size, size);
    return canvas.toDataURL().split(',')[1];
  }, grid);
  await page.locator('input[type=file]').setInputFiles({
    name: 'lesson.png',
    mimeType: 'image/png',
    buffer: Buffer.from(data, 'base64'),
  });
}
async function typed(page, key) {
  await page.getByLabel('Your training code').fill(key);
  await button(page, 'Open my lesson').click();
}
async function sign(page, name) {
  await page.getByPlaceholder('Type your full name').fill(name);
  await page.getByLabel('I am ' + name + ' and I completed this activity.').check();
}

test('personal course · no station, private link erased, revoked access stops the lesson', async () => {
  const browser = await chromium.launch();
  try {
    const { page, check, calls, revoke } = await prepare(browser, { mobile: true, personal: true });
    assert.equal(calls.length, 0);
    await expect(page.getByLabel('Your training code')).toHaveCount(0);
    await button(page, 'Open my course').click();
    await expect(page.getByText('Inspect a bracket')).toBeVisible();
    await expect(page.getByText(/a linked instruction changed/i)).toBeVisible();
    const illustration = page.getByRole('img', { name: 'Gauge faces' });
    const attached = page.getByRole('img', { name: 'Gauge example' });
    await expect(attached).toHaveCSS('object-fit', 'contain');
    await expect
      .poll(() => attached.evaluate((node) => node.naturalWidth > 0 && node.clientWidth > 220))
      .toBe(true);
    assert(calls.some((row) => row.url === 'api/media' && row.body.sha256 === media.sha256));
    await expect(illustration).toHaveCSS('object-fit', 'contain');
    assert.ok(
      await illustration.evaluate((node) => node.naturalWidth > 0 && node.clientWidth > 220),
    );
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    const before = calls.length;
    for (const name of ['Gauge faces', 'Gauge example']) {
      await button(page, 'Enlarge ' + name).click();
      const dialog = page.getByRole('dialog', { name: 'Large photograph' });
      const large = dialog.getByRole('img', { name });
      await expect(large).toBeVisible();
      await expect(large).toHaveCSS('object-fit', 'contain');
      await expect
        .poll(() => large.evaluate((img) => img.clientWidth >= Math.max(320, img.naturalWidth)))
        .toBe(true);
      if (name === 'Gauge faces') await button(page, 'Close photograph').click();
      else await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(button(page, 'Enlarge ' + name)).toBeFocused();
    }
    assert.equal(calls.length, before);
    const opened = calls.find((r) => r.url === 'api/lesson');
    assert.equal(opened.body.station, 'PERSONAL');
    assert.equal(opened.body.ticket, first);
    const photo = page.locator('input[type=file][capture=user]');
    await expect(photo).toHaveCount(1);
    await expect(page.getByText(/ask your trainer for another option/i)).toBeVisible();
    await page.clock.fastForward(31_000);
    await expect.poll(() => calls.filter((r) => r.url === 'api/lesson').length).toBe(2);
    await expect(page.getByText('Inspect a bracket')).toBeVisible();
    assert.ok(!calls.some((r) => r.url === 'api/answer'));
    await picture(page, 'personal-course');
    await button(page, 'Finish and sign out').click();
    await expect(page.getByText(/original link/)).toBeVisible();
    assert.ok(!(await page.locator('body').textContent()).includes('Sample Learner'));
    revoke();
    await page.goto(path + '#personal=' + first);
    await button(page, 'Open my course').click();
    await expect(page.getByRole('alert')).toContainText('course link');
    assert.equal(page.url(), path);
    assert.ok(!(await page.locator('body').textContent()).includes('Sample Learner'));
    await check();
  } finally {
    await browser.close();
  }
});

test('handheld controls · a learner keeps the same QR, approved reading, signature and exact retry', async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { page, check, calls, revoke } = await prepare(browser, { mobile: true, translated: true });
  await page.getByLabel('Your training code').fill(first);
  await button(page, 'Español').click();
  await expect(page.getByLabel('Su código de capacitación')).toHaveValue(first);
  assert.equal(calls.length, 0);
  await button(page, 'Abrir mi lección').click();
  await expect(page.getByText('Measure the inside faces.')).toBeVisible();
  await expect(page.getByText('Where do you measure?', { exact: false })).toBeVisible();
  await page.getByLabel('Leer en').selectOption('es');
  await expect(page.getByText('Mida las caras interiores.')).toBeVisible();
  await expect(page.getByRole('img', { name: 'Caras del calibrador' })).toBeVisible();
  await button(page, 'Ampliar Caras del calibrador').click();
  await expect(
    page.getByRole('dialog').getByRole('img', { name: 'Caras del calibrador' }),
  ).toBeVisible();
  await page.getByRole('dialog').getByRole('button').click();
  await expect(page.getByText(/Cambió una instrucción vinculada/)).toBeVisible();
  await page.getByLabel('Leí las instrucciones y revisé los ejemplos.').check();
  await page.getByLabel('Inside', { exact: true }).check();
  await page.getByLabel('Nota para su instructor (opcional)').fill('Ready');
  await page.getByPlaceholder('Escriba su nombre completo').fill('Sample Learner');
  await page.getByLabel('Soy Sample Learner y completé esta actividad.').check();
  await picture(page, 'lesson-controls-es');
  const before = calls.length;
  await button(page, 'English').click();
  await expect(page.getByLabel('Read in')).toHaveValue('es');
  await expect(page.getByText('Mida las caras interiores.')).toBeVisible();
  await expect(page.getByLabel('I read the instructions and checked the examples.')).toBeChecked();
  await expect(page.getByLabel('Inside', { exact: true })).toBeChecked();
  await expect(page.getByPlaceholder('Type your full name')).toHaveValue('Sample Learner');
  await expect(page.getByLabel('Note for your trainer (optional)')).toHaveValue('Ready');
  assert.equal(calls.length, before);
  await button(page, 'Check answers').click();
  await expect(
    page.getByRole('alert').filter({ hasText: 'linked instruction changed' }),
  ).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: 'might already be saved' })).toBeVisible();
  await button(page, 'Español').click();
  await expect(
    page.getByRole('alert').filter({ hasText: 'Es posible que su respuesta ya se haya guardado.' }),
  ).toBeVisible();
  assert.equal(calls.filter((r) => r.key).length, 1);
  await button(page, 'Verificar mi respuesta').click();
  await expect(page.getByRole('heading', { name: 'Locate the job card' })).toBeVisible();
  await expect(page.getByText('Read the gauge · Completado.')).toBeVisible();
  const writes = calls.filter((r) => r.key);
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[0].body, writes[1].body);
  assert.equal(writes[0].key, writes[1].key);
  assert.equal(writes[0].body.note, 'Ready');
  assert.deepEqual(writes[0].body.answers, [1]);
  assert.equal(writes[0].body.signature.name, 'Sample Learner');
  revoke();
  await page.clock.fastForward(31_000);
  await expect(page.getByText(/Este pase no está disponible/)).toBeVisible();
  await expect(page.getByLabel('Su código de capacitación')).toHaveValue('');
  await expect(page.getByText('Sample Learner')).toHaveCount(0);
  await check();
});

test('signed training browser · QR, linked instruction, dropped reply, exact replay and next learner', async () => {
  const browser = await chromium.launch();
  try {
    const { page, check, calls } = await prepare(browser);
    await typed(page, 'TR/1A2B3C4D5E6F');
    await expect(page.getByRole('alert')).toContainText('private code');
    assert.equal(calls.length, 0);
    await scan(page);
    await expect(page.getByText('Inspect a bracket')).toBeVisible();
    await picture(page, 'lesson');
    await page.getByLabel('I read the instructions and checked the examples.').check();
    await page.getByLabel('Inside', { exact: true }).check();
    await sign(page, 'Sample Learner');
    await button(page, 'Check answers').click();
    await expect(
      page.getByRole('alert').filter({ hasText: 'linked instruction changed' }),
    ).toBeVisible();
    await expect(
      page.getByRole('alert').filter({ hasText: 'might already be saved' }),
    ).toBeVisible();
    assert.equal(calls.filter((r) => r.key).length, 1);
    await button(page, 'Check my answer').click();
    await expect(page.getByRole('heading', { name: 'Locate the job card' })).toBeVisible();
    const writes = calls.filter((r) => r.key);
    assert.equal(writes.length, 2);
    assert.deepEqual(writes[0].body, writes[1].body);
    assert.equal(writes[0].key, writes[1].key);
    assert.match(writes[0].key, /^[0-9a-f-]{36}$/);
    assert.equal(writes[0].body.ticket, desk.ticket);
    assert.deepEqual(writes[0].body.answers, [1]);
    await sign(page, 'Sample Learner');
    await button(page, 'Complete activity').click();
    await expect(page.getByText(/Course complete/)).toBeVisible();
    await typed(page, second);
    await expect(page.getByText('Another Person', { exact: true })).toBeVisible();
    await expect(page.getByPlaceholder('Type your full name')).toHaveValue('');
    assert.ok(!(await page.locator('body').textContent()).includes('Sample Learner'));
    await button(page, 'Finish and sign out').click();
    await expect(page.getByLabel('Your training code')).toHaveValue('');
    await check();
  } finally {
    await browser.close();
  }
});
test('signed training browser · a late completion cannot sign out or credit the next learner', async () => {
  const browser = await chromium.launch();
  try {
    await delayedStationCompletion(browser);
  } finally {
    await browser.close();
  }
});

test('signed training browser · mobile tab hiding isolates a late answer and respects pass revocation', async () => {
  const browser = await chromium.launch();
  try {
    await delayedStationCompletion(browser, { mobile: true });
    await delayedStationCompletion(browser, { mobile: true, revokeWhilePending: true });
  } finally {
    await browser.close();
  }
});

async function delayedStationCompletion(
  browser,
  { mobile = false, revokeWhilePending = false } = {},
) {
  const { page, calls, check, revoke } = await prepare(browser, { mobile, lastActivity: true });
  try {
    if (mobile) {
      assert.deepEqual(page.viewportSize(), { width: 390, height: 844 });
      await page.getByLabel('Sign out after').selectOption('60');
    }
    await typed(page, first);
    await expect(page.getByText('1 of 2 complete', { exact: true })).toBeVisible();
    await sign(page, 'Sample Learner');
    // Hold a parsed success. Aborting transport alone cannot discard it.
    await page.evaluate(() => {
      const parse = Response.prototype.json;
      Response.prototype.json = async function () {
        const receipt = await parse.call(this);
        if (this.url.endsWith('/api/answer')) {
          Response.prototype.json = parse;
          await new Promise((resume) => {
            window.deliverSavedActivity = resume;
          });
        }
        return receipt;
      };
    });
    await button(page, 'Complete activity').click();
    await page.waitForFunction(() => typeof window.deliverSavedActivity === 'function');
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
      delete document.hidden;
    });
    await expect(page.getByLabel('Your training code')).toHaveValue('');
    const lessonBody = page.locator('body');
    const signature = page.getByPlaceholder('Type your full name');
    const privateRows =
      /Sample Learner|Another Person|Locate the job card|1 of 2 complete|0 of 1 complete|Course complete/;
    await expect(lessonBody).not.toContainText(privateRows);
    await expect(signature).toHaveCount(0);

    await typed(page, second);
    await expect(page.getByText('Another Person', { exact: true })).toBeVisible();
    await expect(page.getByText('0 of 1 complete', { exact: true })).toBeVisible();
    await expect(lessonBody).not.toContainText(/Sample Learner|1 of 2 complete|Course complete/);
    await expect(signature).toHaveValue('');
    if (mobile) {
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    if (revokeWhilePending) {
      // Recheck the second pass before the chosen 60-second idle deadline.
      const start = calls.length;
      revoke();
      await page.clock.fastForward(31_000);
      await expect(page.getByText(/pass is unavailable/)).toBeVisible();
      assert.ok(calls.slice(start).some((r) => r.url === 'api/lesson' && r.body.ticket === second));
      await expect(lessonBody).not.toContainText(privateRows);
      await expect(signature).toHaveCount(0);
    }

    await page.evaluate(async () => {
      window.deliverSavedActivity();
      delete window.deliverSavedActivity;
      await new Promise((resume) => requestAnimationFrame(() => requestAnimationFrame(resume)));
    });
    const answersSoFar = calls.filter((c) => c.url === 'api/answer');
    assert.deepEqual(
      answersSoFar.map((c) => c.body.ticket),
      [first],
    );
    assert.match(answersSoFar[0].key, /^[0-9a-f-]{36}$/);
    assert.equal(page.url(), path);
    assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
    if (revokeWhilePending) {
      await expect(page.getByText(/pass is unavailable/)).toBeVisible();
      await expect(lessonBody).not.toContainText(privateRows);
      await expect(signature).toHaveCount(0);
      await expect(button(page, 'Complete activity')).toHaveCount(0);
      await check();
      return;
    }

    await expect(page.getByText('Another Person', { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Locate the job card' })).toBeVisible();
    await expect(page.getByText('0 of 1 complete', { exact: true })).toBeVisible();
    await expect(signature).toHaveValue('');
    await expect(
      page.getByLabel('I am Another Person and I completed this activity.'),
    ).not.toBeChecked();
    await expect(lessonBody).not.toContainText(/Sample Learner|1 of 2 complete|Course complete/);
    await sign(page, 'Another Person');
    await button(page, 'Complete activity').click();
    await expect(page.getByText(/Course complete/)).toBeVisible();
    const answers = calls.filter((c) => c.url === 'api/answer');
    assert.deepEqual(
      answers.map(({ body }) => [
        body.ticket,
        body.code,
        body.expected_version,
        body.skill_id,
        body.signature.name,
      ]),
      [
        [first, '1A2B3C4D5E6F', '2', 'CARD', 'Sample Learner'],
        [second, 'FFFFFFFFFFFF', '1', 'CARD', 'Another Person'],
      ],
    );
    assert.notEqual(answers[0].key, answers[1].key);
    for (const entry of answers) assert.match(entry.key, /^[0-9a-f-]{36}$/);
    await check();
  } finally {
    await page.close();
  }
}

test('signed training browser · mobile entry, idle timeout, revoked station and changing tabs', async () => {
  const browser = await chromium.launch();
  try {
    const { page, check, revoke } = await prepare(browser, { mobile: true });
    await picture(page, 'entry-mobile');
    await page.getByLabel('Sign out after').selectOption('60');
    await typed(page, first);
    await expect(page.getByText('Inspect a bracket')).toBeVisible();
    await picture(page, 'lesson-mobile');
    await button(page, 'Enlarge Gauge faces').click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.clock.fastForward(61_000);
    await expect(page.locator('dialog')).toHaveCount(0);
    await expect(page.getByLabel('Your training code')).toHaveValue('');
    await typed(page, second);
    await expect(page.getByText('Another Person', { exact: true })).toBeVisible();
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
      delete document.hidden;
    });
    await expect(page.getByLabel('Your training code')).toHaveValue('');
    await page.evaluate((key) => {
      location.hash = 'lesson=' + key;
    }, first);
    await expect(page.getByLabel('Your training code')).toHaveValue(first);
    await button(page, 'Open my lesson').click();
    await expect(page.getByText('Inspect a bracket')).toBeVisible();
    revoke();
    await page.clock.fastForward(31_000);
    await expect(page.getByText(/pass is unavailable/)).toBeVisible();
    assert.equal(page.url(), path);
    await check();
  } finally {
    await browser.close();
  }
});

test('trainer sign-off verifies the exact person, retains both names on a lost reply and clears on exit', async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { page } = await prepare(browser, { mobile: true });
  const calls = [];
  await page.route(path + 'api/*', async (route) => {
    const request = route.request(),
      url = request.url();
    const body = request.postDataJSON();
    const headers = await request.allHeaders();
    assert.equal(headers.origin, origin);
    if (url.endsWith('session')) return route.fulfill({ json: envelope });
    assert.deepEqual(body.expected_context, context);
    assert.equal(body.member, 2);
    assert.equal(body.subject, 0);
    assert.equal(body.token, host);
    if (url.endsWith('witness'))
      return route.fulfill({
        json: {
          ...envelope,
          name: 'Bay four',
          employee: 'Bea Clarke',
          trainer: 'River',
          skill: 'Check spacing',
          levels: ['Observe', 'With help', 'On my own', 'Train others'],
          target: 3,
          date: '2026-12-25',
          procedure_id: null,
          procedure_revision: null,
          visit: 'a'.repeat(64),
        },
      });
    assert.ok(url.endsWith('signoff'));
    assert.equal(body.trainer, 'River');
    assert.equal(body.operator, 'Bea Clarke');
    assert.equal(body.level, 3);
    assert.equal(body.visit, 'a'.repeat(64));
    assert.equal(body.evidence, 'Measured two gaps');
    assert.equal(body.confirmed, true);
    calls.push({ id: headers['x-pcmrp-command-id'], body });
    return calls.length === 1
      ? route.abort()
      : route.fulfill({
          json: { ...envelope, outcome: 'assessed', reference: 'E-20/GAUGE', revision: '2' },
        });
  });
  // A sign-off link opens a new document on the staff origin. Navigating from
  // the kiosk page by hash alone would only scroll the existing document.
  await page.goto('about:blank');
  await page.goto(path + '#witness=' + host + '.2.0');
  await expect(page.getByRole('heading', { name: 'Check spacing' })).toBeVisible();
  assert.equal(page.url(), path);
  const save = button(page, 'Record observation');
  await expect(save).toBeDisabled();
  await page.getByLabel('Level demonstrated').selectOption('3');
  await page.getByLabel('What did you observe?').fill('Measured two gaps');
  await page.getByLabel('Operator signature').fill('Bea Clarke');
  await page.getByLabel('Trainer signature').fill('River');
  await page.getByLabel('We both reviewed this observation.').check();
  await picture(page, 'trainer-phone');
  await save.click();
  await expect(button(page, 'Check saved result')).toBeVisible();
  await button(page, 'Español').click();
  await expect(page.getByLabel('Firma del operador')).toHaveValue('Bea Clarke');
  await expect(page.getByLabel('Firma del instructor')).toHaveValue('River');
  await expect(page.getByLabel('¿Qué observó?')).toHaveValue('Measured two gaps');
  assert.equal(calls.length, 1);
  await picture(page, 'trainer-controls-es');
  await button(page, 'Verificar resultado guardado').click();
  await expect(page.getByText('Observación registrada.')).toBeVisible();
  await button(page, 'English').click();
  await expect(page.getByText('Observation recorded.')).toBeVisible();
  assert.ok(calls[0].id);
  assert.deepEqual(calls[0], calls[1]);
  await expect(page.getByText(/Bea Clarke/)).toHaveCount(0);
  assert.equal(await page.evaluate(() => sessionStorage.length + localStorage.length), 0);
});
