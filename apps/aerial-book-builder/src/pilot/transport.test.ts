import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sidecarCall } from '../hooks/useSidecar';
import { changePolicy, downloadReport, readPolicy, subscribePolicy } from './client';
import { pilotFetch } from './transport';

vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const call = vi.mocked(sidecarCall);
const command = '00000000-0000-4000-8000-000000000001';
const streamId = '00000000-0000-4000-8000-000000000002';
const policy = { classification: 'PILOT_FAB', days: 16, revision: '2', cursor: '1' };
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}
const reply = (value: unknown, status = 200) => ({
  status,
  headers: { 'Content-Type': 'application/json' },
  bodyBase64: btoa(JSON.stringify(value)),
});

beforeEach(() => {
  call.mockReset();
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('Unexpected browser networking');
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('generated pilot client over centralized IPC', () => {
  it.each(['pilot-v1', 'pilot-v2'] as const)(
    'reads the %s contract without browser networking',
    async (contract) => {
      call.mockResolvedValue(reply({ contract, policy }));
      const result = await readPolicy({ headers: { 'X-PCMRP-Contract': contract } });
      expect(result.data?.policy).toEqual(policy);
      expect(call).toHaveBeenCalledExactlyOnceWith('pilot.http', {
        method: 'GET',
        path: '/policy',
        contract,
        commandId: '',
        cursor: '',
        contentType: '',
        body: '',
      });
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it('preserves the expected revision and command, including an explicit conflict', async () => {
    call.mockResolvedValue(reply({ contract: 'pilot-v2', policy, status: 'stale_revision' }, 409));
    const result = await changePolicy({
      headers: { 'X-PCMRP-Contract': 'pilot-v2', 'X-PCMRP-Command-Id': command },
      body: { days: 19, expected_revision: '1' },
    });
    expect(result.response?.status).toBe(409);
    expect(result.error).toMatchObject({ status: 'stale_revision', policy });
    expect(call).toHaveBeenCalledExactlyOnceWith('pilot.http', {
      method: 'POST',
      path: '/policy',
      contract: 'pilot-v2',
      commandId: command,
      cursor: '',
      contentType: 'application/json',
      body: '{"days":19,"expected_revision":"1"}',
    });
  });

  it('does not retry an ambiguous write or fall back to local domain work', async () => {
    call.mockRejectedValue(new Error('Response lost'));
    const result = await changePolicy({
      headers: { 'X-PCMRP-Contract': 'pilot-v2', 'X-PCMRP-Command-Id': command },
      body: { days: 16, expected_revision: '1' },
    });
    expect(result.error).toBeInstanceOf(Error);
    expect(call).toHaveBeenCalledTimes(1);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    'https://elsewhere.invalid/policy',
    'https://pcmrp-pilot.invalid/policy?actor=someone',
    'https://pcmrp-pilot.invalid/../../etc',
  ])('rejects caller destination/path selection: %s', async (url) => {
    await expect(pilotFetch(url)).rejects.toThrow('Unsupported pilot request');
    expect(call).not.toHaveBeenCalled();
  });

  it('rejects an actor header and oversized body before IPC', async () => {
    await expect(
      pilotFetch('https://pcmrp-pilot.invalid/policy', {
        headers: { 'X-Actor': 'Administrator' },
      }),
    ).rejects.toThrow('Unsupported pilot request');
    await expect(
      pilotFetch('https://pcmrp-pilot.invalid/policy', {
        method: 'POST',
        body: 'x'.repeat(4097),
        headers: { 'Content-Type': 'application/json' },
      }),
    ).rejects.toThrow('Invalid pilot request body');
    expect(call).not.toHaveBeenCalled();
  });

  it('retains exact artifact bytes and rejects an oversized artifact', async () => {
    call.mockResolvedValue({
      status: 200,
      headers: { 'Content-Type': 'application/pdf' },
      bodyBase64: btoa('%PDF\0\u00ff'),
    });
    const options = {
      headers: { 'X-PCMRP-Contract': 'pilot-v2' as const },
      path: { report_id: command },
      parseAs: 'blob' as const,
    };
    const result = await downloadReport(options);
    expect(Array.from(new Uint8Array(await (result.data as Blob).arrayBuffer()))).toEqual([
      37, 80, 68, 70, 0, 255,
    ]);
    call.mockResolvedValue({ status: 200, headers: {}, bodyBase64: 'A'.repeat(1398105) });
    expect((await downloadReport(options)).error).toBeInstanceOf(Error);
  });

  it('streams split frames incrementally and closes exactly once on cancellation', async () => {
    const frame = 'id: 1\nevent: policy_changed\ndata: {"cursor":"1","revision":"2"}\n\n';
    const chunks = [frame.slice(0, 20), frame.slice(20)];
    call.mockImplementation(async (method) => {
      if (method === 'pilot.stream.open') return { streamId };
      if (method === 'pilot.stream.read')
        return { bodyBase64: btoa(chunks.shift() ?? ''), done: chunks.length === 0 };
      return null;
    });
    const abort = new AbortController();
    const received: unknown[] = [];
    const result = await subscribePolicy({
      headers: { 'X-PCMRP-Contract': 'pilot-v2', 'Last-Event-ID': '0' },
      signal: abort.signal,
    });
    for await (const event of result.stream) {
      received.push(event);
      abort.abort();
    }
    expect(received).toEqual([{ cursor: '1', revision: '2' }]);
    expect(call.mock.calls.filter(([method]) => method === 'pilot.stream.close')).toEqual([
      ['pilot.stream.close', { streamId }],
    ]);
    expect(call.mock.calls[0]).toEqual([
      'pilot.stream.open',
      expect.objectContaining({ cursor: '0', path: '/events' }),
    ]);
  });

  it('closes a stream whose opening finishes after cancellation', async () => {
    const abort = new AbortController();
    call.mockImplementation(async (method) => {
      if (method === 'pilot.stream.open') {
        abort.abort();
        return { streamId };
      }
      return null;
    });
    await expect(
      pilotFetch('https://pcmrp-pilot.invalid/events', { signal: abort.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(call).toHaveBeenLastCalledWith('pilot.stream.close', { streamId });
  });

  it('does not automatically renew a refused stream', async () => {
    call.mockRejectedValue(new Error('Unauthorized'));
    const errors: unknown[] = [];
    const result = await subscribePolicy({
      headers: { 'X-PCMRP-Contract': 'pilot-v2' },
      onSseError: (error) => errors.push(error),
    });
    for await (const event of result.stream) expect.fail(`Unexpected event ${event}`);
    expect(errors).toHaveLength(1);
    expect(call).toHaveBeenCalledTimes(1);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(['break', 'return'])(
    'closes native streaming when the consumer exits with %s',
    async (exit) => {
      call.mockImplementation(async (method) => {
        if (method === 'pilot.stream.open') return { streamId };
        if (method === 'pilot.stream.read')
          return {
            bodyBase64: btoa(
              'id: 1\nevent: policy_changed\ndata: {"cursor":"1","revision":"2"}\n\n',
            ),
            done: false,
          };
        return null;
      });
      const result = await subscribePolicy({ headers: { 'X-PCMRP-Contract': 'pilot-v2' } });
      if (exit === 'break') {
        for await (const event of result.stream) {
          expect(event).toEqual({ cursor: '1', revision: '2' });
          break;
        }
      } else {
        expect((await result.stream.next()).done).toBe(false);
        await result.stream.return();
      }
      expect(call.mock.calls.filter(([method]) => method === 'pilot.stream.close')).toEqual([
        ['pilot.stream.close', { streamId }],
      ]);
    },
  );

  it.each([
    { cursor: 1, revision: '2' },
    { cursor: '01', revision: '2' },
    { cursor: '1', revision: '9223372036854775808' },
    { cursor: '1', revision: '2', actor: 'Administrator' },
    { policy: { ...policy, days: 1.5 } },
  ])('rejects malformed event data and closes its subscription: %j', async (payload) => {
    call.mockImplementation(async (method) => {
      if (method === 'pilot.stream.open') return { streamId };
      if (method === 'pilot.stream.read')
        return { bodyBase64: btoa(`data: ${JSON.stringify(payload)}\n\n`), done: false };
      return null;
    });
    const result = await subscribePolicy({ headers: { 'X-PCMRP-Contract': 'pilot-v2' } });
    await expect(result.stream.next()).rejects.toThrow('Invalid pilot event payload');
    expect(call).toHaveBeenLastCalledWith('pilot.stream.close', { streamId });
  });

  it.each(['return', 'throw'] as const)(
    'cancels a pending read before queued iterator %s',
    async (operation) => {
      let releaseRead!: (value: unknown) => void;
      const reading = deferred<void>();
      call.mockImplementation(async (method) => {
        if (method === 'pilot.stream.open') return { streamId };
        if (method === 'pilot.stream.read') {
          reading.resolve();
          return new Promise((resolve) => {
            releaseRead = resolve;
          });
        }
        if (method === 'pilot.stream.close') releaseRead({ bodyBase64: '', done: true });
        return null;
      });
      const result = await subscribePolicy({ headers: { 'X-PCMRP-Contract': 'pilot-v2' } });
      const next = result.stream.next();
      await reading.promise;
      const stopped =
        operation === 'return'
          ? result.stream.return()
          : result.stream.throw(new Error('Caller stopped'));
      expect(call).toHaveBeenLastCalledWith('pilot.stream.close', { streamId });
      await next;
      if (operation === 'throw') await expect(stopped).rejects.toThrow('Caller stopped');
      else expect((await stopped).done).toBe(true);
    },
  );

  it('closes a late native opening when return interrupts pending next', async () => {
    const opening = deferred<unknown>();
    const entered = deferred<void>();
    call.mockImplementation(async (method) => {
      if (method === 'pilot.stream.open') {
        entered.resolve();
        return opening.promise;
      }
      return null;
    });
    const result = await subscribePolicy({ headers: { 'X-PCMRP-Contract': 'pilot-v2' } });
    const next = result.stream.next();
    await entered.promise;
    const stopped = result.stream.return();
    opening.resolve({ streamId });
    await next;
    await stopped;
    expect(call.mock.calls.filter(([method]) => method === 'pilot.stream.read')).toHaveLength(0);
    expect(call).toHaveBeenLastCalledWith('pilot.stream.close', { streamId });
  });
});
