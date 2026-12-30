// Detached phone-width fixture. No camera, microphone, network or account.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';

const root = new URL('../../../../tmp/capture-web/', import.meta.url);
const origin = 'https://staff.example';
const base = origin + '/capture/';
const context = {
  actor_sid: 'S-1-5-21-2-3-4-1020',
  instance_id: 'b8125ad4-eb27-4c00-8fbb-a787d25ab601',
};
const envelope = { contract: 'companion-v1', context };
export const reviewer = 'S-1-5-21-2-3-4-1021';
export const button = (page, name) => page.getByRole('button', { name, exact: true });
export const text = (page, name) => page.getByRole('textbox', { name, exact: true });
export const check = (page, name) => page.getByRole('checkbox', { name, exact: true });

function fakeDevices() {
  window.used = [];
  window.tracks = [];
  window.away = false;
  Object.defineProperty(document, 'hidden', { get: () => window.away });
  Object.defineProperty(navigator, 'mediaDevices', {
    value: {
      async getUserMedia(constraints) {
        if (!constraints.video || constraints.audio !== false)
          throw Error('camera-only input expected');
        window.used.push('camera');
        const canvas = document.createElement('canvas');
        canvas.width = 180;
        canvas.height = 320;
        const ctx = canvas.getContext('2d');
        const stream = canvas.captureStream(20);
        const [track] = stream.getVideoTracks();
        window.tracks.push(track);
        let n = 0;
        function paint() {
          if (track.readyState !== 'live') return;
          ctx.fillStyle = '#3485cc';
          ctx.fillRect(0, 0, 180, 320);
          ctx.fillStyle = '#fff';
          ctx.fillRect(15, n++ % 120, 80, 14);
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
      return options.processLocally ? 'available' : 'unavailable';
    }
    start() {
      if (!this.processLocally) throw Error('local recognition required');
      window.used.push('local');
      this.onstart();
      this.first = { isFinal: true, 0: { transcript: 'Place blue pin.' } };
      this.timer = setTimeout(() => this.onresult?.({ results: [this.first] }), 450);
    }
    stop() {
      clearTimeout(this.timer);
      this.onresult?.({
        results: [this.first, { isFinal: true, 0: { transcript: 'Check 5 mm clearance.' } }],
      });
      this.onend?.();
    }
    abort() {
      clearTimeout(this.timer);
    }
  };
}

// Exercise Chromium's real constraints, capture tracks, encoder and permission checks.
// Never ask a workstation device for frames or audio, even if a launch flag regresses.
function virtualVideoOnly() {
  window.used = [];
  window.tracks = [];
  const devices = navigator.mediaDevices;
  const capture = devices.getUserMedia.bind(devices);
  devices.getUserMedia = async (constraints) => {
    const cameras = (await devices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
    if (
      !constraints?.video ||
      constraints.audio !== false ||
      cameras.length !== 1 ||
      (cameras[0].label && !/^fake_device_\d+$/i.test(cameras[0].label))
    )
      throw Error('Only the Chromium virtual camera may be used by this check.');
    // Chromium can hide the label until the first permitted capture.
    const stream = await capture(constraints);
    if (
      stream.getTracks().length !== 1 ||
      !/^fake_device_\d+$/i.test(stream.getVideoTracks()[0]?.label)
    ) {
      stream.getTracks().forEach((track) => track.stop());
      throw Error('Expected exactly one synthetic video track.');
    }
    window.used.push('camera');
    window.tracks.push(...stream.getTracks());
    return stream;
  };
}

export async function visit(
  task,
  fragment = '#procedure',
  { virtualCamera = false, editTicket } = {},
) {
  const browser = await chromium.launch({
    ...(virtualCamera ? { channel: 'chromium' } : {}),
    args: [
      '--use-fake-device-for-media-stream',
      ...(virtualCamera ? ['--use-fake-ui-for-media-stream'] : []),
      '--mute-audio',
      '--disable-background-networking',
      '--host-resolver-rules=MAP * ~NOTFOUND',
    ],
  });
  try {
    if (virtualCamera) {
      const session = await browser.newBrowserCDPSession();
      const launch = await session.send('Browser.getBrowserCommandLine');
      await session.detach();
      assert(launch.arguments.includes('--use-fake-device-for-media-stream'));
    }
    const page = await browser.newPage({
      viewport: { width: 360, height: 770 },
      hasTouch: true,
      isMobile: true,
      locale: 'en-US',
      serviceWorkers: 'block',
      offline: true,
      permissions: virtualCamera ? ['camera'] : [],
    });
    page.setDefaultTimeout(15000);
    const state = { calls: [], errors: [], blocked: false, lost: false, occupied: false };
    const csp = (await readFile(new URL('web.config', root), 'utf8')).match(
      /Content-Security-Policy" value="([^"]+)"/,
    )[1];
    page.on('pageerror', (error) => state.errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error' && /security policy|uncaught/i.test(message.text()))
        state.errors.push(message.text());
    });
    await page.addInitScript(virtualCamera ? virtualVideoOnly : fakeDevices);
    await page.route('**/*', async (route) => {
      const request = route.request();
      const url = request.url();
      if (!url.startsWith(base) || url.includes('?') || url.includes('#')) {
        state.errors.push('Unexpected URL');
        return route.abort();
      }
      const path = url.slice(base.length);
      if (!path || /^assets\/[\w.-]+\.(js|css)$/.test(path))
        return route.fulfill({
          path: fileURLToPath(new URL(path || 'index.html', root)),
          headers: {
            'content-security-policy': csp,
            'cache-control': 'no-store',
            'referrer-policy': 'same-origin',
          },
        });
      if (
        ![
          'api/session',
          'api/draft-route',
          'api/draft-media',
          'api/save-draft',
          ...(editTicket ? ['api/check', 'api/edit-source'] : []),
        ].includes(path)
      ) {
        state.errors.push(path);
        return route.abort();
      }
      const headers = await request.allHeaders();
      const body = request.postDataJSON();
      const id = headers['x-pcmrp-command-id'];
      state.calls.push({ path, body, id });
      // Fulfilled routes stop before Chromium appends its network metadata.
      // IIS CapturePolicy separately requires Sec-Fetch-Site on the wire.
      if (headers.origin !== origin || headers.referer !== base || request.frame().url() !== base)
        state.errors.push('Unexpected staff page or origin');
      if ('sec-fetch-site' in headers && headers['sec-fetch-site'] !== 'same-origin')
        state.errors.push('Cross-origin browser request');
      if (headers['x-pcmrp-contract'] !== 'companion-v1' || request.method() !== 'POST')
        state.errors.push('Unexpected signed contract');
      const paired =
        editTicket && path !== 'api/session' && (path !== 'api/draft-route' || body.scope);
      if (headers['x-companion-session'] || body.ticket !== (paired ? editTicket : undefined))
        state.errors.push('Unexpected session or pairing authority');
      if (state.blocked) return route.fulfill({ status: 403, json: { error: 'forbidden' } });
      if (path === 'api/session') return route.fulfill({ json: envelope });
      if (path === 'api/check')
        return route.fulfill({
          json: {
            ...envelope,
            edit_revision: true,
            state: 'waiting',
            expires_at: '2026-12-28T00:00:00Z',
            remaining_seconds: 845,
            code: '7FE5',
            language: 'en',
            step: null,
            max_bytes: 0,
            word_space: 0,
            spaces: 1,
          },
        });
      if (path === 'api/edit-source') {
        if (id) state.errors.push('Unexpected command ID on read');
        if (!state.desktop) return route.fulfill({ status: 403, json: { error: 'forbidden' } });
        const { content, bytes } = state.desktop;
        const source = { ...envelope, expected_revision: '7', expected_status: 'approved' };
        if (!body.sha256)
          return route.fulfill({ json: { ...source, content, approvers: [reviewer] } });
        const { part, sha256 } = body;
        const data = bytes.subarray(part * 180000, (part + 1) * 180000).toString('base64');
        return route.fulfill({
          json: { ...source, piece: { part, sha256, data, size: bytes.length } },
        });
      }
      if (path === 'api/draft-route') {
        if (state.occupied && body.scope)
          return route.fulfill({ status: 409, json: { error: 'stale_lean' } });
        const plan = {
          ...(paired && { authors: [context.actor_sid] }),
          rules: ['Peer signoff'],
          independent: true,
          required: [reviewer],
          unavailable: [],
        };
        return route.fulfill({
          json: {
            ...envelope,
            sites: ['Assembly'],
            people: [{ sid: reviewer, name: 'Demo reviewer' }],
            route: body.scope ? plan : null,
          },
        });
      }
      if (!id) state.errors.push('Missing command ID');
      if (path === 'api/draft-media')
        return route.fulfill({
          json: {
            ...envelope,
            reference: body.sha256,
            revision: String(body.part + 1),
            outcome: 'saved',
          },
        });
      if (state.lost) {
        state.lost = false;
        return route.abort('failed');
      }
      return route.fulfill({
        json: {
          ...envelope,
          reference: body.content.procedure_id,
          revision: editTicket ? '8' : '1',
          outcome: 'draft',
        },
      });
    });
    await page.goto(base + fragment);
    await expect(page).toHaveURL(base);
    await task(page, state);
    assert.deepEqual(state.errors, []);
    assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
    assert(await page.evaluate(() => window.tracks.every((track) => track.readyState === 'ended')));
  } finally {
    await browser.close();
  }
}
export async function start(page, video = false) {
  await button(page, 'Check access and begin').click();
  await text(page, 'Procedure title').fill('Inspect guide');
  await text(page, 'New reference').fill('wi-33');
  await text(page, 'Workstation').fill('Fixture');
  await text(page, 'Subfolder').fill('Bench');
  await text(page, 'Tags, separated by commas').fill('Line, Inspection');
  await button(page, video ? 'Steps from video' : 'Add first step').click();
}
export async function visibility(page, hidden) {
  await page.evaluate((value) => {
    window.away = value;
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
}
export async function fits(page) {
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
}
