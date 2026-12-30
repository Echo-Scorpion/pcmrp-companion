// From apps/aerial-book-builder, run node --test src/service/procedureMediaStudio/browser.mjs.
// A standalone host keeps the tests off the real service and away from any installed app.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { before, after, test } from 'node:test';
import { chromium } from '@playwright/test';
import { build } from 'esbuild';

const address = 'http://127.0.0.1:8611';
let browser, server;
before(async () => {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'jsx',
      contents: `
        import {StrictMode} from 'react';
        import {createRoot} from 'react-dom/client';
        import './src/service/workspace.css';
        import Studio from './src/service/procedureMediaStudio';
        const root = createRoot(document.getElementById('root'));
        window.files = [];
        window.render = (disabled = false, source) => root.render(
          <StrictMode>
            <form onSubmit={e => {e.preventDefault(); window.submitted = true}}>
              <Studio disabled={disabled} source={source} onAttach={async f => {
                if(window.failAttach) throw new Error('Step temporarily unavailable.');
                window.files.push(f);
              }} />
            </form>
          </StrictMode>
        );
        render();
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'in-memory',
    define: { 'process.env.NODE_ENV': '"development"' },
  });
  server = createServer((req, res) => {
    if (req.url === '/')
      return res.end(
        '<!doctype html><link rel="stylesheet" href="/stdin.css"><main id="root" class="companion-workspace lean-area"></main><script src="/stdin.js"></script>',
      );
    const asset = outputFiles.find((f) => f.path.endsWith(req.url.slice(1)));
    if (!asset) return res.writeHead(404).end();
    res.setHeader('Content-Type', req.url.endsWith('css') ? 'text/css' : 'application/javascript');
    res.end(asset.contents);
  });
  await new Promise((resolve, reject) =>
    server.on('error', reject).listen(8611, '127.0.0.1', resolve),
  );
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  server?.close();
});

async function editor(t) {
  const page = await browser.newPage();
  const errors = [];
  page.setDefaultTimeout(15000);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    // Visual input is a synthetic canvas. Audio is denied unless the test supplies a tone.
    window.captures = [];
    window.voiceRequests = [];
    const source = async (kind, options) => {
      const canvas = document.createElement('canvas');
      canvas.width = 320;
      canvas.height = 180;
      const ctx = canvas.getContext('2d');
      const stream = canvas.captureStream(15);
      const [track] = stream.getVideoTracks();
      window.captures.push({ kind, options, track });
      let i = 0;
      const timer = setInterval(() => {
        if (track.readyState === 'ended') return clearInterval(timer);
        ctx.fillStyle = '#ffd000';
        ctx.fillRect(0, 0, 320, 180);
        ctx.fillStyle = '#404040';
        ctx.fillRect(i++ % 300, 20, 20, 20);
      }, 45);
      if (window.delayCapture) await new Promise((resolve) => (window.releaseCapture = resolve));
      return stream;
    };
    Object.defineProperty(navigator, 'mediaDevices', {
      value: {
        getUserMedia: (opts) => {
          if (!opts.audio) return source('camera', opts);
          window.voiceRequests.push(opts);
          if (window.syntheticVoice) return window.syntheticVoice();
          return Promise.reject(new DOMException('Fixture refusal', 'NotAllowedError'));
        },
        getDisplayMedia: (opts) => source('screen', opts),
      },
    });
  });
  await page.route('**/*', (route) => {
    if (new URL(route.request().url()).origin === address) return route.continue();
    errors.push('External request');
    return route.abort();
  });
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  await page.goto(address);
  await page.getByRole('button', { name: 'Edit photo or video' }).click();
  await page.getByRole('dialog', { name: 'Edit photo or video' }).waitFor();
  return page;
}

async function photo(page) {
  await page.getByLabel('Local file').evaluate(async (input) => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 180;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#00ff00';
    ctx.fillRect(0, 0, 320, 180);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve));
    const transfer = new DataTransfer();
    transfer.items.add(new File([blob], 'private-source.png', { type: 'image/png' }));
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

test('only an edited copy reaches the step, and redacted pixels are opaque in the delivered file', async (t) => {
  const page = await editor(t);
  await photo(page);
  await page.getByRole('button', { name: 'Redact', exact: true }).click();
  const box = await page.getByLabel('Media preview').boundingBox();
  await page.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.25);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.75, box.y + box.height * 0.75);
  await page.mouse.up();
  assert.equal(await page.evaluate(() => window.files.length), 0);
  await page.getByRole('button', { name: 'Attach image' }).click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  const result = await page.evaluate(async () => {
    const [file] = window.files;
    const image = await createImageBitmap(file);
    const ctx = new OffscreenCanvas(image.width, image.height).getContext('2d');
    ctx.drawImage(image, 0, 0);
    return {
      name: file.name,
      size: file.size,
      center: [...ctx.getImageData(160, 90, 1, 1).data],
      edge: [...ctx.getImageData(15, 10, 1, 1).data],
      submitted: !!window.submitted,
    };
  });
  assert.notEqual(result.name, 'private-source.png');
  assert.ok(result.size > 0 && result.size <= 120000);
  assert.deepEqual(result.center, [0, 0, 0, 255]);
  assert.deepEqual(result.edge, [0, 255, 0, 255]);
  assert.equal(result.submitted, false);
});

test('keyboard placement, crop, undo and redo produce a labeled, highlighted arrow in the copy', async (t) => {
  const page = await editor(t);
  await photo(page);
  const tool = (name) => page.getByRole('button', { name, exact: true });
  await tool('Arrow').click();
  await page.getByText('Place by coordinates').click();
  const place = async (name, a, b, c, d) => {
    await tool(name).click();
    const fields = page.getByRole('group', { name: 'Position in preview' }).getByRole('spinbutton');
    for (const [i, value] of [a, b, c, d].entries()) {
      if (value !== undefined) await fields.nth(i).fill(String(value));
    }
    await tool('Apply ' + name.toLowerCase()).click();
  };
  await place('Arrow', 20, 20, 60, 20);
  await place('Highlight', 30, 35, 70, 50);
  await tool('Label').click();
  await page.getByLabel('Label text').fill('Air inlet');
  await place('Label', 20, 60);
  await place('Crop', 10, 10, 90, 90);
  const width = () => page.getByLabel('Media preview').evaluate((c) => c.width);
  assert.equal(await width(), 256);
  await page.keyboard.press('Control+z');
  assert.equal(await width(), 320);
  await page.keyboard.press('Control+Shift+z');
  assert.equal(await width(), 256);
  await tool('Attach image').click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  const dimensions = await page.evaluate(async () => {
    const image = await createImageBitmap(window.files[0]);
    const ctx = new OffscreenCanvas(image.width, image.height).getContext('2d');
    ctx.drawImage(image, 0, 0);
    const changed = (x, y) => ctx.getImageData(x, y, 1, 1).data.slice(0, 3).join(',') !== '0,255,0';
    return [image.width, image.height, changed(90, 18), changed(128, 60), changed(40, 98)];
  });
  assert.deepEqual(dimensions, [256, 144, true, true, true]);
});

test('a detailed oversized image is flattened into a service-size copy', async (t) => {
  const page = await editor(t);
  await page.getByLabel('Local file').evaluate(async (input) => {
    const canvas = document.createElement('canvas');
    canvas.width = 1920;
    canvas.height = 1080;
    const ctx = canvas.getContext('2d');
    const pixels = ctx.createImageData(canvas.width, canvas.height);
    for (let i = 0; i < pixels.data.length; i += 4) {
      const value = ((i * 31) ^ (i >> 5) ^ (i >> 20)) % 256;
      pixels.data.set([value, 255 - value, value, 255], i);
    }
    ctx.putImageData(pixels, 0, 0);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.96));
    if (blob.size < 120_000) throw Error('Invalid test fixture');
    const transfer = new DataTransfer();
    transfer.items.add(new File([blob], 'large.jpg', { type: 'image/jpeg' }));
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.getByRole('button', { name: 'Attach image' }).click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  const [size, width, height] = await page.evaluate(async () => {
    const [file] = window.files;
    const image = await createImageBitmap(file);
    return [file.size, image.width, image.height];
  });
  assert.ok(size > 0 && size <= 120000 && width <= 1600 && height <= 1600);
  assert.ok(Math.abs(width / height - 16 / 9) < 0.01);
});

let fixture;
async function video(page) {
  if (!fixture)
    fixture = Buffer.from(
      await page.evaluate(async () => {
        const c = document.createElement('canvas');
        c.width = 320;
        c.height = 180;
        const ctx = c.getContext('2d');
        const stream = c.captureStream(15);
        const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' });
        const chunks = [];
        recorder.ondataavailable = (event) => chunks.push(event.data);
        const done = new Promise((resolve) => (recorder.onstop = resolve));
        recorder.start();
        const start = performance.now();
        while (performance.now() - start < 2200) {
          ctx.fillStyle = performance.now() - start < 1050 ? '#00ff00' : '#0000ff';
          ctx.fillRect(0, 0, c.width, c.height);
          ctx.fillStyle = '#fff';
          ctx.fillRect((performance.now() - start) / 10, 20, 15, 15);
          await new Promise((resolve) => setTimeout(resolve, 40));
        }
        recorder.stop();
        await done;
        stream.getTracks().forEach((track) => track.stop());
        return [...new Uint8Array(await new Blob(chunks).arrayBuffer())];
      }),
    );
  await page
    .getByLabel('Local file')
    .setInputFiles({ name: 'source.webm', mimeType: 'video/webm', buffer: fixture });
}

test('a local recording without a duration can be scrubbed to extract a marked frame', async (t) => {
  const page = await editor(t);
  await video(page);
  await page.getByRole('slider', { name: 'Frame time' }).press('End');
  await page.getByRole('button', { name: 'Redact' }).click();
  await page.getByText('Place by coordinates').click();
  await page.getByRole('button', { name: 'Apply redact' }).click();
  await page.getByRole('button', { name: 'Attach frame' }).click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  const [center, edge] = await page.evaluate(async () => {
    const image = await createImageBitmap(window.files[0]);
    const ctx = new OffscreenCanvas(320, 180).getContext('2d');
    ctx.drawImage(image, 0, 0);
    return [[...ctx.getImageData(160, 90, 1, 1).data], [...ctx.getImageData(10, 90, 1, 1).data]];
  });
  assert.deepEqual(center, [0, 0, 0, 255]);
  assert.ok(edge[2] > 230 && edge[1] < 20);
});

test('a trimmed silent clip is readable by the service and redacted throughout playback', async (t) => {
  const page = await editor(t);
  await video(page);
  await page.getByRole('button', { name: 'Redact' }).click();
  await page.getByText('Place by coordinates').click();
  await page.getByRole('button', { name: 'Apply redact' }).click();
  await page.getByLabel('Start (seconds)').fill('0.5');
  await page.getByLabel('End (seconds)').fill('1.8');
  await page.getByRole('button', { name: 'Attach silent clip' }).click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  const output = await page.evaluate(async () => {
    const [file] = window.files;
    const v = document.createElement('video');
    v.src = URL.createObjectURL(file);
    v.muted = true;
    await new Promise((resolve, reject) => {
      v.onloadeddata = resolve;
      v.onerror = reject;
    });
    const ctx = new OffscreenCanvas(320, 180).getContext('2d');
    const result = {
      duration: v.duration,
      type: file.type,
      size: file.size,
      bytes: [...new Uint8Array(await file.arrayBuffer())],
      frames: [],
    };
    for (const time of [0.1, 0.95]) {
      v.currentTime = time;
      await new Promise((resolve) => (v.onseeked = resolve));
      ctx.drawImage(v, 0, 0, 320, 180);
      result.frames.push([
        [...ctx.getImageData(160, 90, 1, 1).data],
        [...ctx.getImageData(10, 90, 1, 1).data],
      ]);
    }
    URL.revokeObjectURL(v.src);
    return result;
  });
  assert.equal(output.type, 'video/webm');
  assert.ok(output.size > 0 && output.size <= 8_388_608);
  assert.ok(Math.abs(output.duration - 1.3) < 0.01);
  const validator =
    process.env.SOP_VIDEO_VALIDATOR ??
    fileURLToPath(
      new URL('../../../../../python/book_builder/service/sop_video.py', import.meta.url),
    );
  const result = spawnSync(
    'python',
    [
      '-B',
      '-c',
      'import runpy,sys; check=runpy.run_path(sys.argv[1])["valid_clip"]; sys.exit(0 if check("video/webm",sys.stdin.buffer.read(),1300) else 1)',
      validator,
    ],
    { input: Buffer.from(output.bytes) },
  );
  assert.equal(result.status, 0, result.stderr?.toString());
  for (const [center] of output.frames) assert.ok(center.slice(0, 3).every((v) => v < 16));
  assert.ok(output.frames[0][1][1] > 220 && output.frames[1][1][2] > 220);
});

test('user-initiated screen recording stops before review and attaches only on request', async (t) => {
  const page = await editor(t);
  assert.equal(await page.evaluate(() => window.captures.length), 0);
  await page.getByRole('button', { name: 'Record screen' }).click();
  const stop = page.getByRole('button', { name: 'Stop recording' });
  await stop.waitFor();
  await page.waitForFunction(() => window.captures[0]?.track.readyState === 'live');
  await page.waitForTimeout(950);
  await stop.click();
  await page.getByRole('button', { name: 'Attach frame' }).waitFor();
  const result = await page.evaluate(() => {
    const [{ kind, options, track }] = window.captures;
    return [kind, options.audio, track.readyState, window.files.length];
  });
  assert.deepEqual(result, ['screen', false, 'ended', 0]);
  await page.getByRole('button', { name: 'Attach frame' }).click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.files.length), 1);
});

async function narratedTake(t) {
  const page = await editor(t);
  const button = (name) => page.getByRole('button', { name, exact: true });
  await page.evaluate(() => {
    if (!Object.hasOwn(navigator, 'mediaDevices') || !Array.isArray(window.voiceRequests))
      throw new Error('The synthetic media fixture is missing.');
    // The test signal goes only to the generated stream, never to the speakers.
    window.syntheticVoice = async () => {
      const audio = new AudioContext();
      const mic = audio.createMediaStreamDestination();
      const tone = audio.createOscillator();
      tone.connect(mic);
      tone.start();
      await audio.resume();
      window.voiceTrack = mic.stream.getAudioTracks()[0];
      window.closeVoice = () => {
        tone.stop();
        return audio.close();
      };
      return mic.stream;
    };
    const urls = new Map();
    window.mediaUrls = urls;
    const create = URL.createObjectURL.bind(URL);
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = (file) => {
      const url = create(file);
      urls.set(url, file);
      return url;
    };
    URL.revokeObjectURL = (url) => {
      urls.delete(url);
      revoke(url);
    };
  });
  const state = () =>
    page.evaluate(() => [
      window.captures.map(({ kind, options, track }) => [kind, options.audio, track.readyState]),
      window.voiceRequests,
      window.voiceTrack?.readyState ?? null,
      window.files.length,
      !!window.submitted,
    ]);
  assert.deepEqual(await state(), [[], [], null, 0, false]);
  await button('Narrate my screen').click();
  await page.getByText('Recording screen and microphone', { exact: true }).waitFor();
  const mic = [{ video: false, audio: true }];
  assert.deepEqual(await state(), [[['screen', false, 'live']], mic, 'live', 0, false]);
  const finish = async (action) => {
    await button(action).click();
    // Prove the application stopped both tracks before the fixture closes its audio graph.
    assert.deepEqual(await state(), [[['screen', false, 'ended']], mic, 'ended', 0, false]);
    await page.evaluate(() => window.closeVoice());
  };
  return { page, button, finish };
}

async function reviewNarratedTake(t) {
  const { page, button, finish } = await narratedTake(t);
  await page.getByText(/^[1-9]\d* \/ 59 seconds$/).waitFor();
  await finish('Stop recording');
  const review = page.getByLabel('Review recording with narration', { exact: true });
  // Wait for the real decoder to enable attachment without clicking the button.
  await button('Attach with narration').click({ trial: true });
  assert.deepEqual(
    await review.evaluate((video) => [
      video.paused,
      video.controls,
      video.autoplay,
      video.muted,
      video.videoWidth,
      video.videoHeight,
      video.duration > 0 && video.duration < 60,
      window.files.length,
    ]),
    [true, true, false, false, 320, 180, true, 0],
  );
  return { page, button, review };
}

test('a narrated screen take attaches only the reviewed file after confirmation', async (t) => {
  const { page, button, review } = await reviewNarratedTake(t);
  await review.evaluate((video) => {
    window.reviewedFile = window.mediaUrls.get(video.src);
  });
  await button('Attach with narration').click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  const result = await page.evaluate(async () => {
    const [file] = window.files;
    const decoder = new OfflineAudioContext(1, 1, 16000);
    const pcm = await decoder.decodeAudioData(await file.arrayBuffer());
    return {
      count: window.files.length,
      reviewed: file === window.reviewedFile,
      type: file.type,
      signal: pcm.getChannelData(0).some((sample) => Math.abs(sample) > 0.01),
      urls: window.mediaUrls.size,
      submitted: !!window.submitted,
    };
  });
  assert.deepEqual(result, {
    count: 1,
    reviewed: true,
    type: 'video/webm',
    signal: true,
    urls: 0,
    submitted: false,
  });
});

test('discarding a narrated take keeps the next screen recording silent', async (t) => {
  const { page, button, review } = await reviewNarratedTake(t);
  await button('Discard recording').click();
  await review.waitFor({ state: 'detached' });
  await button('Record screen').waitFor();
  assert.deepEqual(await page.evaluate(() => [window.mediaUrls.size, window.files.length]), [0, 0]);
  await button('Record screen').click();
  await page.getByText('Recording screen · No sound', { exact: true }).waitFor();
  await button('Cancel').click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  const result = await page.evaluate(() => [
    window.captures.map(({ kind, options, track }) => [kind, options.audio, track.readyState]),
    window.voiceRequests.length,
    window.files.length,
    !!window.submitted,
  ]);
  assert.deepEqual(result, [
    [
      ['screen', false, 'ended'],
      ['screen', false, 'ended'],
    ],
    1,
    0,
    false,
  ]);
});

test('cancelling live narration releases both tracks without keeping a file', async (t) => {
  const { page, button, finish } = await narratedTake(t);
  await finish('Cancel');
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  await button('Edit photo or video').click();
  await page.getByLabel('Local file', { exact: true }).waitFor();
  assert.deepEqual(
    await page.evaluate(() => [
      window.mediaUrls.size,
      window.files.length,
      window.voiceRequests.length,
    ]),
    [0, 0, 1],
  );
});

test('declining microphone permission ends display sharing and never starts a silent replacement', async (t) => {
  const page = await editor(t);
  const narrate = page.getByRole('button', { name: 'Narrate my screen' });
  assert.equal(await page.evaluate(() => window.voiceRequests.length), 0);
  await narrate.click();
  await page.getByRole('alert').filter({ hasText: 'Microphone unavailable' }).waitFor();
  const result = await page.evaluate(() => ({
    requests: window.voiceRequests,
    displays: window.captures.map(({ kind, options, track }) => [
      kind,
      options.audio,
      track.readyState,
    ]),
    files: window.files.length,
  }));
  assert.deepEqual(result, {
    requests: [{ video: false, audio: true }],
    displays: [['screen', false, 'ended']],
    files: 0,
  });
  await page.getByRole('button', { name: 'Record screen' }).click();
  await page.getByRole('button', { name: 'Stop recording' }).waitFor();
  await page.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(await page.evaluate(() => window.voiceRequests.length), 1);
  assert.equal(await page.evaluate(() => window.captures[1].track.readyState), 'ended');
});

test('losing edit access ends camera capture and drops all local work', async (t) => {
  const page = await editor(t);
  await page.getByRole('button', { name: 'Record camera' }).click();
  await page.getByRole('button', { name: 'Stop recording' }).waitFor();
  await page.evaluate(() => window.render(true));
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  const result = await page.evaluate(() => {
    const [{ kind, options, track }] = window.captures;
    return [kind, options.audio, track.readyState, window.files.length];
  });
  assert.deepEqual(result, ['camera', false, 'ended', 0]);
  await page.evaluate(() => window.render());
  await page.getByRole('button', { name: 'Edit photo or video' }).click();
  await page.getByLabel('Local file').waitFor();
});

test('closing during a permission prompt discards and stops a late stream', async (t) => {
  const page = await editor(t);
  await page.evaluate(() => (window.delayCapture = true));
  await page.getByRole('button', { name: 'Record camera' }).click();
  await page.waitForFunction(() => !!window.releaseCapture);
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  await page.evaluate(() => window.releaseCapture());
  await page.waitForFunction(() => window.captures[0].track.readyState === 'ended');
  assert.equal(await page.evaluate(() => window.files.length), 0);
  assert.equal(
    await page
      .getByRole('button', { name: 'Edit photo or video' })
      .evaluate((el) => el === document.activeElement),
    true,
  );
});

test('a rejected attachment retains the marked copy so the author can retry once', async (t) => {
  const page = await editor(t);
  await photo(page);
  await page.getByRole('button', { name: 'Redact' }).click();
  await page.getByText('Place by coordinates').click();
  await page.getByRole('button', { name: 'Apply redact' }).click();
  await page.evaluate(() => (window.failAttach = true));
  await page.getByRole('button', { name: 'Attach image' }).click();
  await page.getByText('Step temporarily unavailable.').waitFor();
  await page.evaluate(() => (window.failAttach = false));
  await page.getByRole('button', { name: 'Attach image' }).click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.files.length), 1);
});

test('the author can preview a muted selection with fixed masks and restart with a new source', async (t) => {
  const page = await editor(t);
  await video(page);
  await page.getByLabel('Start (seconds)').fill('1.3');
  await page.getByLabel('End (seconds)').fill('1.8');
  await page.getByRole('button', { name: 'Redact' }).click();
  await page.getByText('Place by coordinates').click();
  await page.getByRole('button', { name: 'Apply redact' }).click();
  await page.getByRole('button', { name: 'Play selection' }).click();
  await page.getByRole('button', { name: 'Pause preview' }).waitFor();
  await page.getByRole('button', { name: 'Play selection' }).waitFor();
  const [center, edge] = await page.getByLabel('Media preview').evaluate((canvas) => {
    const ctx = canvas.getContext('2d');
    return [[...ctx.getImageData(160, 90, 1, 1).data], [...ctx.getImageData(10, 90, 1, 1).data]];
  });
  assert.deepEqual(center, [0, 0, 0, 255]);
  assert.ok(edge[2] > 230 && edge[1] < 20);
  await page.getByRole('button', { name: 'Start over' }).click();
  await page.getByLabel('Local file').waitFor();
  assert.equal(await page.evaluate(() => window.files.length), 0);
});

test('a staged clip can restart on its own timeline, reject altered bytes, and yield one marked still', async (t) => {
  const page = await editor(t);
  await video(page);
  const control = (name) => page.getByRole('button', { name, exact: true });
  await control('Cancel').click();
  await page.evaluate(
    async (bytes) => {
      const file = new Blob([Uint8Array.from(bytes)], { type: 'video/webm' });
      const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
      const sha256 = Array.from(new Uint8Array(digest), (b) =>
        b.toString(16).padStart(2, '0'),
      ).join('');
      window.staged = {
        file,
        media: { sha256, mime: file.type, size: file.size, role: 'show', alt: 'Marked clip' },
      };
      window.render(false, { file, media: { ...window.staged.media, sha256: '0'.repeat(64) } });
    },
    [...fixture],
  );
  await control('Edit copy').click();
  await page.getByRole('alert').waitFor();
  assert.equal(await page.getByLabel('Media preview').count(), 0);
  await control('Cancel').click();
  await page.evaluate(() => window.render(false, window.staged));
  await control('Edit copy').click();
  const start = page.getByLabel('Start (seconds)');
  await start.fill('0.5');
  await control('Start over').click();
  await start.waitFor();
  assert.equal(Number(await start.inputValue()), 0);
  assert.equal(await page.getByLabel('Local file').count(), 0);
  await page.getByRole('slider', { name: 'Frame time' }).press('End');
  await control('Redact').click();
  await page.getByText('Place by coordinates').click();
  await control('Apply redact').click();
  await control('Replace with frame').click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  const output = await page.evaluate(async () => {
    const image = await createImageBitmap(window.files[0]);
    const ctx = new OffscreenCanvas(320, 180).getContext('2d');
    ctx.drawImage(image, 0, 0);
    return [
      window.files.length,
      [...ctx.getImageData(160, 90, 1, 1).data],
      ctx.getImageData(10, 90, 1, 1).data[2],
    ];
  });
  assert.equal(output[0], 1);
  assert.deepEqual(output[1], [0, 0, 0, 255]);
  assert.ok(output[2] > 230);
});

test('large media fits a narrow dialog and can be viewed at actual size for precise masking', async (t) => {
  const page = await editor(t);
  await page.setViewportSize({ width: 390, height: 720 });
  await page.getByLabel('Local file').evaluate(async (input) => {
    const canvas = document.createElement('canvas');
    canvas.width = 1800;
    canvas.height = 1100;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#227753';
    ctx.fillRect(0, 0, 1800, 1100);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve));
    const transfer = new DataTransfer();
    transfer.items.add(new File([blob], 'wide.png', { type: 'image/png' }));
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const dialog = page.getByRole('dialog');
  const preview = page.getByLabel('Media preview');
  await preview.waitFor();
  assert.ok((await preview.boundingBox()).width < 390);
  await page.getByRole('button', { name: 'Actual size' }).click({ timeout: 3500 });
  assert.equal((await preview.boundingBox()).width, 1600);
  assert.equal(await dialog.evaluate((d) => d.scrollWidth === d.clientWidth), true);
  await page.getByRole('button', { name: 'Fit preview' }).click();
  assert.ok((await preview.boundingBox()).width < 390);
});

test('a label added to the bottom right of a crop stays inside the delivered image', async (t) => {
  const page = await editor(t);
  await photo(page);
  await page.getByRole('button', { name: 'Crop', exact: true }).click();
  await page.getByText('Place by coordinates').click();
  await page.getByRole('button', { name: 'Apply crop' }).click();
  await page.getByRole('button', { name: 'Label', exact: true }).click();
  await page.getByLabel('Label text').fill('Pin');
  await page.getByLabel('Start across').fill('100');
  await page.getByLabel('Start down').fill('100');
  await page.getByRole('button', { name: 'Apply label' }).click();
  await page.getByRole('button', { name: 'Attach image' }).click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  const edge = await page.evaluate(async () => {
    const image = await createImageBitmap(window.files[0]);
    const ctx = new OffscreenCanvas(image.width, image.height).getContext('2d');
    ctx.drawImage(image, 0, 0);
    return [...ctx.getImageData(image.width - 2, image.height - 2, 1, 1).data];
  });
  assert.ok(edge[1] < 100, 'Expected the label backing to be inside the cropped corner');
});
