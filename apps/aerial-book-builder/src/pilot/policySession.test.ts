import { beforeEach, expect, it, vi } from 'vitest';
import { sidecarCall } from '../hooks/useSidecar';
import { PolicySession } from './policySession';
import { MemoryStorage } from './testFixtures';

vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const call = vi.mocked(sidecarCall);
const instance = '11111111-1111-4111-8111-111111111111';
const context = { instance_id: instance, actor_sid: 'S-1-5-21-1-2-3-1001' };
const policy = (days = 15, revision = '1', cursor = '0') => ({
  classification: 'PILOT_FAB',
  days,
  revision,
  cursor,
});
const reply = (value: unknown, status = 200) => ({
  status,
  headers: { 'Content-Type': 'application/json' },
  bodyBase64: btoa(JSON.stringify(value)),
});
const read = (days = 15, revision = '1', cursor = '0') =>
  reply({ contract: 'pilot-v2', context, policy: policy(days, revision, cursor) });

beforeEach(() => {
  call.mockReset();
});

it('keeps cached reads labelled offline and never sends an offline edit', async () => {
  const storage = new MemoryStorage();
  call.mockResolvedValue(read());
  const first = new PolicySession(instance, storage);
  expect(await first.refresh()).toBe(true);
  const restarted = new PolicySession(instance, storage);
  expect(restarted.getSnapshot()).toMatchObject({ online: false, policy: policy() });
  call.mockClear();
  await restarted.change(16, '1');
  expect(call).not.toHaveBeenCalled();
});

it('retains a lost response and replays the exact command only on explicit retry', async () => {
  const storage = new MemoryStorage();
  const session = new PolicySession(instance, storage);
  call.mockResolvedValueOnce(read()).mockRejectedValueOnce(new Error('Response lost'));
  await session.refresh();
  await session.change(16, '1');
  const original = call.mock.calls[1][1]!;
  const command = session.getSnapshot().pending[0];
  expect(command.body).toEqual({ days: 16, expected_revision: '1', expected_context: context });
  expect(session.getSnapshot().online).toBe(false);
  expect(call).toHaveBeenCalledTimes(2);
  const restarted = new PolicySession(instance, storage);
  call.mockResolvedValueOnce(read(16, '2', '1')).mockResolvedValueOnce(
    reply({
      contract: 'pilot-v2',
      context,
      status: 'applied',
      policy: policy(16, '2', '1'),
    }),
  );
  await restarted.refresh();
  expect(call).toHaveBeenCalledTimes(3); // Refresh never replays writes.
  await restarted.retry(command.id);
  expect(call.mock.calls[3]).toEqual(['pilot.http', original]);
  expect(restarted.getSnapshot().pending).toHaveLength(0);
  expect(new PolicySession(instance, storage).getSnapshot().pending).toHaveLength(0);
});

it('does not roll back a newer read when an old command outcome is replayed', async () => {
  const storage = new MemoryStorage();
  const session = new PolicySession(instance, storage);
  call.mockResolvedValueOnce(read()).mockRejectedValueOnce(new Error('Response lost'));
  await session.refresh();
  await session.change(16, '1');
  const id = session.getSnapshot().pending[0].id;
  call.mockResolvedValueOnce(read(20, '4', '3')).mockResolvedValueOnce(
    reply({
      contract: 'pilot-v2',
      context,
      status: 'applied',
      policy: policy(16, '2', '1'),
    }),
  );
  await session.refresh();
  await session.retry(id);
  expect(session.getSnapshot().policy).toEqual(policy(20, '4', '3'));
});

it('keeps two instances unconfirmed commands separate on the same device', async () => {
  const storage = new MemoryStorage();
  const a = new PolicySession(instance, storage);
  const b = new PolicySession(instance, storage);
  call.mockResolvedValue(read());
  await a.refresh();
  await b.refresh();
  call.mockRejectedValue(new Error('Response lost'));
  await a.change(16, '1');
  await b.change(19, '1');
  const recovered = new PolicySession(instance, storage).getSnapshot().pending;
  expect(new Set(recovered.map((item) => item.id)).size).toBe(2);
  expect(recovered.map((item) => item.body.days).sort()).toEqual([16, 19]);
});

it('stops before a write if the command cannot be retained', async () => {
  const storage = new MemoryStorage();
  const session = new PolicySession(instance, storage);
  call.mockResolvedValue(read());
  await session.refresh();
  vi.spyOn(storage, 'setItem').mockImplementation(() => {
    throw new Error('Device full');
  });
  call.mockClear();
  await session.change(16, '1');
  expect(call).not.toHaveBeenCalled();
  expect(session.getSnapshot().storageError).toBe(true);
});

it('preserves a previously unconfirmed command when renewed authorization is denied', async () => {
  const storage = new MemoryStorage();
  const session = new PolicySession(instance, storage);
  call.mockResolvedValueOnce(read()).mockRejectedValueOnce(new Error('Response lost'));
  await session.refresh();
  await session.change(16, '1');
  const id = session.getSnapshot().pending[0].id;
  call.mockResolvedValueOnce(read()).mockResolvedValueOnce(reply({ error: 'forbidden' }, 403));
  await session.refresh();
  await session.retry(id);
  expect(session.getSnapshot().pending[0].id).toBe(id);
  expect(new PolicySession(instance, storage).getSnapshot().pending[0].id).toBe(id);
});

it('resolves a retained conflict without inventing another write', async () => {
  const session = new PolicySession(instance, new MemoryStorage());
  call.mockResolvedValueOnce(read()).mockResolvedValueOnce(
    reply(
      {
        contract: 'pilot-v2',
        context,
        status: 'stale_revision',
        policy: policy(18, '2', '1'),
      },
      409,
    ),
  );
  await session.refresh();
  await session.change(16, '1');
  expect(session.getSnapshot()).toMatchObject({ policy: policy(18, '2', '1'), pending: [] });
  expect(session.getSnapshot().message).toContain('entered value is preserved');
  expect(call).toHaveBeenCalledTimes(2);
});

it('reloads canonical state for gaps and resync, deduplicates notices and closes on stop', async () => {
  let current = read();
  let deliver: ((value: unknown) => void) | undefined;
  let reads = 0;
  const streamId = '22222222-2222-4222-8222-222222222222';
  call.mockImplementation(async (method) => {
    if (method === 'pilot.http') {
      reads++;
      return current;
    }
    if (method === 'pilot.stream.open') return { streamId };
    if (method === 'pilot.stream.read')
      return new Promise((resolve) => {
        deliver = resolve;
      });
    if (method === 'pilot.stream.close') deliver?.({ bodyBase64: '', done: true });
    return null;
  });
  const session = new PolicySession(instance, new MemoryStorage());
  const stop = session.start();
  async function frame(value: unknown) {
    await vi.waitFor(() => expect(deliver).toBeDefined());
    const next = deliver!;
    deliver = undefined;
    next({ bodyBase64: btoa(`data: ${JSON.stringify(value)}\n\n`), done: false });
  }
  try {
    await vi.waitFor(() => expect(session.getSnapshot().online).toBe(true));
    current = read(18, '4', '3');
    await frame({ cursor: '3', revision: '4' });
    await vi.waitFor(() => expect(session.getSnapshot().policy).toEqual(policy(18, '4', '3')));
    expect(reads).toBe(2);
    await frame({ cursor: '3', revision: '4' });
    // Wait until the next read is pending: the duplicate has been consumed.
    await vi.waitFor(() => expect(deliver).toBeDefined());
    expect(reads).toBe(2);
    current = read(19, '5', '4');
    await frame({ policy: policy(999, '8', '7') });
    await vi.waitFor(() => expect(session.getSnapshot().policy).toEqual(policy(19, '5', '4')));
    expect(reads).toBe(3); // The resync payload itself is never authoritative.
  } finally {
    stop();
  }
  await vi.waitFor(() => expect(call).toHaveBeenCalledWith('pilot.stream.close', { streamId }));
});

it('bounds refused-stream renewal and pauses writes even when the last read succeeded', async () => {
  call.mockImplementation(async (method) => {
    if (method === 'pilot.http') return read();
    throw new Error('Stream refused');
  });
  const session = new PolicySession(instance, new MemoryStorage());
  const stop = session.start();
  try {
    await vi.waitFor(() =>
      expect(call).toHaveBeenCalledWith('pilot.stream.open', expect.anything()),
    );
    await vi.waitFor(() => expect(session.getSnapshot().online).toBe(false));
    expect(call).toHaveBeenCalledTimes(2);
    await session.change(16, '1');
    expect(call).toHaveBeenCalledTimes(2);
  } finally {
    stop();
  }
});

it('ignores an in-flight read that finishes after the session stops', async () => {
  let finish!: (value: unknown) => void;
  call.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const session = new PolicySession(instance, new MemoryStorage());
  const stop = session.start();
  await vi.waitFor(() => expect(finish).toBeDefined());
  stop();
  finish(read());
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(session.getSnapshot()).toMatchObject({ online: false, policy: null });
  expect(call).toHaveBeenCalledTimes(1);
});

it('does not label a regressed canonical read as connected', async () => {
  const session = new PolicySession(instance, new MemoryStorage());
  call.mockResolvedValueOnce(read(18, '3', '2')).mockResolvedValueOnce(read());
  expect(await session.refresh()).toBe(true);
  expect(await session.refresh()).toBe(false);
  expect(session.getSnapshot()).toMatchObject({ online: false, policy: policy(18, '3', '2') });
});

it('starts a post-notice read after a pre-notice manual read completes', async () => {
  let finishOld!: (value: unknown) => void;
  let deliver: ((value: unknown) => void) | undefined;
  let reads = 0;
  call.mockImplementation(async (method) => {
    if (method === 'pilot.http') {
      reads++;
      if (reads === 2)
        return new Promise((resolve) => {
          finishOld = resolve;
        });
      return reads === 1 ? read() : read(16, '2', '1');
    }
    if (method === 'pilot.stream.open') return { streamId: '22222222-2222-4222-8222-222222222222' };
    if (method === 'pilot.stream.read')
      return new Promise((resolve) => {
        deliver = resolve;
      });
    if (method === 'pilot.stream.close') deliver?.({ bodyBase64: '', done: true });
    return null;
  });
  const session = new PolicySession(instance, new MemoryStorage());
  const stop = session.start();
  try {
    await vi.waitFor(() => expect(deliver).toBeDefined());
    const manual = session.refresh();
    await vi.waitFor(() => expect(finishOld).toBeDefined());
    const frame = deliver!;
    deliver = undefined;
    frame({ bodyBase64: btoa('data: {"cursor":"1","revision":"2"}\n\n'), done: false });
    await vi.waitFor(() => expect(deliver).toBeDefined());
    finishOld(read());
    await manual;
    await vi.waitFor(() => expect(session.getSnapshot().policy).toEqual(policy(16, '2', '1')));
    expect(reads).toBe(3);
  } finally {
    stop();
  }
});

it('requires the enrolled instance and preserves commands across an authenticated-person change', async () => {
  const session = new PolicySession(instance, new MemoryStorage());
  call.mockResolvedValueOnce(
    reply({
      contract: 'pilot-v2',
      policy: policy(),
      context: { ...context, instance_id: '22222222-2222-4222-8222-222222222222' },
    }),
  );
  expect(await session.refresh()).toBe(false);
  expect(session.getSnapshot().policy).toBeNull();
  call.mockResolvedValueOnce(read()).mockRejectedValueOnce(new Error('Lost'));
  await session.refresh();
  await session.change(16, '1');
  const command = session.getSnapshot().pending[0];
  call.mockResolvedValueOnce(
    reply({
      contract: 'pilot-v2',
      policy: policy(),
      context: { ...context, actor_sid: 'S-1-5-21-1-2-3-1002' },
    }),
  );
  await session.refresh();
  call.mockClear();
  await session.retry(command.id);
  expect(call).not.toHaveBeenCalled();
  expect(session.getSnapshot().pending[0]).toEqual(command);
});
