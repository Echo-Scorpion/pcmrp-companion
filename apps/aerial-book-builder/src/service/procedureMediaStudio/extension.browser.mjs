// From apps/aerial-book-builder, node --test --test-concurrency=1 src/service/procedureMediaStudio/extension.browser.mjs
// A fresh temporary Chromium profile, the real unpacked package, synthetic pictures and an offline editor.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';
import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildGuided } from '../../../../companion-capture/guided/build.mjs';
import { guidedRecording } from './guided.browser.mjs';

const sample = process.env.COMPANION_RECORDER_SAMPLE;
if (sample && !/^capture-proof-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(sample))
  throw Error('Expected the checked native recorder sample name');
const reviewed = sample
  ? fileURLToPath(new URL('../../../../../tmp/' + sample + '/review/', import.meta.url))
  : null;
const directory = reviewed
  ? join(reviewed, 'standard')
  : fileURLToPath(new URL('../../../../companion-capture', import.meta.url));

async function launchRecorder(folder, flags = []) {
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    executablePath: process.env.COMPANION_RECORDING_BROWSER || undefined,
    headless: true,
    offline: true,
    acceptDownloads: true,
    args: [
      '--disable-extensions-except=' + folder,
      '--load-extension=' + folder,
      '--disable-background-networking',
      '--host-resolver-rules=MAP * ~NOTFOUND',
      ...flags,
    ],
  });
  context.setDefaultTimeout(15000);
  return context;
}
const button = (page, name) => page.getByRole('button', { name, exact: true });

async function recordPractice(context, problems, editMarks) {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const page = await context.newPage();
  page.on('pageerror', (error) => problems.push(error.message));
  await page.goto(new URL('record.html', worker.url()).href);
  // Never call the system chooser. Only the encoder and decoder use real browser APIs.
  await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 180;
    const ctx = canvas.getContext('2d');
    let counter = 0;
    setInterval(() => {
      ctx.fillStyle = window.changed ? '#078552' : '#1166bb';
      ctx.fillRect(0, 0, 320, 180);
      ctx.fillStyle = 'white';
      ctx.font = '24px sans-serif';
      ctx.fillText('Practice ' + ++counter, 70, 95);
    }, 60);
    const mock = {
      async getDisplayMedia(options) {
        if (options.audio || options.video.displaySurface !== 'browser')
          throw Error('Unwanted source');
        const stream = canvas.captureStream(15);
        const [track] = stream.getVideoTracks();
        const settings = track.getSettings.bind(track);
        track.getSettings = () => ({ ...settings(), displaySurface: 'browser' });
        window.shared = track;
        return stream;
      },
    };
    Object.defineProperty(navigator, 'mediaDevices', { value: mock });
    if (navigator.mediaDevices !== mock) throw Error('Fixture unavailable');
  });
  await expect(page.locator('#state')).toHaveText('Ready');
  assert.equal(await page.evaluate(() => !!window.shared), false);
  await button(page, 'Choose a tab or window').click();
  await expect(button(page, 'Start recording')).toBeEnabled();
  await button(page, 'Cancel').click();
  assert.equal(await page.evaluate(() => window.shared.readyState), 'ended');
  await expect(button(page, 'Save for Companion')).toBeHidden();
  await button(page, 'Choose a tab or window').click();
  await button(page, 'Start recording').click();
  await expect(page.locator('#time')).toHaveText(/^0:0[1-9]/);
  await page.evaluate(() => {
    window.changed = true;
  });
  await button(page, 'Mark next step').click();
  await expect(page.locator('#count')).toHaveText('2 / 40 steps');
  const marked = await page.evaluate(() => performance.now());
  await page.waitForFunction((at) => performance.now() - at > 1200, marked);
  await button(page, 'Stop recording').click();
  await expect(page.locator('article')).toHaveCount(2, { timeout: 15000 });
  assert.equal(await page.evaluate(() => window.shared.readyState), 'ended');
  const [first, second] = await page.locator('article').all();
  await first.getByLabel('Step name').fill('Prepare');
  await first.getByLabel('Instruction').fill('Select job 0041.');
  await first.getByLabel('Start seconds').fill('0.1');
  await second.getByLabel('Step name').fill('Verify');
  await second.getByLabel('Instruction').fill('Check 12.50 mm.');
  if (editMarks) await editMarks(page);
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    button(page, 'Save for Companion').click(),
  ]);
  assert.equal(file.suggestedFilename(), 'procedure.pcmrpcap');
  await button(page, 'Discard recording').click();
  await expect(page.locator('article')).toHaveCount(0);
  return await file.path();
}

async function openEditor(context, problems, narration = false) {
  const bundle = await build({
    stdin: {
      loader: 'tsx',
      resolveDir: process.cwd(),
      contents: [
        "import {StrictMode} from 'react';",
        "import {createRoot} from 'react-dom/client';",
        "import {StepsFromVideo} from './src/service/procedureMediaStudio/StepsFromVideo';",
        "import {newProcedure} from './src/service/procedureWork';",
        'const apply=(content,at,items)=>{window.added={content,at,files:items.map(i=>i.file.type)}};',
        'const owner={context:{instance_id:"practice",actor_sid:"operator"},supervise:true,valid:()=>true};',
        "createRoot(document.querySelector('main')).render(<StrictMode><StepsFromVideo draft={newProcedure({})} apply={apply} owner={owner}/></StrictMode>);",
      ].join('\n'),
    },
    bundle: true,
    write: false,
    outdir: 'in-memory',
    jsx: 'automatic',
    format: 'esm',
    define: { 'process.env.NODE_ENV': '"development"', 'import.meta.env.DEV': 'false' },
  });
  const page = await context.newPage();
  page.on('pageerror', (error) => problems.push(error.message));
  const origin = 'https://capture-practice.test';
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><meta charset="utf-8"><main></main><script type="module" src="/stdin.js"></script>',
      });
    const js = bundle.outputFiles.find((file) => file.path.endsWith('stdin.js'));
    if (url.pathname === '/stdin.js')
      return route.fulfill({
        contentType: 'application/javascript',
        body: Buffer.from(js.contents),
      });
    return route.abort();
  });
  await page.addInitScript((available) => {
    window.__TAURI_INTERNALS__ = {
      async invoke(name, data) {
        if (name === 'sidecar_call' && data.method === 'service.procedure.capture-package') {
          const calls = (window.packages ??= []);
          calls.push(data.params);
          if (calls.length === 1) return { saved: false };
          if (calls.length === 2) throw Error('New ZIP required');
          return { saved: true };
        }
        if (name !== 'sidecar_call' || data.method !== 'service.procedure.translate')
          throw Error('Unexpected command');
        const { command } = data.params;
        if (command.action === 'speech_status') return { available };
        if (command.action !== 'transcribe' || !available || !command.pcm)
          throw Error('Unrequested audio');
        window.read = { bytes: atob(command.pcm).length, language: command.language };
        return { segments: [{ startMs: 10, endMs: 750, text: 'Verify the sample.' }] };
      },
    };
  }, narration);
  await page.goto(origin);
  await expect
    .poll(async () => problems[0] ?? (await button(page, 'Steps from video').count()))
    .toBe(1);
  return page;
}

test('screen and microphone choices stay private to a single review', async (t) => {
  const context = await launchRecorder(directory);
  t.after(() => context.close());
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const page = await context.newPage();
  const failures = [];
  page.on('pageerror', (error) => failures.push(error.message));
  await page.goto(new URL('record.html', worker.url()).href);
  await page.evaluate(() => {
    const calls = (window.calls = []);
    const audio = new AudioContext();
    const tone = new OscillatorNode(audio);
    tone.start();
    const stub = {
      async getDisplayMedia(options) {
        calls.push(options.video.displaySurface);
        if (options.audio || options.monitorTypeSurfaces !== 'include')
          throw Error('Unexpected surface');
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        let i = 0;
        const stream = canvas.captureStream(12);
        const [track] = stream.getVideoTracks();
        window.fakeScreen = track;
        const id = setInterval(() => {
          if (track.readyState === 'ended') return clearInterval(id);
          ctx.fillStyle = '#2d5572';
          ctx.fillRect(0, 0, 300, 150);
          ctx.fillStyle = '#fff';
          ctx.fillText('Synthetic screen ' + ++i, 90, 70);
        }, 80);
        const read = track.getSettings.bind(track);
        track.getSettings = () => ({ ...read(), displaySurface: 'monitor' });
        return stream;
      },
      async getUserMedia({ video, audio: constraints }) {
        if (video !== false || !constraints) throw Error('No camera');
        const source = constraints.deviceId?.exact ?? 'default';
        calls.push(source);
        const output = audio.createMediaStreamDestination();
        tone.connect(output);
        await audio.resume();
        const [track] = output.stream.getAudioTracks();
        const read = track.getSettings.bind(track);
        track.getSettings = () => ({ ...read(), deviceId: source });
        if (source === 'default') window.tempInput = track;
        else window.chosen = track;
        return output.stream;
      },
      async enumerateDevices() {
        return [
          { kind: 'videoinput', deviceId: 'camera', label: 'Camera' },
          { kind: 'audioinput', deviceId: 'synthetic-2', label: 'Workshop example' },
        ];
      },
    };
    Object.defineProperty(navigator, 'mediaDevices', { value: stub });
    if (navigator.mediaDevices !== stub) throw Error('Synthetic test unavailable');
  });
  const full = page.getByRole('checkbox', { name: /entire screen/ });
  await expect(full).not.toBeChecked();
  await full.check();
  await button(page, 'Choose an entire screen').click();
  await expect(button(page, 'Start recording')).toBeEnabled();
  await page.getByLabel(/Include microphone narration/).check();
  assert.deepEqual(await page.evaluate(() => window.calls), ['monitor']);
  await button(page, 'Allow and list microphones').click();
  const menu = page.getByRole('combobox', { name: 'Microphone' });
  await expect(menu.locator('option')).toHaveCount(2);
  await menu.selectOption({ label: 'Workshop example' });
  assert.equal(await page.evaluate(() => window.tempInput.readyState), 'ended');
  await button(page, 'Allow microphone and start recording').click();
  await expect(page.locator('#state')).toContainText('Microphone on');
  await expect(page.locator('#time')).toHaveText(/^0:0[1-9]/);
  await button(page, 'Stop recording').click();
  await expect(page.locator('#review')).toContainText('include narration');
  assert.deepEqual(
    await page.evaluate(() => [
      window.calls,
      window.chosen.readyState,
      window.fakeScreen.readyState,
    ]),
    [['monitor', 'default', 'synthetic-2'], 'ended', 'ended'],
  );
  await button(page, 'Discard recording').click();
  await expect(full).not.toBeChecked();
  await expect(menu).toBeHidden();
  await expect(page.locator('#device option')).toHaveCount(1);
  await expect(button(page, 'Choose a tab or window')).toBeEnabled();
  assert.deepEqual(failures, []);
});

test('a playhead split and marker removal survive the offline capture handoff', async (t) => {
  const context = await launchRecorder(directory);
  t.after(() => context.close());
  const problems = [];
  const path = await recordPractice(context, problems, async (recorder) => {
    // The canvas fixture marks its second step after the first second.
    const rows = recorder.locator('#markers article');
    const boundary = await rows.nth(1).getByLabel('Start seconds').inputValue();
    assert.ok(Number(boundary) > 0.5);
    const player = recorder.locator('#preview');
    await player.evaluate((video) => {
      video.pause();
      video.currentTime = 0.5;
    });
    await expect
      .poll(() => player.evaluate((video) => !video.seeking && video.currentTime))
      .toBe(0.5);
    const split = button(recorder, 'Add step at playhead');
    await split.click();
    await expect(rows).toHaveCount(3);
    const inserted = rows.nth(1);
    await expect(inserted.getByLabel('Step name')).toBeFocused();
    await expect(rows.first().getByLabel('End seconds')).toHaveValue('0.5');
    await expect(rows.first().getByLabel('Instruction')).toHaveValue('Select job 0041.');
    await expect(inserted.getByLabel('Start seconds')).toHaveValue('0.5');
    await expect(inserted.getByLabel('End seconds')).toHaveValue(boundary);
    await expect(inserted.getByLabel('Instruction')).toHaveValue('');
    await expect(rows.last().getByLabel('Start seconds')).toHaveValue(boundary);
    await inserted.getByLabel('Step name').fill('Seat the gauge');
    await inserted.getByLabel('Instruction').fill('Align both pins.');

    await split.click();
    await expect(recorder.locator('#error')).toContainText('Move the playhead to a new start');
    await expect(rows).toHaveCount(3);
    await button(rows.first(), 'Remove').click();
    await expect(rows).toHaveCount(2);
    await expect(recorder.locator('#error')).toBeEmpty();
    await expect(rows.first().getByLabel('Step name')).toHaveValue('Seat the gauge');
    await expect(rows.last().getByLabel('Step name')).toHaveValue('Verify');
  });

  const page = await openEditor(context, problems);
  await button(page, 'Steps from video').click();
  await page.getByLabel('Import Companion capture').setInputFiles(path);
  await expect(page.getByText(/Mark 0\.500–/)).toBeVisible({ timeout: 15000 });
  await expect(page.getByText('Select job 0041.', { exact: true })).toHaveCount(0);
  assert.equal(await page.evaluate(() => window.added), undefined);
  await button(page, 'Add 2 steps to draft').click();
  const { content, files } = await page.evaluate(() => window.added);
  assert.deepEqual(
    content.steps.map(({ title, instruction }) => [title, instruction]),
    [
      ['Seat the gauge', 'Align both pins.'],
      ['Verify', 'Check 12.50 mm.'],
    ],
  );
  assert.ok(files.length === 2 && files.every((type) => type.startsWith('image/')));
  assert.deepEqual(problems, []);
});

test('records, stops, downloads and reviews a marked synthetic tab in a fresh offline profile', async (t) => {
  const context = await launchRecorder(directory);
  t.after(() => context.close());
  const problems = [];
  const path = await recordPractice(context, problems);
  const page = await openEditor(context, problems);
  await button(page, 'Steps from video').click();
  const setup = page.locator('details').filter({ hasText: 'Get the browser recorder' });
  await setup.locator('summary').focus();
  await page.keyboard.press('Enter');
  await button(setup, 'Save standard ZIP').click();
  await expect(setup.getByRole('status')).toContainText('No file saved');
  await button(setup, 'Save guided ZIP').click();
  await expect(setup.getByRole('alert')).toContainText('new ZIP');
  await button(setup, 'Save guided ZIP').click();
  await expect(setup.getByRole('status')).toContainText('ZIP saved');
  assert.deepEqual(
    await page.evaluate(() => window.packages),
    ['standard', 'guided', 'guided'].map((edition) => ({
      expected_context: { instance_id: 'practice', actor_sid: 'operator' },
      edition,
    })),
  );
  await setup.locator('summary').click();
  await page.getByLabel('Import Companion capture').setInputFiles(path);
  await expect(page.getByText('Check 12.50 mm.')).toBeVisible({ timeout: 15000 });
  await button(page, 'Edit step 1').click();
  await expect(page.getByLabel('Start seconds')).toHaveValue('0.1');
  await page.getByLabel('Start seconds').fill('0.15');
  await page.getByLabel('Instruction (optional)').fill('Open job 0041.');
  await button(page, 'Update preview').click();
  await expect(page.getByText('Open job 0041.')).toBeVisible();
  assert.equal(await page.evaluate(() => window.added), undefined);
  await button(page, 'Add 2 steps to draft').click();
  const { content, at, files } = await page.evaluate(() => window.added);
  assert.equal(at, 0);
  assert.deepEqual(
    content.steps.map((step) => [step.title, step.instruction]),
    [
      ['Prepare', 'Open job 0041.'],
      ['Verify', 'Check 12.50 mm.'],
    ],
  );
  assert.ok(files.length === 2 && files.every((type) => type.startsWith('image/')));
  assert.doesNotMatch(JSON.stringify(content), /blob:|pcmrpcap|timing|planned_seconds/);
  assert.deepEqual(problems, []);
});

// Only the uniquely titled synthetic tab in this isolated headless process
// is eligible. The recorder must observe that tab's browser surface and
// test pattern before we start. No microphone or display is requested.
test('Chromium selects a real practice tab and the editor accepts its two saved steps', async (t) => {
  const title = 'Companion practice ' + crypto.randomUUID();
  const context = await launchRecorder(directory, [
    '--auto-select-tab-capture-source-by-title=' + title,
  ]);
  t.after(() => context.close());
  // Windows Chromium 145.0.7632.6 exits inside its headless Stop sharing code.
  // Other tests use real encoders with synthetic streams on that build.
  if (process.platform === 'win32' && context.browser()?.version() === '145.0.7632.6')
    return t.skip(
      'For a real selected tab set COMPANION_RECORDING_BROWSER to test Chromium 151 or later.',
    );
  const practice = context.pages()[0] ?? (await context.newPage());
  const origin = 'https://tab-sample.test/';
  await practice.route('**/*', (route) =>
    route.request().url() === origin
      ? route.fulfill({
          contentType: 'text/html',
          body:
            '<title>' +
            title +
            '</title><body style="background:rgb(32,104,211);color:white"><h1>First example</h1><progress></progress></body>',
        })
      : route.abort(),
  );
  await practice.goto(origin);
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const recorder = await context.newPage();
  const problems = [];
  recorder.on('pageerror', (error) => problems.push(error.message));
  await recorder.goto(new URL('record.html', worker.url()).href);
  await button(recorder, 'Choose a tab or window').click();
  await expect(recorder.locator('#start,#error:not(:empty)').filter({ visible: true })).toHaveCount(
    1,
    { timeout: 10000 },
  );
  assert.equal(await recorder.locator('#error').innerText(), '');
  const preview = recorder.locator('#preview');
  await expect(preview).toBeVisible();
  const track = await preview.evaluate((el) => {
    const tracks = el.srcObject.getTracks();
    return tracks.map((t) => [t.kind, t.getSettings().displaySurface]);
  });
  assert.deepEqual(track, [['video', 'browser']]);
  const shade = () =>
    preview.evaluate((el) => {
      if (el.readyState < 2) return 'waiting';
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      ctx.drawImage(el, 0, 0, 160, 90);
      const [r, g, b] = ctx.getImageData(80, 45, 1, 1).data;
      return r < 52 && b > 165 && g < 140
        ? 'blue'
        : r < 45 && g > 114 && b < 136
          ? 'green'
          : 'other';
    });
  await expect.poll(shade).toBe('blue');
  await button(recorder, 'Start recording').click();
  await expect(recorder.locator('#time')).toHaveText(/^0:0[1-9]/);
  await practice.evaluate(() => {
    document.body.style.background = 'rgb(14,161,73)';
    document.querySelector('h1').textContent = 'Second example';
  });
  await expect.poll(shade).toBe('green');
  await button(recorder, 'Mark next step').click();
  const marked = await recorder.evaluate(() => performance.now());
  await recorder.waitForFunction((at) => performance.now() - at > 1250, marked);
  await button(recorder, 'Stop recording').click();
  await expect(recorder.locator('article')).toHaveCount(2);
  await recorder.locator('article').first().getByLabel('Step name').fill('Check the blue sample');
  await recorder.locator('article').last().getByLabel('Step name').fill('Verify the green sample');
  const [file] = await Promise.all([
    recorder.waitForEvent('download'),
    button(recorder, 'Save for Companion').click(),
  ]);
  const editor = await openEditor(context, problems);
  await button(editor, 'Steps from video').click();
  await editor.getByLabel('Import Companion capture').setInputFiles(await file.path());
  await expect(button(editor, 'Add 2 steps to draft')).toBeEnabled({ timeout: 15000 });
  await button(editor, 'Add 2 steps to draft').click();
  assert.deepEqual(await editor.evaluate(() => window.added.content.steps.map((s) => s.title)), [
    'Check the blue sample',
    'Verify the green sample',
  ]);
  assert.deepEqual(problems, []);
});

test('guided practice clicks draft private, editable instructions and an optional redacted copy', async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'companion-guided-'));
  const folder = reviewed ? join(reviewed, 'guided') : buildGuided(join(temp, 'guided'));
  const context = await launchRecorder(folder);
  t.after(async () => {
    await context.close();
    await rm(temp, { recursive: true, force: true });
  });
  context.setDefaultTimeout(15000);
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  assert.deepEqual(await worker.evaluate(() => chrome.runtime.getManifest().permissions), [
    'activeTab',
    'scripting',
    'tabCapture',
  ]);
  const problems = [];
  const { path, notes } = await guidedRecording(context, folder, problems);
  const page = await openEditor(context, problems, true);
  await button(page, 'Steps from video').click();
  await page.getByLabel('Import Companion capture').setInputFiles(path);
  await expect(page.getByText(notes[1], { exact: true })).toBeVisible();
  assert.equal(await page.evaluate(() => window.read), undefined);
  await button(page, 'Draft from narration').click();
  await expect(page.getByText('Verify the sample.')).toBeVisible();
  const audio = await page.evaluate(() => window.read);
  assert.ok(audio.bytes > 30000);
  assert.equal(audio.language, 'en');
  await button(page, 'Keep existing previews').click();
  await expect(page.getByText(notes[1], { exact: true })).toBeVisible();
  await button(page, 'Draft steps from screen changes').click();
  await expect(page.getByText(/Compare your starting view/)).toBeVisible();
  await button(page, 'Keep existing previews').click();
  await button(page, 'Edit step 1').click();
  await page.locator('summary').filter({ hasText: 'Remove private details' }).click();
  await button(page, 'Black out area').click();
  await button(page, 'Update preview').click();
  await expect(button(page, 'Add 3 steps to draft')).toBeEnabled();
  const rgb = await page
    .locator('.video-thumb img')
    .first()
    .evaluate(async (img) => {
      await img.decode();
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
      return [...ctx.getImageData(8, 8, 1, 1).data.slice(0, 3)];
    });
  assert.ok(rgb.every((c) => c < 15));
  assert.equal(await page.evaluate(() => window.added), undefined);
  await button(page, 'Add 3 steps to draft').click();
  const { content } = await page.evaluate(() => window.added);
  assert.deepEqual(
    content.steps.map((item) => item.instruction),
    notes,
  );
  assert.doesNotMatch(JSON.stringify(content), /Private sample|blob:|masks|timing|pcmrpcap/);
  assert.deepEqual(problems, []);
});
