import { afterEach, expect, it, vi } from 'vitest';
import { gzipSync } from 'node:zlib';
import { verifiedBytes, openPhoneVoice, phoneVoiceChannel } from './phoneVoice';

afterEach(() => vi.unstubAllGlobals());

const digest = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const binary = (value: string) => new Response(new Uint8Array(gzipSync(value)));
const signal = () => new AbortController().signal;

it('still terminates the ready worker when its original dialog closes after one take', async () => {
  vi.stubGlobal('document', { hidden: false });
  const scope = new AbortController();
  const worker = { terminate: vi.fn(), postMessage: vi.fn() } as unknown as Worker;
  const link = phoneVoiceChannel(worker, scope.signal);
  const loading = link.send({ action: 'prepare' }, [], 'ready', scope.signal);
  worker.onmessage!(new MessageEvent('message', { data: { state: 'ready' } }));
  await loading;
  const take = link.send({ action: 'transcribe' }, [], 'words', signal());
  worker.onmessage!(
    new MessageEvent('message', { data: { state: 'words', text: 'Check the part.' } }),
  );
  expect(await take).toBe('Check the part.');
  expect(worker.terminate).not.toHaveBeenCalled();
  scope.abort();
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(link.valid()).toBe(false);
  link.close();
  expect(worker.terminate).toHaveBeenCalledOnce();
});

it('verifies the expanded model bytes, fails on truncation and refuses oversized expansion', async () => {
  const bytes = await verifiedBytes(binary('abc'), 3, digest, signal());
  expect(new TextDecoder().decode(bytes)).toBe('abc');
  for (const bad of [
    binary('ab'),
    binary('abd'),
    binary('abcd'),
    new Response('abc'),
    new Response(null, { status: 404 }),
  ])
    await expect(verifiedBytes(bad, 3, digest, signal())).rejects.toThrow();
  const stop = new AbortController();
  stop.abort();
  await expect(verifiedBytes(binary('abc'), 3, digest, stop.signal)).rejects.toThrow();
});

it('cannot fetch the phone model outside the private capture page, on cancellation or for a different language', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  vi.stubGlobal('location', { pathname: '/posted/', origin: 'https://example.invalid' });
  vi.stubGlobal('isSecureContext', true);
  await expect(openPhoneVoice('en', signal())).rejects.toThrow();
  vi.stubGlobal('location', { pathname: '/capture/', origin: 'https://example.invalid' });
  for (const language of ['ja', 'fr', 'en/secret', ''])
    await expect(openPhoneVoice(language, signal())).rejects.toThrow();
  const stop = new AbortController();
  stop.abort();
  await expect(openPhoneVoice('en', stop.signal)).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
});
