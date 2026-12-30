// Optional offline proof. The HTTP origin and all clients are private to this test.
// No desktop, employee account, hardware input, speakers, or training data.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { build } from 'esbuild';

const pack = process.env.COMPANION_TEST_PHONE_VOICE;
const wave = process.env.COMPANION_TEST_VOICE_PCM;
const skip =
  pack && wave ? false : 'requires the prepared voice folder and synthetic English waveform';
const policy = (path) =>
  readFileSync(path, 'utf8').match(/Content-Security-Policy" value="([^"]+)"/)[1];
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const control = 'Dictate instruction';

// New-SyntheticProcedureVoice.ps1 returns headerless 16 kHz mono PCM16.
// Feed it to Web Audio in a WAVE container without modifying the source file.
function generatedSpeech(path) {
  const name = basename(path);
  assert(/^(?:synthetic\.wav|synthetic\.pcm|companion-speech-[a-f0-9]{32}\.pcm)$/i.test(name));
  const { size } = statSync(path);
  assert(size >= 16000 && size <= 800046 && size % 2 === 0);
  const data = readFileSync(path);
  if (name.endsWith('.wav')) return data;
  const h = Buffer.alloc(46);
  h.write('RIFF', 0);
  h.writeUInt32LE(size + 38, 4);
  h.write('WAVEfmt ', 8);
  h.writeUInt32LE(18, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(16000, 24);
  h.writeUInt32LE(32000, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 38);
  h.writeUInt32LE(size, 42);
  return Buffer.concat([h, data]);
}

async function site(t, corrupt) {
  const pagePolicy = policy(new URL('../../capture/public/web.config', import.meta.url));
  const workerPolicy = policy(join(pack, 'web.config'));
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL('phoneEnglish.jsx', import.meta.url))],
    bundle: true,
    write: false,
    outdir: 'in-memory',
    jsx: 'automatic',
    format: 'esm',
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env.DEV': 'false' },
  });
  const files = new Map(outputFiles.map((file) => [basename(file.path), file.contents]));
  assert(files.has('phoneEnglish.js') && files.has('phoneEnglish.css'));
  const html =
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><link rel="stylesheet" href="phoneEnglish.css"><main></main><script type="module" src="phoneEnglish.js"></script>';
  const requests = [];
  const server = createServer((request, reply) => {
    requests.push(request.method + ' ' + request.url);
    reply.setHeader('Cache-Control', 'private, no-store');
    if (request.method === 'GET') {
      if (request.url === '/capture/') {
        reply.writeHead(200, {
          'Content-Type': 'text/html',
          'Content-Security-Policy': pagePolicy,
        });
        return reply.end(html);
      }
      for (const [name, data] of files) {
        if (request.url !== '/capture/' + name) continue;
        reply.writeHead(200, {
          'Content-Type': name.endsWith('.js') ? 'text/javascript' : 'text/css',
        });
        return reply.end(data);
      }
      for (const name of ['engine.bin', 'english.bin', 'recognizer.js']) {
        if (request.url !== '/capture/voice/' + name) continue;
        if (corrupt && name === 'engine.bin') {
          corrupt = false;
          reply.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': 3 });
          return reply.end('bad');
        }
        const path = join(pack, name);
        reply.writeHead(200, {
          'Content-Type': name.endsWith('.js') ? 'text/javascript' : 'application/octet-stream',
          'Content-Security-Policy': workerPolicy,
          'Content-Length': statSync(path).size,
        });
        return createReadStream(path).pipe(reply);
      }
    }
    reply.writeHead(404);
    reply.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { origin: 'http://127.0.0.1:' + server.address().port, requests };
}

// This replaces getUserMedia before loading any application code. Real MediaRecorder,
// file decoding, segmentation and offline recognition handle the generated track.
function input(synthetic) {
  Object.defineProperty(window, 'SpeechRecognition', { value: undefined });
  Object.defineProperty(window, 'webkitSpeechRecognition', { value: undefined });
  const probe = (window.probe = { asked: 0, workers: 0, finished: false });
  const Native = window.Worker;
  window.Worker = class extends Native {
    constructor(...args) {
      super(...args);
      probe.workers++;
    }
    terminate() {
      probe.workers--;
      super.terminate();
    }
  };
  Object.defineProperty(navigator, 'mediaDevices', {
    value: {
      async getUserMedia(options) {
        if (options.video && options.audio === false) {
          const canvas = document.createElement('canvas');
          canvas.width = 180;
          canvas.height = 320;
          const drawing = canvas.getContext('2d');
          const camera = canvas.captureStream(12);
          probe.camera = camera.getVideoTracks()[0];
          const started = performance.now();
          const painter = setInterval(() => {
            if (probe.camera.readyState === 'ended') return clearInterval(painter);
            const seconds = (performance.now() - started) / 1000;
            drawing.fillStyle = seconds < 8 ? '#035cbb' : '#008844';
            drawing.fillRect(0, 0, 180, 320);
            drawing.fillStyle = '#fff';
            drawing.fillRect(30, 30 + seconds * 8, 100, 12);
          }, 70);
          return camera;
        }
        probe.asked++;
        if (options.video !== false || options.audio !== true) throw Error('Expected audio only');
        const audio = new AudioContext();
        await audio.resume();
        const source = audio.createBufferSource();
        source.buffer = await audio.decodeAudioData(
          Uint8Array.from(atob(synthetic), (c) => c.charCodeAt(0)).buffer,
        );
        const dest = audio.createMediaStreamDestination();
        source.connect(dest);
        probe.track = dest.stream.getAudioTracks()[0];
        if (probe.camera) {
          // Prepare an imported file in this sandbox only, using the same
          // generated camera and audio without opening a second input.
          const scene = new MediaStream([probe.camera, probe.track]);
          const encoder = new MediaRecorder(scene, { mimeType: 'video/webm;codecs=vp8,opus' });
          const chunks = [];
          encoder.ondataavailable = (e) => chunks.push(e.data);
          probe.clip = new Promise((resolve) => {
            encoder.onstop = () => resolve(new Blob(chunks, { type: 'video/webm' }));
          });
          encoder.start();
          source.addEventListener('ended', () => {
            if (encoder.state === 'recording') encoder.stop();
          });
        }
        source.onended = () => {
          probe.finished = true;
        };
        probe.audio = audio;
        source.start(audio.currentTime + 0.25);
        return dest.stream;
      },
    },
  });
}

async function workspace(t, corrupt) {
  const generated = generatedSpeech(wave);
  const { origin, requests } = await site(t, corrupt);
  const browser = await chromium.launch({
    headless: true,
    args: [
      '--use-fake-device-for-media-stream',
      '--mute-audio',
      '--disable-background-networking',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      '--autoplay-policy=no-user-gesture-required',
    ],
  });
  t.after(() => browser.close());
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    permissions: [],
    serviceWorkers: 'block',
  });
  const errors = [],
    attempts = [];
  await ctx.route('**/*', (route) => {
    const url = route.request().url();
    attempts.push(route.request().method() + ' ' + url);
    if (!url.startsWith(origin + '/capture/') || route.request().method() !== 'GET') {
      errors.push('Unexpected network request');
      return route.abort();
    }
    return route.continue();
  });
  await ctx.addInitScript(input, generated.toString('base64'));
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message.slice(0, 180)));
  page.setDefaultTimeout(15000);
  await page.goto(origin + '/capture/');
  return { ctx, page, requests, attempts, errors };
}
test(
  'Phone dictation · approved English speech stays offline through review and correction',
  { skip, timeout: 200000 },
  async (t) => {
    const { ctx, page, requests, attempts, errors } = await workspace(t, true);
    const author = page.getByTestId('author');
    const paired = page.getByTestId('paired');
    const dialog = page.getByRole('dialog', { name: control });
    const words = dialog.getByRole('textbox', { name: 'Words to add' });
    const load = button(dialog, 'Load English dictation');
    const start = button(dialog, 'Start microphone');
    const apply = button(dialog, 'Add to instruction');
    const voice = () => requests.filter((url) => url.includes('/voice/'));
    const state = () => page.evaluate(() => [window.probe.asked, window.probe.workers]);
    await button(paired, control).click();
    await load.waitFor();
    assert.deepEqual(voice(), []);
    assert.deepEqual(await state(), [0, 0]);
    await load.click();
    await dialog.getByText(/Could not load English dictation/).waitFor();
    assert.deepEqual(voice(), ['GET /capture/voice/engine.bin']);
    assert.deepEqual(await state(), [0, 0]);
    await words.fill('Type when the model cannot load.');
    await apply.click();
    assert.equal(await paired.locator('output').innerText(), 'Type when the model cannot load.');
    await button(author, control).click();
    await load.click();
    await start.waitFor({ timeout: 95000 });
    assert.deepEqual(await state(), [0, 1]);
    assert.deepEqual(
      voice(),
      ['engine.bin', 'engine.bin', 'english.bin', 'recognizer.js'].map(
        (name) => 'GET /capture/voice/' + name,
      ),
    );
    const before = [requests.length, attempts.length];
    await ctx.setOffline(true);
    await start.click();
    await button(dialog, 'Stop dictation').waitFor();
    await page.waitForFunction(() => window.probe.finished, null, { timeout: 45000 });
    await button(dialog, 'Stop dictation').click();
    await words.waitFor({ timeout: 95000 });
    const transcript = await words.inputValue();
    assert.match(transcript, /blue folder/i);
    assert.match(transcript, /assembly drawing/i);
    assert.match(transcript, /12|twelve/i);
    assert.match(transcript, /washers/i);
    assert.match(transcript, /return to the list/i);
    assert.equal(await page.evaluate(() => window.probe.track.readyState), 'ended');
    assert.equal(await author.locator('output').innerText(), 'Existing step.');
    await words.fill('Count 12 washers for PART-7.');
    await apply.click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(
      await author.locator('output').innerText(),
      'Existing step. Count 12 washers for PART-7.',
    );
    assert.deepEqual(await state(), [1, 0]);
    assert.deepEqual([requests.length, attempts.length], before);
    assert.deepEqual(errors, []);
    await page.evaluate(() => window.probe.audio.close());
  },
);

test(
  'Phone video · camera narration and imported audio become reviewed offline steps',
  { skip, timeout: 265000 },
  async (t) => {
    const { ctx, page, requests, attempts, errors } = await workspace(t, false);
    await button(page, 'Test video').click();
    const video = page.getByTestId('video');
    const load = button(video, 'Load English dictation');
    const release = button(video, 'Release voice model');
    const apply = button(video, 'Use these steps for preview');
    const voice = video.getByRole('checkbox', { name: 'Use local speech for suggested steps' });
    const state = () => page.evaluate(() => [window.probe.asked, window.probe.workers]);
    assert.equal(await voice.isDisabled(), true);
    await load.click();
    await release.waitFor({ timeout: 95000 });
    assert.deepEqual(await state(), [0, 1]);
    await ctx.setOffline(true);
    const counts = [requests.length, attempts.length];
    await voice.check();
    await button(video, 'Record a demonstration').click();
    await page
      .getByText('Listening locally. Describe each action now.')
      .waitFor({ timeout: 26000 });
    await page.waitForFunction(() => window.probe.finished, null, { timeout: 45000 });
    await button(page, 'Stop recording').click();
    const draft = button(video, 'Draft from narration');
    await draft.or(video.getByRole('alert')).first().waitFor({ timeout: 95000 });
    assert(await draft.isVisible(), (await video.innerText()).slice(0, 550));
    assert.deepEqual(
      await page.evaluate(() => [window.probe.camera.readyState, window.probe.track.readyState]),
      ['ended', 'ended'],
    );
    await draft.click();
    const review = async () => {
      await apply.or(video.getByRole('alert')).first().waitFor({ timeout: 95000 });
      assert(await apply.isVisible(), (await video.innerText()).slice(0, 550));
      const entries = await video.getByRole('listitem').allTextContents();
      assert.equal(entries.length, 4, JSON.stringify(entries));
      assert.match(entries[0], /blue folder/i);
      assert.match(entries[1], /assembly drawing/i);
      assert.match(entries[2], /washers/i);
      assert.match(entries[2], /12|twelve/i);
      assert.match(entries[3], /return to the list/i);
      assert.equal(await page.getByTestId('saved').innerText(), '');
    };
    await review();
    await button(video, 'Choose another recording').click();
    await video.locator('input[type=file]').evaluate(async (input) => {
      const data = new DataTransfer();
      data.items.add(new File([await window.probe.clip], 'synthetic.webm', { type: 'video/webm' }));
      input.files = data.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await button(video, 'Draft from recording audio').click();
    await review();
    await button(video, 'Edit suggested step 3').click();
    await video
      .getByRole('textbox', { name: 'Edit suggested step 3' })
      .fill('Count 12 washers for PART-7.');
    await apply.click();
    await button(video, 'Add 4 steps to draft').click();
    const result = JSON.parse(await page.getByTestId('saved').innerText());
    assert.equal(result.words[2], 'Count 12 washers for PART-7.');
    assert.equal(result.words.length, 4);
    assert.equal(result.media.length, 4);
    assert(result.media.every((m) => m === 'image/jpeg' || m === 'image/png'));
    assert.deepEqual(await state(), [1, 0]);
    assert.deepEqual([requests.length, attempts.length], counts);
    assert.deepEqual(errors, []);
    await page.evaluate(() => window.probe.audio.close());
  },
);
