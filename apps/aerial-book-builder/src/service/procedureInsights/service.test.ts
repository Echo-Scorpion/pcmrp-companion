import { beforeEach, expect, it, vi } from 'vitest';
import { sidecarCall } from '../../hooks/useSidecar';
import { workbookProblem } from '../excelWorkbook';
import { LeanCommands } from '../leanCommands';
import type { LeanOwner } from '../leanClient';
import { readEvidence, readLinkedTask, readReport } from './service';
import { exportReport } from './workbook';
import { day, record, snapshot, task } from './testData';

vi.mock('../../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const call = vi.mocked(sidecarCall);
const { context, contract } = snapshot();
const owner: LeanOwner = {
  context,
  commands: new LeanCommands(),
  valid: () => true,
  lost: vi.fn(),
  procedures: true,
  supervise: true,
  purchasing: false,
};
const signal = new AbortController().signal;
const reply = (value: object, status = 200) => ({
  status,
  headers: { 'Content-Type': 'application/json' },
  bodyBase64: btoa(JSON.stringify({ context, contract, ...value })),
});
const request = (i: number) => JSON.parse(String(call.mock.calls[i][1]?.body));
const entry = { ...record(), actor: record().actor.sid, answers: [], resolution: null };

beforeEach(() => {
  vi.clearAllMocks();
  call.mockReset();
});

it('requests a passive signed report with the correct scope and refuses a changed or downgraded account', async () => {
  for (const restricted of [{ supervise: false }, { procedures: false }, { valid: () => false }])
    await expect(readReport({ ...owner, ...restricted }, {}, signal)).rejects.toThrow();
  expect(call).not.toHaveBeenCalled();
  call.mockResolvedValueOnce(reply(snapshot()));
  await expect(readReport(owner, { station: 'Bay 4' }, signal)).resolves.toEqual(snapshot());
  expect(call).toHaveBeenCalledWith(
    'service.http',
    expect.objectContaining({ path: '/lean/sop-insights', commandId: '' }),
  );
  expect(request(0)).toEqual({ station: 'Bay 4', expected_context: context });
  call.mockResolvedValueOnce(reply({ context: { ...context, actor_sid: 'other' } }));
  await expect(readReport(owner, {}, signal)).rejects.toThrow(/access/i);
  expect(owner.lost).toHaveBeenCalledOnce();
  call.mockResolvedValueOnce(reply({ error: 'sop_insights_narrow' }, 409));
  await expect(readReport(owner, {}, signal)).rejects.toThrow(/3,000/);
});

it('requires the exact record beyond a page of fuzzy matches and fails on a repeated page', async () => {
  const page = {
    entries: Array.from({ length: 20 }, (_, n) => ({ ...entry, record_id: 'OTHER' + n })),
    next_offset: 20,
  };
  call
    .mockResolvedValueOnce(reply(snapshot({ start_date: day })))
    .mockResolvedValueOnce(reply(page))
    .mockResolvedValueOnce(reply({ entries: [entry], next_offset: null }));
  await expect(readEvidence(owner, record(), signal)).resolves.toEqual({ entry });
  expect(request(1)).toMatchObject({ procedure_id: 'GAUGE', search: 'R01', offset: 0 });
  expect(request(2).offset).toEqual(20);
  call
    .mockResolvedValueOnce(reply(snapshot({ start_date: day })))
    .mockResolvedValueOnce(reply(page))
    .mockResolvedValueOnce(reply({ ...page, next_offset: 40 }));
  await expect(readEvidence(owner, record(), signal)).rejects.toThrow(/changed/i);
});

it('rejects a different occurrence or a resolution added since the dashboard was opened', async () => {
  call.mockResolvedValueOnce(reply({ item: { ...task(), due_on: '2025-10-11' } }));
  await expect(readEvidence(owner, task(), signal)).rejects.toThrow(/changed/i);
  call
    .mockResolvedValueOnce(reply(snapshot({ start_date: day })))
    .mockResolvedValueOnce(
      reply({ entries: [{ ...entry, resolved_at: '2026-12-02T16:02:00Z' }], next_offset: null }),
    );
  await expect(readEvidence(owner, record(), signal)).rejects.toThrow(/changed/i);
});

it('opens the exact scheduled date for a later run and rejects unrelated task evidence', async () => {
  const scheduled = task({ due_on: '2026-11-01', event: '2', action: 'done', was_started: true });
  const row = record({ task_id: scheduled.task_id, due_on: scheduled.due_on });
  const attempt = { record_id: row.record_id, action: 'done', actor: row.actor, resolved_at: null };
  const linked = { item: { ...scheduled, history: [attempt] }, next_offset: null };
  call.mockResolvedValueOnce(reply(linked));
  await expect(readLinkedTask(owner, row, signal)).resolves.toMatchObject(linked);
  expect(request(0)).toEqual({
    expected_context: context,
    task_id: row.task_id,
    due_on: scheduled.due_on,
  });
  call.mockResolvedValueOnce(reply({ ...linked, item: { ...linked.item, due_on: day } }));
  await expect(readLinkedTask(owner, row, signal)).rejects.toThrow(/changed/i);
  call.mockResolvedValueOnce(
    reply({ ...linked, item: { ...linked.item, history: [{ ...attempt, record_id: 'OTHER' }] } }),
  );
  await expect(readLinkedTask(owner, row, signal)).rejects.toThrow(/changed/i);
  await expect(readLinkedTask(owner, record(), signal)).rejects.toThrow();
  expect(call).toHaveBeenCalledTimes(3);
});

it('stops a report or evidence lookup on an aborted visit or a revoked supervisory role', async () => {
  const stop = new AbortController();
  stop.abort();
  await expect(readReport(owner, {}, stop.signal)).rejects.toThrow();
  expect(call).not.toHaveBeenCalled();
  const visit = { ...owner };
  call
    .mockResolvedValueOnce(reply(snapshot({ start_date: day })))
    .mockImplementationOnce(async () => {
      visit.supervise = false;
      return reply({ entries: [entry], next_offset: null });
    });
  await expect(readEvidence(visit, record(), signal)).rejects.toThrow(/supervisor/i);
});

it('refuses a malformed evidence page or a stale task resolution in the same event', async () => {
  call
    .mockResolvedValueOnce(reply(snapshot({ start_date: day })))
    .mockResolvedValueOnce(reply({ entries: [entry], next_offset: 1 }));
  await expect(readEvidence(owner, record(), signal)).rejects.toThrow(/changed/i);
  const held = task({ event: '2', action: 'failed', was_started: true, failed_count: 1 });
  call.mockResolvedValueOnce(reply({ item: { ...held, status: 'recheck' } }));
  await expect(readEvidence(owner, held, signal)).rejects.toThrow(/changed/i);
});

it('exports the full filtered drill across display pages and rechecks the signed snapshot each time', async () => {
  const rows = Array.from({ length: 28 }, (_, n) =>
    record({ record_id: 'R' + n, failed: [2], critical_failed: [2] }),
  );
  const data = snapshot({ records: [...rows, record({ record_id: 'UNRELATED', action: 'read' })] });
  const view = {
    search: '00072',
    sid: '',
    by: 'station' as const,
    selected: { metric: 'critical' as const },
  };
  const run = () => exportReport(owner, {}, data, view, signal);
  call.mockResolvedValueOnce(reply({ ...data, now: '2026-12-02T22:00:00Z' }));
  const book = await run();
  expect(workbookProblem(book)).toBeNull();
  const activity = book.sheets.find((sheet) => sheet.name === 'Activity');
  expect(activity?.rows).toHaveLength(28);
  expect(activity?.rows[27]).toContain('R27');
  expect(activity?.rows[27]).toContain('00072');
  expect(JSON.stringify(book)).not.toContain('UNRELATED');
  expect(JSON.stringify(book)).not.toContain(task().task_id);
  call.mockResolvedValueOnce(reply(snapshot()));
  await expect(run()).rejects.toThrow(/changed/i);
  call.mockResolvedValueOnce(reply({}, 403));
  await expect(run()).rejects.toThrow();
  expect(owner.lost).toHaveBeenCalledOnce();
});
