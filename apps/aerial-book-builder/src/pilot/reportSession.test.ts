import { beforeEach, expect, it, vi } from 'vitest';
import { sidecarCall } from '../hooks/useSidecar';
import { ReportSession } from './reportSession';
import { MemoryStorage } from './testFixtures';
import type { PolicySessionState } from './policySession';
import type { ReportView } from './generated/types.gen';

vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const call = vi.mocked(sidecarCall);
const instance = '11111111-1111-4111-8111-111111111111';
const reportId = '22222222-2222-4222-8222-222222222222';
const context = { instance_id: instance, actor_sid: 'S-1-5-21-1-2-3-1001' };
let connection: PolicySessionState;
const report = (
  state: ReportView['state'] = 'queued',
  state_revision = '1',
  error: ReportView['error'] = null,
): ReportView => ({ report_id: reportId, policy_revision: '1', state, state_revision, error });
const reply = (value: unknown, status = 202) => ({
  status,
  headers: { 'Content-Type': 'application/json' },
  bodyBase64: btoa(JSON.stringify(value)),
});
const outcome = (value = report(), status = 202) =>
  reply({ contract: 'pilot-v2', context, report: value }, status);
beforeEach(() => {
  call.mockReset();
  connection = {
    policy: { classification: 'PILOT_FAB', days: 15, revision: '1', cursor: '0' },
    context,
    online: true,
    checked: true,
    busy: false,
    pending: [],
    storageError: false,
    message: '',
    observedAt: null,
  };
});

it('retains a lost preparation response across restart and explicitly recovers the same Report', async () => {
  const storage = new MemoryStorage();
  const first = new ReportSession(instance, storage, () => connection);
  call.mockRejectedValueOnce(new Error('Lost response'));
  await first.prepare();
  const original = call.mock.calls[0];
  const restarted = new ReportSession(instance, storage, () => connection);
  expect(restarted.getSnapshot().reports).toHaveLength(0);
  const command = restarted.getSnapshot().pending[0];
  expect(call).toHaveBeenCalledTimes(1);
  call.mockResolvedValueOnce(outcome());
  await restarted.recover(command.id);
  expect(call.mock.calls[1]).toEqual(original);
  expect(restarted.getSnapshot().pending).toHaveLength(0);
  expect(
    new ReportSession(instance, storage, () => connection).getSnapshot().reports[0].report,
  ).toEqual(report());
});

it('keeps the captured policy revision after current policy changes and through completion', async () => {
  const session = new ReportSession(instance, new MemoryStorage(), () => connection);
  call.mockResolvedValueOnce(outcome());
  await session.prepare();
  connection = {
    ...connection,
    policy: { ...connection.policy!, revision: '2', days: 16, cursor: '1' },
  };
  call.mockResolvedValueOnce(outcome(report('completed', '3'), 200));
  await session.refresh(reportId);
  expect(session.getSnapshot().reports[0].report).toEqual(report('completed', '3'));
  expect(JSON.parse(String(call.mock.calls[0][1]?.body))).toEqual({
    policy_revision: '1',
    expected_context: context,
  });
});

it('clears only the successfully refreshed Report warning and preserves unconfirmed work', async () => {
  const session = new ReportSession(instance, new MemoryStorage(), () => connection);
  const other = { ...report('completed', '3'), report_id: '33333333-3333-4333-8333-333333333333' };
  call.mockResolvedValueOnce(outcome(report('completed', '3')));
  await session.prepare();
  call.mockResolvedValueOnce(outcome(other));
  await session.prepare();
  call.mockRejectedValueOnce(new Error('Preparation response lost'));
  await session.prepare();
  const pending = session.getSnapshot().pending;
  const message = session.getSnapshot().message;
  call.mockRejectedValue(new Error('Offline'));
  await session.refresh(reportId);
  await session.refresh(reportId);
  await session.refresh(other.report_id);
  expect(session.getSnapshot().refreshFailures).toEqual([reportId, other.report_id]);
  expect(session.getSnapshot().message).toBe(message);

  call.mockResolvedValueOnce(outcome(report('completed', '3'), 200));
  expect(await session.refresh(reportId)).toBe(true);
  expect(session.getSnapshot().refreshFailures).toEqual([other.report_id]);
  expect(session.getSnapshot().reports).toHaveLength(2);
  expect(session.getSnapshot().pending).toEqual(pending);
  expect(session.getSnapshot().message).toBe(message);
  expect(call.mock.calls.filter(([, params]) => params?.method === 'POST')).toHaveLength(3);
});

it('keeps a refresh warning until a valid current Report response is retained', async () => {
  const storage = new MemoryStorage();
  const session = new ReportSession(instance, storage, () => connection);
  call.mockResolvedValueOnce(outcome(report('running', '2')));
  await session.prepare();
  call.mockRejectedValueOnce(new Error('Offline'));
  await session.refresh(reportId);
  call.mockResolvedValueOnce(outcome(report(), 200));
  await session.refresh(reportId);
  expect(session.getSnapshot().refreshFailures).toEqual([reportId]);
  expect(session.getSnapshot().reports[0].report).toEqual(report('running', '2'));

  const write = vi.spyOn(storage, 'setItem').mockImplementationOnce(() => {
    throw new Error('Full');
  });
  call.mockResolvedValueOnce(outcome(report('completed', '3'), 200));
  expect(await session.refresh(reportId)).toBe(false);
  expect(session.getSnapshot().refreshFailures).toEqual([reportId]);
  write.mockRestore();
  call.mockResolvedValueOnce(outcome(report('completed', '3'), 200));
  expect(await session.refresh(reportId)).toBe(true);
  expect(session.getSnapshot().refreshFailures).toEqual([]);
  expect(session.getSnapshot().reports[0].report).toEqual(report('completed', '3'));
});

it('does not report a cancelled read as an outage', async () => {
  const session = new ReportSession(instance, new MemoryStorage(), () => connection);
  call.mockResolvedValueOnce(outcome());
  await session.prepare();
  const abort = new AbortController();
  call.mockImplementationOnce(async () => {
    abort.abort();
    throw new Error('Cancelled');
  });
  expect(await session.refresh(reportId, abort.signal)).toBe(false);
  expect(session.getSnapshot().refreshFailures).toEqual([]);
});

it.each(['worker_lost', 'cleanup_unverified'] as const)(
  'never retries uncertain cleanup: %s',
  async (error) => {
    const session = new ReportSession(instance, new MemoryStorage(), () => connection);
    call.mockResolvedValueOnce(outcome(report('uncertain', '3', error)));
    await session.prepare();
    call.mockClear();
    await session.retryGeneration(reportId);
    await session.prepare();
    expect(call).not.toHaveBeenCalled();
  },
);

it('allows an explicit retry after the service reconciles a lost worker into failed state', async () => {
  const session = new ReportSession(instance, new MemoryStorage(), () => connection);
  call.mockResolvedValueOnce(outcome(report('uncertain', '3', 'worker_lost')));
  await session.prepare();
  call.mockResolvedValueOnce(outcome(report('failed', '4', 'worker_lost'), 200));
  await session.refresh(reportId);
  call.mockResolvedValueOnce(outcome(report('queued', '5')));
  await session.retryGeneration(reportId);
  expect(call.mock.calls[2][1]).toMatchObject({
    method: 'POST',
    path: `/reports/${reportId}/retry`,
    body: JSON.stringify({ expected_revision: '4', expected_context: context }),
  });
  expect(session.getSnapshot().reports[0].report.state).toBe('queued');
});

it('retries only the explicit failed attempt and retains its exact request if the response is lost', async () => {
  const storage = new MemoryStorage();
  const session = new ReportSession(instance, storage, () => connection);
  call.mockResolvedValueOnce(outcome(report('failed', '3', 'render_failed')));
  await session.prepare();
  call.mockRejectedValueOnce(new Error('Lost retry'));
  await session.retryGeneration(reportId);
  const request = call.mock.calls[1];
  expect(request[1]).toMatchObject({
    path: `/reports/${reportId}/retry`,
    body: JSON.stringify({ expected_revision: '3', expected_context: context }),
  });
  const restarted = new ReportSession(instance, storage, () => connection);
  call.mockResolvedValueOnce(outcome(report('queued', '4')));
  await restarted.recover(restarted.getSnapshot().pending[0].id);
  expect(call.mock.calls[2]).toEqual(request);
  expect(restarted.getSnapshot().reports[0].report.state_revision).toBe('4');
});

it('pauses generation offline and stops before transmission if recovery cannot be retained', async () => {
  const storage = new MemoryStorage();
  const session = new ReportSession(instance, storage, () => connection);
  connection.online = false;
  await session.prepare();
  expect(call).not.toHaveBeenCalled();
  connection.online = true;
  vi.spyOn(storage, 'setItem').mockImplementation(() => {
    throw new Error('Full');
  });
  await session.prepare();
  expect(call).not.toHaveBeenCalled();
  expect(session.getSnapshot().storageError).toBe(true);
});

it('resolves a stale retry by reloading the Report without starting another attempt', async () => {
  const session = new ReportSession(instance, new MemoryStorage(), () => connection);
  call.mockResolvedValueOnce(outcome(report('failed', '3', 'render_failed')));
  await session.prepare();
  call
    .mockResolvedValueOnce(reply({ error: 'stale_revision' }, 409))
    .mockResolvedValueOnce(outcome(report('completed', '6'), 200));
  await session.retryGeneration(reportId);
  expect(session.getSnapshot().pending).toHaveLength(0);
  expect(session.getSnapshot().reports[0].report).toEqual(report('completed', '6'));
  expect(call.mock.calls.filter(([, params]) => params?.method === 'POST')).toHaveLength(2);
});

it('reloads after a conflict even when an older status response is still in flight', async () => {
  const session = new ReportSession(instance, new MemoryStorage(), () => connection);
  call.mockResolvedValueOnce(outcome(report('failed', '3', 'render_failed')));
  await session.prepare();
  let release!: (value: unknown) => void;
  call.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const olderRead = session.refresh(reportId);
  call
    .mockResolvedValueOnce(reply({ error: 'stale_revision' }, 409))
    .mockResolvedValueOnce(outcome(report('queued', '4'), 200));
  const retry = session.retryGeneration(reportId);
  await vi.waitFor(() => expect(session.getSnapshot().pending).toHaveLength(0));
  release(outcome(report('failed', '3', 'render_failed'), 200));
  await Promise.all([olderRead, retry]);
  expect(session.getSnapshot().reports[0].report).toEqual(report('queued', '4'));
  expect(call.mock.calls.filter(([, params]) => params?.method === 'POST')).toHaveLength(2);
  expect(call.mock.calls.filter(([, params]) => params?.method === 'GET')).toHaveLength(2);
});
