// The generated extension assets run against a synthetic HTTPS origin in an
// offline temporary Chromium profile. Mock only Chrome's tab grant, messaging
// boundary and media devices. Never open the real desktop or system chooser.
import assert from 'node:assert/strict';
import { expect } from '@playwright/test';
import { join } from 'node:path';

const origin = 'https://guided-capture.test';
const button = (page, name) => page.getByRole('button', { name, exact: true });

function platform() {
  if (location.origin !== 'https://guided-capture.test') return;
  const signal = () => {
    const listeners = new Set();
    return {
      addListener: (fn) => listeners.add(fn),
      removeListener: (fn) => listeners.delete(fn),
      fire: (...args) => {
        for (const fn of listeners) fn(...args);
      },
    };
  };
  const log = (window.fixture = { notes: [], video: 0, voice: 0 });
  const onConnect = signal();
  const tabs = { onUpdated: signal(), onRemoved: signal(), onReplaced: signal() };
  Object.assign(window.chrome, {
    tabs,
    runtime: {
      id: 'practice',
      onConnect,
      sendMessage: async (message) => (message === 'guided-source' ? 77 : null),
      connect: ({ name }) => {
        const local = signal(),
          remote = signal(),
          closed = signal();
        let done = false;
        const disconnect = () => {
          if (!done) {
            done = true;
            closed.fire();
          }
        };
        onConnect.fire({
          name,
          sender: { id: 'practice', frameId: 0, documentId: 'doc1', tab: { id: 77 } },
          onMessage: local,
          postMessage: remote.fire,
          onDisconnect: closed,
          disconnect,
        });
        return {
          onMessage: remote,
          postMessage: (value) => {
            log.notes.push(value);
            local.fire(value);
          },
          onDisconnect: closed,
          disconnect,
        };
      },
    },
    scripting: {
      executeScript: async ({ target, world, func, args }) => {
        if (target.tabId !== 77 || target.frameIds.join() !== '0' || world !== 'ISOLATED')
          throw Error('wrong frame');
        return [{ frameId: 0, documentId: 'doc1', result: func(...args) }];
      },
    },
    tabCapture: {
      getMediaStreamId: async ({ targetTabId }) => (targetTabId === 77 ? 'synthetic' : null),
    },
  });
  const devices = {
    async getUserMedia(options) {
      if (options.audio) {
        log.voice++;
        if (log.voice === 1) throw Error('Synthetic microphone refusal');
        if (options.video !== false) throw Error('Unexpected camera');
        const source = (log.audio = new AudioContext());
        await source.resume();
        const output = source.createMediaStreamDestination();
        const tone = new OscillatorNode(source);
        tone.connect(output);
        tone.start();
        log.mic = output.stream.getAudioTracks()[0];
        return output.stream;
      }
      if (
        options.video.mandatory.chromeMediaSourceId !== 'synthetic' ||
        options.video.mandatory.chromeMediaSource !== 'tab'
      )
        throw Error('wrong tab');
      log.video++;
      const canvas = document.createElement('canvas');
      canvas.width = 320;
      canvas.height = 180;
      const ctx = canvas.getContext('2d');
      let n = 0;
      const draw = () => {
        ctx.fillStyle = log.changed ? '#087755' : '#2255bb';
        ctx.fillRect(0, 0, 320, 180);
        ctx.fillStyle = 'white';
        ctx.fillText('Sample ' + ++n, 130, 98);
      };
      draw();
      const timer = setInterval(() => {
        if (track.readyState === 'ended') clearInterval(timer);
        else draw();
      }, 65);
      const stream = canvas.captureStream(15);
      const [track] = stream.getVideoTracks();
      log.track = track;
      return stream;
    },
  };
  Object.defineProperty(navigator, 'mediaDevices', { value: devices });
  log.safe = navigator.mediaDevices === devices;
}

export async function guidedRecording(context, folder, problems) {
  const page = await context.newPage();
  page.on('pageerror', (error) => problems.push(error.message));
  const allowed = new Set([
    'record.html',
    'record.css',
    'record.mjs',
    'mode.mjs',
    'session.mjs',
    'limits.mjs',
    'format.mjs',
    'guided/mode.mjs',
    'guided/observe.mjs',
    'guided/actions.mjs',
  ]);
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    const file = url.pathname.slice(1);
    if (url.origin !== origin || !allowed.has(file)) return route.abort();
    return route.fulfill({
      path: join(folder, file),
      contentType: file.endsWith('.mjs')
        ? 'text/javascript'
        : file.endsWith('.css')
          ? 'text/css'
          : 'text/html',
    });
  });
  await page.addInitScript(platform);
  await page.goto(origin + '/record.html');
  assert.equal(await page.evaluate(() => window.fixture?.safe), true);
  await page.evaluate(() => {
    // In the fixture only, the recorder and synthetic practice page share a
    // document. Exclude the recorder controls from its own synthetic observer.
    document.querySelector('main').setAttribute('data-private', '');
    const aside = document.createElement('aside');
    aside.innerHTML =
      '<button aria-label="Open">Sample</button><button aria-label="Save">Sample</button>' +
      '<input aria-label="Private input"><form><button type="button" aria-label="Edit">Edit</button></form>' +
      '<button aria-label="Private sample 427">Something</button>';
    document.body.prepend(aside);
  });
  const consent = page.getByLabel(/using sample records/);
  const preview = button(page, 'Preview practice tab');
  await expect(preview).toBeDisabled();
  assert.equal(await page.evaluate(() => window.fixture.video), 0);
  await consent.check();
  await preview.click();
  await expect(button(page, 'Start recording')).toBeEnabled();
  await button(page, 'Open').click();
  assert.deepEqual(await page.evaluate(() => window.fixture.notes), []);
  await page.getByLabel(/Include microphone narration/).check();
  await button(page, 'Allow microphone and start recording').click();
  await expect(page.getByRole('alert')).toContainText('Microphone unavailable');
  assert.equal(await page.evaluate(() => window.fixture.track.readyState), 'ended');
  await consent.check();
  await preview.click();
  await expect(page.getByLabel(/Include microphone narration/)).not.toBeChecked();
  await page.getByLabel(/Include microphone narration/).check();
  await button(page, 'Allow microphone and start recording').click();
  await expect(page.locator('#state')).toContainText('Microphone on');
  await page.getByLabel('Private input').fill('Private sample 427');
  await button(page, 'Edit').click();
  await page.evaluate(() => document.querySelector('[aria-label="Open"]').click());
  assert.deepEqual(await page.evaluate(() => window.fixture.notes), []);
  await button(page, 'Open').click();
  await expect(page.locator('#count')).toHaveText('1 / 40 actions');
  await expect(page.locator('#time')).toHaveText(/^0:0[1-9]/);
  await page.evaluate(() => {
    window.fixture.changed = true;
  });
  await button(page, 'Save').click();
  await expect(page.locator('#count')).toHaveText('2 / 40 actions');
  await expect(page.locator('#time')).toHaveText(/^0:0[2-9]/);
  await button(page, 'Private sample 427').click();
  await expect(page.locator('#time')).toHaveText(/^0:0[3-9]/);
  await button(page, 'Stop recording').click();
  await expect(page.locator('article')).toHaveCount(3);
  assert.deepEqual(
    await page.evaluate(() => [
      window.fixture.voice,
      window.fixture.track.readyState,
      window.fixture.mic.readyState,
    ]),
    [2, 'ended', 'ended'],
  );
  assert.ok((await page.evaluate(() => window.fixture.notes)).every(Number.isSafeInteger));
  const notes = await page
    .locator('article textarea')
    .evaluateAll((rows) => rows.map((row) => row.value));
  assert.match(notes[0], /^Select Open/);
  assert.match(notes[1], /^Select Save/);
  assert.match(notes[2], /^Select the button/);
  assert.doesNotMatch(JSON.stringify(notes), /Private|427/);
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    button(page, 'Save for Companion').click(),
  ]);
  await button(page, 'Discard recording').click();
  await consent.check();
  await preview.click();
  await button(page, 'Start recording').click();
  await page.evaluate(() => {
    const input = document.createElement('input');
    input.type = 'password';
    document.body.append(input);
  });
  await expect(page.getByRole('alert')).toContainText('discarded');
  await expect(button(page, 'Save for Companion')).toBeHidden();
  assert.equal(await page.evaluate(() => window.fixture.track.readyState), 'ended');
  return { path: await file.path(), notes };
}
