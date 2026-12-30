import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { guidedManifest } from '../../../../companion-capture/guided/build.mjs';
import { actions, draftSteps, addAction } from '../../../../companion-capture/guided/actions.mjs';
import { validateSteps } from '../../../../companion-capture/format.mjs';
import { createGuide } from '../../../../companion-capture/guided/mode.mjs';

const code = (name, region) => actions.findIndex(([names]) => names.includes(name)) * 9 + region;

test('the base extension still has no permissions and the guided build has only three', () => {
  const plain = JSON.parse(
    readFileSync(new URL('../../../../companion-capture/manifest.json', import.meta.url)),
  );
  assert.equal(plain.permissions, undefined);
  const guided = guidedManifest();
  assert.deepEqual(guided.permissions, ['activeTab', 'scripting', 'tabCapture']);
  for (const key of [
    'host_permissions',
    'optional_host_permissions',
    'content_scripts',
    'externally_connectable',
  ])
    assert.equal(guided[key], undefined);
  assert.match(guided.content_security_policy.extension_pages, /connect-src 'none'/);
});

test('guided actions become editable plain instructions with successive non-overlapping times', () => {
  const events = [];
  assert.equal(addAction(events, code('Open', 0), 750), true);
  assert.equal(addAction(events, code('Open', 0), 800), false);
  assert.equal(addAction(events, code('Save', 2), 3250), true);
  const steps = draftSteps(events, 5000);
  validateSteps(steps, 5000);
  assert.deepEqual(
    steps.map(({ from, to }) => [from, to]),
    [
      [0, 2000],
      [2000, 5000],
    ],
  );
  assert.match(steps[0].caption, /Open.*upper left/);
  assert.match(steps[1].caption, /Save.*upper right/);
  assert.match(steps[1].caption, /Confirm/);
  assert.equal(Object.keys(steps[0]).sort().join(','), 'caption,from,title,to');
  assert.deepEqual(draftSteps([], 5000), []);
});

test('raw labels, unknown codes, invalid times, late clicks and excess actions cannot enter steps', () => {
  const events = [];
  for (const bad of ['Save', null, {}, { value: 'private' }, [0], 1.1, -1, 9 * actions.length, NaN])
    assert.equal(addAction(events, bad, 100), false);
  for (const bad of [Infinity, NaN, -1, '15', 1.1, 1200000])
    assert.equal(addAction(events, 0, bad), false);
  assert.equal(events.length, 0);
  for (let i = 0; i < 50; i++) addAction(events, code('Open', 3), 100 + i * 900);
  assert.equal(events.length, 40);
  assert.equal(draftSteps(events, 100).length, 0);
  assert.equal(draftSteps(events, 101).length, 1);
  assert.equal(draftSteps(events, 60000).length, 40);
});

function event() {
  const callbacks = new Set();
  return {
    addListener: (fn) => callbacks.add(fn),
    removeListener: (fn) => callbacks.delete(fn),
    emit: (...args) => {
      for (const fn of callbacks) fn(...args);
    },
  };
}

function fakeBrowser(t, documentId = 'practice') {
  const onConnect = event(),
    onUpdated = event();
  const port = {
    sender: { id: 'demo', frameId: 0, documentId: 'practice', tab: { id: 51 } },
    onDisconnect: event(),
    onMessage: event(),
    disconnect: t.mock.fn(),
    postMessage: t.mock.fn(),
  };
  const media = t.mock.fn(async () => ({ synthetic: true }));
  const source = t.mock.fn(async (options) => {
    assert.deepEqual(options, { targetTabId: 51 });
    return 'sample-id';
  });
  const api = {
    runtime: { id: 'demo', sendMessage: async () => 51, onConnect },
    tabs: { onUpdated, onRemoved: event(), onReplaced: event() },
    scripting: {
      executeScript: async (options) => {
        assert.deepEqual(options.target, { tabId: 51, frameIds: [0] });
        assert.equal(options.world, 'ISOLATED');
        port.name = options.args[0];
        const wrong = {
          ...port,
          sender: { ...port.sender, tab: { id: 52 } },
          disconnect: t.mock.fn(),
        };
        onConnect.emit(wrong);
        assert.equal(wrong.disconnect.mock.callCount(), 1);
        onConnect.emit(port);
        return [{ frameId: 0, documentId, result: true }];
      },
    },
    tabCapture: { getMediaStreamId: source },
  };
  for (const [key, value] of [
    ['chrome', api],
    ['navigator', { mediaDevices: { getUserMedia: media } }],
  ]) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    });
  }
  const discard = t.mock.fn(() => guide.reset());
  const guide = createGuide({
    discard,
    elapsed: () => 500,
    count: () => {},
    unavailable: () => {},
  });
  return { guide, port, media, source, onUpdated, discard };
}

test('one top frame, no clicks until Start, no notes after Stop or tab change', async (t) => {
  const { guide, port, media, onUpdated, discard } = fakeBrowser(t);
  await guide.acquire();
  const [options] = media.mock.calls[0].arguments;
  assert.equal(options.audio, false);
  assert.equal(options.video.mandatory.chromeMediaSource, 'tab');
  assert.equal(options.video.mandatory.chromeMediaSourceId, 'sample-id');
  port.onMessage.emit(code('Save', 1));
  assert.equal(guide.size(), 0);
  assert.ok(guide.begin());
  assert.equal(port.postMessage.mock.calls[0].arguments[0], 'begin');
  port.onMessage.emit({ text: 'untrusted' });
  assert.equal(guide.size(), 0);
  port.onMessage.emit(code('Save', 1));
  assert.equal(guide.size(), 1);
  onUpdated.emit(52, { status: 'loading' });
  assert.equal(discard.mock.callCount(), 0);
  onUpdated.emit(51, { status: 'loading' });
  assert.equal(discard.mock.callCount(), 1);
  assert.equal(port.disconnect.mock.callCount(), 1);
  port.onMessage.emit(code('Save', 1));
  assert.equal(guide.size(), 0);
  await assert.rejects(guide.acquire());
  assert.equal(media.mock.callCount(), 1);
});

test('a changed top document never receives a stream or microphone', async (t) => {
  const { guide, source, media } = fakeBrowser(t, 'other');
  await assert.rejects(guide.acquire());
  guide.reset();
  assert.throws(() => guide.microphone());
  assert.equal(source.mock.callCount(), 0);
  assert.equal(media.mock.callCount(), 0);
});
