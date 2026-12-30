// Optional staff page acceptance. The synthetic host is intercepted before DNS. No physical devices.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { chromium, expect } from '@playwright/test';

const root = new URL('../../../../tmp/capture-web/', import.meta.url);
const origin = 'https://capture.example';
const base = origin + '/capture/';
const token = 'F'.repeat(32);
const context = {
  actor_sid: 'S-1-5-21-1-2-3-1001',
  instance_id: 'c9438fcb-c513-49a4-ac11-241de7269ebb',
};
const envelope = { contract: 'companion-v1', context };
const button = (page, name) => page.getByRole('button', { name, exact: true });
async function prepare(browser, options = {}) {
  const page = await browser.newPage({
    viewport: { width: 375, height: 780 },
    hasTouch: true,
    isMobile: true,
    locale: 'en-US',
    serviceWorkers: 'block',
  });
  const state = { calls: [], errors: [], paths: [], blocked: false, sent: false, lost: false };
  const csp = (await readFile(new URL('web.config', root), 'utf8')).match(
    /Content-Security-Policy" value="([^"]+)"/,
  )[1];
  page.on('pageerror', (error) => state.errors.push(error.message));
  page.on('console', (item) => {
    if (item.type() === 'error' && /security policy|uncaught/i.test(item.text()))
      state.errors.push(item.text());
  });
  await page.addInitScript(
    ({ deny }) => {
      window.tracks = [];
      window.constraints = [];
      window.speech = [];
      // No real audio output. Keep a trace of the optional pre-record cues.
      window.cues = [];
      window.recordings = 0;
      const start = MediaRecorder.prototype.start;
      MediaRecorder.prototype.start = function (...args) {
        window.recordings++;
        return start.apply(this, args);
      };
      window.AudioContext = class {
        state = 'running';
        currentTime = 0;
        constructor() {
          window.cues.push('open');
        }
        createOscillator() {
          return {
            frequency: {},
            connect() {},
            start() {
              window.cues.push('tick');
            },
            stop() {},
          };
        }
        createGain() {
          return { gain: { setValueAtTime() {}, linearRampToValueAtTime() {} }, connect() {} };
        }
        async close() {
          window.cues.push('close');
        }
      };
      window.mockHidden = false;
      Object.defineProperty(document, 'hidden', { get: () => window.mockHidden });
      Object.defineProperty(navigator, 'mediaDevices', {
        value: {
          async getUserMedia(constraints) {
            window.constraints.push(constraints);
            if (deny || constraints.audio !== false || !constraints.video)
              throw Error('blocked test request');
            const canvas = document.createElement('canvas');
            canvas.width = 320;
            canvas.height = 180;
            const ctx = canvas.getContext('2d');
            const stream = canvas.captureStream(20);
            const [track] = stream.getVideoTracks();
            window.tracks.push(track);
            let frame = 0;
            function paint() {
              if (track.readyState !== 'live') return;
              ctx.fillStyle = '#fff';
              ctx.fillRect(0, 0, 320, 180);
              ctx.fillStyle = '#206760';
              ctx.fillRect(frame++ % 260, 30, 60, 120);
              requestAnimationFrame(paint);
            }
            paint();
            return stream;
          },
        },
      });
      window.SpeechRecognition = class {
        processLocally = false;
        static async available(options) {
          window.speech.push(options);
          return options.processLocally && !deny ? 'available' : 'unavailable';
        }
        start() {
          if (!this.processLocally) throw Error('external recognition blocked');
          window.speech.push('start');
          this.onstart();
        }
        stop() {
          this.onresult({
            results: [{ isFinal: true, 0: { transcript: 'Align the blue edge.' } }],
          });
          this.onend();
        }
        abort() {
          window.speech.push('aborted');
        }
      };
    },
    { deny: !!options.deny },
  );
  await page.route('**/*', async (route) => {
    const request = route.request();
    state.paths.push(request.url());
    if (!request.url().startsWith(base)) {
      state.errors.push('unexpected URL');
      return route.abort();
    }
    const path = request.url().slice(base.length);
    if (!path || /^assets\/[a-zA-Z0-9_.-]+\.(css|js)$/.test(path))
      return route.fulfill({
        path: fileURLToPath(new URL(path || 'index.html', root)),
        headers: {
          'content-security-policy': csp,
          'cache-control': 'no-store',
          'referrer-policy': 'same-origin',
        },
      });
    if (!['api/session', 'api/check', 'api/send'].includes(path)) {
      state.errors.push(path);
      return route.abort();
    }
    const body = request.postDataJSON();
    const headers = await request.allHeaders();
    const id = headers['x-pcmrp-command-id'];
    state.calls.push({ path, body, id, headers, method: request.method() });
    if (path === 'api/session') return route.fulfill({ json: envelope });
    if (state.blocked || body.ticket !== token)
      return route.fulfill({ status: 409, json: { error: 'sop_pair' } });
    if (path === 'api/check')
      return route.fulfill({
        json: {
          ...envelope,
          code: 'BEAC',
          state: state.sent ? 'ready' : state.lost ? 'sending' : 'waiting',
          expires_at: '2026-12-25T14:59:00Z',
          remaining_seconds: options.seconds ?? 850,
          language: 'en',
          step: options.append ? null : 2,
          spaces: options.append ? 4 : 6,
          max_bytes: 24 * 1024 * 1024,
          word_space: options.append ? 1200 : 810,
        },
      });
    if (options.interrupt && !state.lost) {
      state.lost = true;
      return route.abort();
    }
    if (body.rows) state.sent = true;
    return route.fulfill({
      json: {
        ...envelope,
        outcome: 'saved',
        reference: body.transfer_id,
        revision: String(body.sequence),
      },
    });
  });
  await page.goto(base + '#pair=' + (options.bad ? 'x' : token));
  await expect(page).toHaveURL(base);
  return { page, state };
}
async function check(page, state) {
  assert.deepEqual(state.errors, []);
  assert(
    state.paths.every((url) => url.startsWith(base) && !url.includes(token) && !/[?#]/.test(url)),
  );
  for (const { path, body, id, headers, method } of state.calls) {
    assert.equal(method, 'POST');
    assert.equal(headers.origin, origin);
    assert.equal(headers.referer, base);
    assert.equal(headers['x-pcmrp-contract'], 'companion-v1');
    assert.equal(headers['content-type'], 'application/json');
    if (path === 'api/send') assert.match(id, /^[a-f0-9-]{36}$/);
    else assert.equal(id, undefined);
    if (path === 'api/session') assert.deepEqual(body, {});
    else {
      assert.equal(body.ticket, token);
      assert.deepEqual(body.expected_context, context);
    }
  }
  assert.deepEqual(
    await page.evaluate(() => [localStorage.length, sessionStorage.length, history.state]),
    [0, 0, null],
  );
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await page.close();
}
async function visibility(page, hidden) {
  await page.evaluate((value) => {
    window.mockHidden = value;
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
}
async function mixedGallery(browser, files) {
  // Reuse only the synthetic canvas output produced in this run. Load it through
  // the real multiple-file control on a separate page with no camera permission.
  const { page, state } = await prepare(browser, { deny: true });
  const input = page.locator('input[type=file]');
  await expect(input).toHaveAttribute('multiple', '');
  await input.setInputFiles([
    files[0],
    { name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('not an image') },
  ]);
  await expect(page.getByRole('alert')).toContainText('file type');
  await expect(page.locator('figure')).toHaveCount(0);
  await input.setInputFiles(files);
  await expect(page.locator('figure')).toHaveCount(2);
  await expect(page.getByLabel('Caption 1')).toHaveValue('');
  await expect(page.getByLabel('Caption 2')).toHaveValue('');
  await page.getByLabel('Caption 1').fill('Look at the guide');
  await page.getByLabel('Caption 2').fill('Slide along the rail');
  await button(page.locator('figure').nth(1), 'Earlier').click();
  await expect(page.getByLabel('Caption 1')).toHaveValue('Slide along the rail');
  await expect(page.locator('figure').first().locator('video')).toBeVisible();
  await button(page, 'Review transfer').click();
  await expect(page.locator('figure')).toHaveCount(2);
  await button(page, 'Edit').click();
  await button(page.locator('figure').first(), 'Remove').click();
  await expect(page.locator('figure video')).toHaveCount(0);
  await expect(page.getByLabel('Caption 1')).toHaveValue('Look at the guide');
  await button(page, 'Clear this phone').click();
  await button(page, 'Keep editing').click();
  await expect(page.locator('figure')).toHaveCount(1);
  await button(page, 'Clear this phone').click();
  await button(page, 'Clear this phone').click();
  await expect(page.getByText(/This page is clear/)).toBeVisible();
  await expect(page.locator('figure')).toHaveCount(0);
  assert(!state.calls.some((call) => call.path === 'api/send'));
  assert(!JSON.stringify(state.calls).includes('PRIVATE-FIXTURE'));
  assert.deepEqual(await page.evaluate(() => window.constraints), []);
  await check(page, state);
}
test('Staff phone · keyboard countdown, optional cues and cancellation before and after recording', async () => {
  const browser = await chromium.launch();
  try {
    const { page, state } = await prepare(browser);
    const cues = button(page, 'Countdown beeps');
    const record = button(page, 'Record video');
    await expect(cues).toHaveAttribute('aria-pressed', 'false');
    await cues.press('Space');
    await expect(cues).toHaveAttribute('aria-pressed', 'true');
    await record.press('Enter');
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('status')).toContainText('Recording starts in');
    await expect(dialog.getByLabel('Camera preview')).toBeVisible();
    assert.equal(await page.evaluate(() => window.recordings), 0);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    assert(
      await page.evaluate(
        () => window.tracks[0].readyState === 'ended' && window.cues.at(-1) === 'close',
      ),
    );
    await page.evaluate(() => {
      window.cues = [];
    });
    await record.press('Enter');
    const stop = button(page, 'Stop recording');
    await expect(stop).toBeFocused({ timeout: 10000 });
    assert.equal(await page.evaluate(() => window.recordings), 1);
    assert.deepEqual(await page.evaluate(() => window.cues), [
      'open',
      'tick',
      'tick',
      'tick',
      'close',
    ]);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('figure video')).toHaveCount(0);
    assert(
      await page.evaluate(
        () =>
          window.tracks.every((track) => track.readyState === 'ended') &&
          window.constraints.every((option) => option.audio === false),
      ),
    );
    assert(!state.calls.some((call) => call.path === 'api/send'));
    await check(page, state);
  } finally {
    await browser.close();
  }
});

test('Staff phone · synthetic camera, local dictation, inline replay and a lost response', async () => {
  const browser = await chromium.launch();
  try {
    const { page, state } = await prepare(browser, { interrupt: true });
    await expect(page.getByText('Step 2', { exact: true })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Instruction', exact: true })).toHaveAttribute(
      'maxlength',
      '810',
    );
    assert.deepEqual(await page.evaluate(() => window.constraints), []);
    await button(page, 'Dictate').click();
    await button(page, 'Finish dictation').click();
    await expect(page.getByRole('textbox', { name: 'Instruction', exact: true })).toHaveValue(
      'Align the blue edge.',
    );
    const speech = await page.evaluate(() => window.speech);
    assert.equal(speech[0].processLocally, true);
    assert.equal(speech[1], 'start');
    await button(page, 'Take photo').click();
    await button(page, 'Capture photo').click();
    await page.getByLabel('Caption 1').fill('Gauge at blue edge');
    await page.getByLabel('Show as').selectOption('good');
    await button(page, 'Record video').click();
    await expect(button(page, 'Stop recording')).toBeVisible({ timeout: 10000 });
    assert.deepEqual(await page.evaluate(() => window.cues), []);
    // The live preview begins before the encoder. Wait for an actual recorded second.
    await expect(page.getByRole('dialog').getByRole('status')).toContainText(
      /Recording · [1-9]\d* \/ 59 s/,
    );
    await button(page, 'Stop recording').click();
    await page.getByLabel('Caption 2').fill('Turn to the stop');
    const video = page.locator('figure video');
    await video.evaluate((element) => element.play());
    await page.waitForFunction(() => document.querySelector('figure video')?.currentTime > 0.1);
    assert(
      await video.evaluate(
        (element) => element.playsInline && element.duration > 0 && element.duration < 60,
      ),
    );
    assert(
      await page.evaluate(
        () =>
          window.tracks.length === 2 &&
          window.tracks.every((track) => track.readyState === 'ended') &&
          window.constraints.every((item) => item.audio === false),
      ),
    );
    await button(page, 'Review transfer').click();
    await expect(page.getByText('Check before sending')).toBeVisible();
    assert(!state.calls.some((call) => call.path === 'api/send'));
    await button(page, 'Send to desktop').click();
    await button(page, 'Resume transfer').click();
    await expect(page.getByText('Ready on the desktop')).toBeVisible();
    const writes = state.calls.filter((call) => call.path === 'api/send');
    assert.equal(writes[0].id, writes[1].id);
    assert.deepEqual(writes[0].body, writes[1].body);
    const [row] = writes.at(-1).body.rows;
    assert.equal(row.words, 'Align the blue edge.');
    assert.deepEqual(
      row.media.map((m) => [m.role, m.alt]),
      [
        ['good', 'Gauge at blue edge'],
        ['show', 'Turn to the stop'],
      ],
    );
    const files = [];
    for (const media of row.media) {
      const parts = writes
        .slice(1)
        .map((call) => call.body.piece)
        .filter((piece) => piece?.sha256 === media.sha256);
      const file = Buffer.concat(parts.map((piece) => Buffer.from(piece.data, 'base64')));
      assert.equal(file.length, media.size);
      assert.equal(createHash('sha256').update(file).digest('hex'), media.sha256);
      files.push({
        name: 'PRIVATE-FIXTURE.' + media.mime.split('/')[1],
        mimeType: media.mime,
        buffer: file,
      });
    }
    await check(page, state);
    await mixedGallery(browser, files);
  } finally {
    await browser.close();
  }
});

test('Staff phone · notes, step order, unavailable devices and no external speech', async () => {
  const browser = await chromium.launch();
  try {
    const { page, state } = await prepare(browser, { append: true, deny: true });
    await button(page, 'Take photo').click();
    await expect(page.getByRole('alert')).toContainText('camera');
    await button(page, 'Dictate').click();
    await expect(page.getByRole('alert')).toContainText('dictation');
    assert(!(await page.evaluate(() => window.speech)).includes('start'));
    await page.getByLabel('Step title').fill('Finish');
    await page.getByRole('textbox', { name: 'Instruction', exact: true }).fill('Check the mark.');
    await button(page, 'Add another step').click();
    await page.getByLabel('Step title').fill('Start');
    await page.getByRole('textbox', { name: 'Instruction', exact: true }).fill('Align the pin.');
    await button(page, 'Earlier').click();
    await page.getByLabel('Language', { exact: true }).selectOption('1');
    await expect(button(page, 'Revisar envío')).toBeVisible();
    await page.getByLabel('Idioma', { exact: true }).selectOption('0');
    await button(page, 'Review transfer').click();
    await button(page, 'Send to desktop').click();
    await expect(page.getByText('Ready on the desktop')).toBeVisible();
    assert.deepEqual(
      state.calls.at(-1).body.rows.map((x) => x.title),
      ['Start', 'Finish'],
    );
    await check(page, state);
  } finally {
    await browser.close();
  }
});

test('Staff phone · visibility, account loss, elapsed time and invalid links', async () => {
  const browser = await chromium.launch();
  try {
    const { page, state } = await prepare(browser);
    await page.getByRole('textbox', { name: 'Instruction', exact: true }).fill('Restricted work.');
    await button(page, 'Take photo').click();
    await expect(button(page, 'Capture photo')).toBeEnabled();
    await visibility(page, true);
    assert(await page.evaluate(() => window.tracks.every((track) => track.readyState === 'ended')));
    await visibility(page, false);
    await expect(page.getByRole('textbox', { name: 'Instruction', exact: true })).toHaveValue(
      'Restricted work.',
    );
    await button(page, 'Dictate').click();
    await expect(button(page, 'Finish dictation')).toBeVisible();
    state.blocked = true;
    await visibility(page, true);
    assert((await page.evaluate(() => window.speech)).includes('aborted'));
    await visibility(page, false);
    await expect(page.getByText(/same work account/)).toBeVisible();
    await expect(page.locator('textarea')).toHaveCount(0);
    assert(!state.calls.some((x) => x.path === 'api/send'));
    await check(page, state);
    const expired = await prepare(browser, { seconds: 2 });
    await expect(expired.page.getByText(/Time is up/)).toBeVisible();
    await check(expired.page, expired.state);
    const invalid = await prepare(browser, { bad: true });
    await expect(invalid.page.getByText(/same work account/)).toBeVisible();
    assert.equal(invalid.state.calls.length, 0);
    await check(invalid.page, invalid.state);
  } finally {
    await browser.close();
  }
});
