/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';

const source = readFileSync(new URL('../../src-tauri/windows-ipc.js', import.meta.url), 'utf8');
const invocationKey = 'synthetic-frame-key';
type Message = {
  cmd: string;
  callback: number;
  error: number;
  payload: unknown;
  options?: Record<string, unknown>;
};
const message = (cmd = 'sidecar_call'): Message => ({
  cmd,
  callback: 7,
  error: 8,
  payload: { method: 'companion_http', params: { body: 'quoted"\ncontent' } },
});

function harness(
  response = new Response('{}', {
    headers: { 'Content-Type': 'application/json', 'Tauri-Response': 'ok' },
  }),
) {
  const postMessage = vi.fn();
  const fetch = vi.fn().mockResolvedValue(response);
  const runCallback = vi.fn();
  const internals = {
    convertFileSrc: (cmd: string) => `http://ipc.localhost/${cmd}`,
    runCallback,
  } as {
    convertFileSrc: (cmd: string) => string;
    runCallback: typeof runCallback;
    postMessage: (value: Message) => void;
  };
  runInNewContext(source.replace('__INVOKE_KEY__', JSON.stringify(invocationKey)), {
    window: { ipc: { postMessage }, __TAURI_INTERNALS__: internals },
    fetch,
    Headers,
    Map,
    Uint8Array,
    ArrayBuffer,
    console: { warn: vi.fn() },
  });
  return { send: internals.postMessage, postMessage, fetch, runCallback };
}

it('dispatches sidecar calls without fetch and preserves native callback and frame identity', () => {
  const bridge = harness();
  const request = message();
  request.options = { customProtocolIpcBlocked: false, headers: { example: 'value' } };
  bridge.send(request);
  expect(bridge.fetch).not.toHaveBeenCalled();
  expect(bridge.postMessage).toHaveBeenCalledTimes(1);
  expect(JSON.parse(bridge.postMessage.mock.calls[0][0])).toEqual({
    ...request,
    options: { ...request.options, customProtocolIpcBlocked: true },
    __TAURI_INVOKE_KEY__: invocationKey,
  });
  expect(bridge.send.toString()).not.toContain(invocationKey);
});

it('preserves Tauri serialization of nested sidecar values', () => {
  const bridge = harness();
  bridge.send({
    ...message(),
    payload: {
      map: new Map([['part', 'A']]),
      bytes: new Uint8Array([0, 255]),
      buffer: new Uint8Array([2, 3]).buffer,
      custom: { __TAURI_TO_IPC_KEY__: () => ({ resource: 12 }) },
    },
  });
  expect(bridge.postMessage).toHaveBeenCalledTimes(1);
  expect(JSON.parse(bridge.postMessage.mock.calls[0][0]).payload).toEqual({
    map: { part: 'A' },
    bytes: [0, 255],
    buffer: [2, 3],
    custom: { resource: 12 },
  });
});

it.each(['restart_sidecar', 'plugin:dialog|open', 'plugin:__TAURI_CHANNEL__|fetch'])(
  'retains the default transport for %s',
  async (cmd) => {
    const bridge = harness();
    bridge.send(message(cmd));
    expect(bridge.postMessage).not.toHaveBeenCalled();
    expect(bridge.fetch).toHaveBeenCalledTimes(1);
    const [url, request] = bridge.fetch.mock.calls[0];
    expect(url).toBe(`http://ipc.localhost/${cmd}`);
    expect(request.headers.get('Tauri-Invoke-Key')).toBe(invocationKey);
    expect(request.headers.get('Tauri-Callback')).toBe('7');
    expect(request.headers.get('Tauri-Error')).toBe('8');
    await vi.waitFor(() => expect(bridge.runCallback).toHaveBeenCalledWith(7, {}));
  },
);

it('retains errors and fallback for other commands without retrying successful sidecar calls', async () => {
  const bridge = harness(
    new Response('denied', {
      headers: { 'Content-Type': 'text/plain', 'Tauri-Response': 'error' },
    }),
  );
  bridge.send(message('restart_sidecar'));
  await vi.waitFor(() => expect(bridge.runCallback).toHaveBeenCalledWith(8, 'denied'));
  bridge.fetch.mockRejectedValueOnce(new Error('Synthetic blocked custom protocol'));
  bridge.send(message('restart_sidecar'));
  await vi.waitFor(() => expect(bridge.postMessage).toHaveBeenCalledTimes(1));
  expect(JSON.parse(bridge.postMessage.mock.calls[0][0]).options.customProtocolIpcBlocked).toBe(
    true,
  );
  bridge.send(message());
  expect(bridge.postMessage).toHaveBeenCalledTimes(2);
  expect(bridge.fetch).toHaveBeenCalledTimes(2);
});
