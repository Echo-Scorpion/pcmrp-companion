// Follow the complete phone import path. The video, audio, people and model
// replies are synthetic. The decoder, browser controls and clips are real.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { expect } from '@playwright/test';
import { visit, start, button, text, check, fits } from './fixture.mjs';

async function choose(page, label, file) {
  const waiting = page.waitForEvent('filechooser');
  await button(page, label).click();
  await (await waiting).setFiles(file);
}

let source;
async function recording(page) {
  if (!source)
    source = Buffer.from(
      await page.evaluate(async () => {
        const canvas = document.createElement('canvas');
        canvas.width = 180;
        canvas.height = 320;
        const g = canvas.getContext('2d');
        const stream = canvas.captureStream(12);
        const context = new AudioContext();
        const synthetic = context.createMediaStreamDestination();
        const generator = context.createBufferSource();
        const input = context.createBuffer(1, context.sampleRate * 3, context.sampleRate);
        const samples = input.getChannelData(0);
        for (let i = 0; i < samples.length; i++) samples[i] = Math.sin(i / 17) * 0.06;
        generator.buffer = input;
        generator.connect(synthetic);
        stream.addTrack(synthetic.stream.getAudioTracks()[0]);
        // This isolated media destination never connects to speakers.
        await context.resume();
        const encoder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8,opus' });
        const chunks = [];
        encoder.ondataavailable = (ev) => chunks.push(ev.data);
        const ended = new Promise((resolve) => (encoder.onstop = resolve));
        encoder.start();
        generator.start();
        const begin = performance.now();
        while (performance.now() - begin < 2350) {
          const t = performance.now() - begin;
          g.fillStyle = t < 900 ? '#035cbb' : '#008844';
          g.fillRect(0, 0, 180, 320);
          g.fillStyle = 'white';
          g.fillRect(50, 15 + t / 20, 32, 10);
          await new Promise((resolve) => setTimeout(resolve, 42));
        }
        encoder.stop();
        await ended;
        stream.getTracks().forEach((track) => track.stop());
        await context.close();
        return [...new Uint8Array(await new Blob(chunks).arrayBuffer())];
      }),
    );
  await choose(page, 'Choose MP4 or WebM', {
    name: 'private.webm',
    mimeType: 'video/webm',
    buffer: source,
  });
  await expect(button(page, 'Draft from captions')).toBeEnabled();
}
const captions = 'Draft from captions';
const audio = 'Draft from recording audio';

async function model(page, mode = 'available') {
  await page.evaluate((initial) => {
    window.modelProbe = { mode: initial, created: 0, replies: 0, closed: 0 };
    const probe = window.modelProbe;
    Object.defineProperty(window, 'LanguageModel', {
      configurable: true,
      value: {
        availability: async (options) =>
          options.expectedInputs.some((input) => input.type === 'audio')
            ? probe.mode
            : 'unavailable',
        create: async () => {
          probe.created++;
          return {
            prompt: async ([message]) => {
              const track = message.content.find((item) => item.type === 'audio')?.value;
              if (
                !(track instanceof AudioBuffer) ||
                track.duration < 1.6 ||
                track.sampleRate !== 16000
              )
                throw Error('Decoded track missing');
              probe.replies++;
              return JSON.stringify({
                segments: [
                  { startMs: 100, endMs: 850, text: 'Fit TB-30.' },
                  { startMs: 900, endMs: 1600, text: 'Check 2 pins.' },
                ],
              });
            },
            destroy: () => {
              probe.closed++;
            },
          };
        },
      },
    });
  }, mode);
}

test('Staff procedure · correct a mismatched caption file before preparing steps with no audio model', async () => {
  await visit(async (page, state) => {
    await start(page, true);
    await model(page, 'downloadable');
    await recording(page);
    await expect(button(page, audio)).toHaveCount(0);
    const valid =
      'WEBVTT\n\n00:00.100 --> 00:00.800\nLine up clips.\n\n00:00.900 --> 00:01.600\nVerify 2 mm clearance.';
    const file = (vtt) => ({ name: 'private.vtt', mimeType: 'text/vtt', buffer: Buffer.from(vtt) });
    await choose(page, captions, file(valid.replace('01.600', '42.000')));
    await expect(page.getByRole('alert')).toContainText('ordered narration');
    await expect(page.getByText('Line up clips.', { exact: true })).toHaveCount(0);
    await choose(page, captions, file(valid));
    await expect(page.getByText('Verify 2 mm clearance.', { exact: true })).toBeVisible();
    await fits(page);
    await button(page, 'Use these steps for preview').click();
    await button(page, 'Add 2 steps to draft').click();
    await expect(text(page, 'Instruction')).toHaveValue('Line up clips.');
    await page.getByRole('combobox', { name: 'Step', exact: true }).selectOption('1');
    await expect(text(page, 'Instruction')).toHaveValue('Verify 2 mm clearance.');
    assert.equal(await page.evaluate(() => window.modelProbe.created), 0);
    assert.deepEqual(await page.evaluate(() => window.used), []);
    assert(!state.calls.some((call) => call.id));
  });
});

test('Staff procedure · read only recording audio on request, recheck the local model and review the words', async () => {
  await visit(async (page, state) => {
    await start(page, true);
    await model(page);
    await recording(page);
    await expect(button(page, audio)).toBeEnabled();
    assert.equal(await page.evaluate(() => window.modelProbe.created), 0);
    await page.evaluate(() => {
      window.modelProbe.mode = 'downloadable';
    });
    await button(page, audio).click();
    await expect(page.getByRole('alert')).toContainText('could not be transcribed');
    assert.equal(await page.evaluate(() => window.modelProbe.created), 0);
    await page.evaluate(() => {
      window.modelProbe.mode = 'available';
    });
    await button(page, audio).click();
    await expect(page.getByText('Check 2 pins.', { exact: true })).toBeVisible();
    assert.deepEqual(await page.evaluate(() => window.modelProbe), {
      mode: 'available',
      created: 1,
      replies: 1,
      closed: 1,
    });
    await button(page, 'Edit suggested step 2').click();
    await text(page, 'Edit suggested step 2').fill('Check both retaining pins.');
    await button(page, 'Use these steps for preview').click();
    await button(page, 'Add 2 steps to draft').click();
    await expect(text(page, 'Instruction')).toHaveValue('Fit TB-30.');
    await text(page, 'Expected result').fill('TB-30 seated.');
    await page.getByRole('combobox', { name: 'Step', exact: true }).selectOption('1');
    await expect(text(page, 'Instruction')).toHaveValue('Check both retaining pins.');
    await text(page, 'Expected result').fill('Two fitted pins.');
    await button(page, 'Review draft').click();
    await check(page, 'I checked these instructions and removed private details.').check();
    assert(!state.calls.some((call) => call.id));
    await button(page, 'Save draft for review').click();
    await expect(page.getByRole('heading', { name: 'Draft saved' })).toBeVisible();
    const sent = state.calls.find((call) => call.path === 'api/save-draft').body.content;
    assert.equal(sent.steps[1].instruction, 'Check both retaining pins.');
    assert(
      sent.steps.every(
        (step) => step.media.length === 1 && step.media[0].mime.startsWith('image/'),
      ),
    );
    assert(!state.calls.some((call) => JSON.stringify(call.body).includes('private.webm')));
    assert.deepEqual(await page.evaluate(() => window.used), []);
  });
});

test('Staff procedure · append checked dictation, import a gallery picture and stop an inline clip at the time limit', async () => {
  await visit(async (page, state) => {
    await start(page);
    await text(page, 'Step title').fill('Test fixture');
    await text(page, 'Instruction').fill('Hold the guide.');
    await text(page, 'Expected result').fill('Clearance confirmed.');
    await button(page, 'Dictate instruction').click();
    const dialog = page.getByRole('dialog', { name: 'Dictate instruction' });
    await expect(dialog).not.toContainText('Windows 11');
    await button(dialog, 'Start microphone').click();
    await button(dialog, 'Stop dictation').click();
    await expect(text(dialog, 'Words to add')).toHaveValue('Place blue pin. Check 5 mm clearance.');
    await button(dialog, 'Add to instruction').click();
    await expect(text(page, 'Instruction')).toHaveValue(
      'Hold the guide. Place blue pin. Check 5 mm clearance.',
    );
    const image = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 720;
      canvas.height = 360;
      const g = canvas.getContext('2d');
      g.fillStyle = '#014fa2';
      g.fillRect(0, 0, 720, 360);
      g.fillStyle = '#fcb800';
      g.fillRect(680, 310, 40, 50);
      return canvas.toDataURL().split(',')[1];
    });
    await choose(page, 'Choose photos', {
      name: 'private gallery.png',
      mimeType: 'image/png',
      buffer: Buffer.from(image, 'base64'),
    });
    await expect(text(page, 'Caption 1')).toHaveValue('');
    await text(page, 'Caption 1').fill('Yellow mark at the lower right');
    await expect(page.getByAltText('Yellow mark at the lower right')).toBeVisible();
    await button(page, 'Record video').click();
    await expect(button(page, 'Stop recording')).toBeVisible({ timeout: 15000 });
    // Let the actual browser clock and recorder stop unaided. No mock timer.
    const clip = page.locator('.mobile-file video');
    await expect(clip).toBeVisible({ timeout: 90000 });
    await text(page, 'Caption 2').fill('Moving fixture');
    const duration = await clip.evaluate(async (video) => {
      if (!video.muted || !video.playsInline || !video.controls)
        throw Error('Missing inline controls');
      await video.play();
      video.pause();
      return video.duration;
    });
    assert(duration >= 55 && duration < 60, 'Actual duration in seconds ' + duration);
    await fits(page);
    assert(!state.calls.some((call) => call.id));
    await button(page, 'Review draft').click();
    await check(page, 'I checked these instructions and removed private details.').check();
    await button(page, 'Save draft for review').click();
    await expect(page.getByRole('heading', { name: 'Draft saved' })).toBeVisible({
      timeout: 20000,
    });
    const saved = state.calls.find((call) => call.path === 'api/save-draft').body.content.steps;
    assert.equal(saved.length, 1);
    assert.equal(saved[0].media.length, 2);
    assert.equal(saved[0].media[1].duration_ms, Math.round(duration * 1000));
    assert.equal(saved[0].instruction, 'Hold the guide. Place blue pin. Check 5 mm clearance.');
    assert(!state.calls.some((call) => JSON.stringify(call.body).includes('private gallery.png')));
    assert.deepEqual(await page.evaluate(() => window.used), ['local', 'camera']);
  });
});
