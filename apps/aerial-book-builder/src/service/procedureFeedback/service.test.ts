import { beforeEach, expect, it, vi } from 'vitest';
import { sidecarCall } from '../../hooks/useSidecar';
import { lean, type LeanOwner } from '../leanClient';
import { LeanCommands } from '../leanCommands';
import { leanGuideHandler } from '../../../tests/e2e/leanGuideFixture';
import type { ProcedureResponse, SopMyFeedbackItem } from '../generated/types.gen';
import { readAuthorFeedback, readFeedback, readSheet } from './service';

vi.mock('../../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const call = vi.mocked(sidecarCall);
const context = {
  actor_sid: 'S-1-5-21-1-2-3-1001',
  instance_id: '11111111-1111-4111-8111-111111111111',
};
const owner: LeanOwner = {
  context,
  commands: new LeanCommands(),
  valid: () => true,
  lost: vi.fn(),
  supervise: false,
  procedures: true,
  purchasing: false,
};
const signal = new AbortController().signal;
const source = { procedure_id: 'INS-10', revision: '1' };
const reply = (value: object, status = 200) => ({
  status,
  headers: { 'Content-Type': 'application/json' },
  bodyBase64: btoa(
    String.fromCharCode(
      ...new TextEncoder().encode(JSON.stringify({ context, contract: 'companion-v1', ...value })),
    ),
  ),
});
beforeEach(() => {
  owner.commands.clear();
  vi.clearAllMocks();
  call.mockReset();
});

it('reads the signed employee’s personal history without a team permission or actor selector', async () => {
  const query = { ...source, open_only: true, offset: 20 };
  call.mockResolvedValueOnce(reply({ items: [], next_offset: null }));
  expect((await lean.sopMyFeedback(owner, query, signal)).items).toEqual([]);
  const request = call.mock.calls[0][1]!;
  expect(request).toMatchObject({ path: '/lean/sop-my-feedback', commandId: '' });
  expect(JSON.parse(String(request.body))).toEqual({ ...query, expected_context: context });
  for (const replyToReject of [
    reply({ context: { ...context, actor_sid: 'changed' } }),
    reply({ error: 'forbidden' }, 403),
  ]) {
    call.mockResolvedValueOnce(replyToReject);
    await expect(lean.sopMyFeedback(owner, query, signal)).rejects.toThrow(/access/i);
  }
  expect(owner.lost).toHaveBeenCalledTimes(2);
});

it('opens only live supervisor feedback with an exact revision and a complete record', async () => {
  const lead = { ...owner, supervise: true };
  const entry = {
    ...source,
    record_id: 'R21',
    procedure_title: 'Gauge check',
    action: 'feedback',
    actor: 'S-1-5-21-1-2-3-1002',
    step: 1,
    language: 'en',
    note: 'Mark this edge',
    recorded_at: '2026-12-25T13:00:00Z',
    resolution: null,
    resolved_at: null,
    resolved_by: null,
    failed: [],
    answers: [],
  };
  await expect(readAuthorFeedback(owner, { offset: 0 }, signal)).rejects.toThrow();
  expect(call).not.toHaveBeenCalled();
  const result = { entries: [entry], next_offset: null };
  call.mockResolvedValueOnce(reply(result));
  await expect(readAuthorFeedback(lead, { offset: 0 }, signal)).resolves.toMatchObject(result);
  const request = call.mock.calls[0][1]!;
  expect(request).toMatchObject({ path: '/lean/procedure-log', commandId: '' });
  expect(JSON.parse(String(request.body))).toEqual({
    show: 'feedback_for_me',
    open_only: true,
    expected_context: context,
    offset: 0,
  });
  for (const invalid of [
    { entries: [entry, entry] },
    { entries: [{ ...entry, revision: '0' }] },
    { entries: [{ ...entry, procedure_id: null }] },
    { entries: [{ ...entry, action: 'run' }] },
    { entries: [{ ...entry, resolved_by: entry.actor }] },
    { entries: [{ ...entry, resolution: 'Done' }] },
    { next_offset: 20 },
  ]) {
    call.mockResolvedValueOnce(reply({ ...result, ...invalid }));
    await expect(readAuthorFeedback(lead, { offset: 0 }, signal)).rejects.toThrow();
  }
});

it('retains the note and retries its exact command for a wrong revision or outcome', async () => {
  const body = {
    ...source,
    action: 'feedback' as const,
    language: 'en',
    expected_current: '3',
    note: 'Please label the edge.',
    step: 1,
  };
  const confirmed = { outcome: 'recorded', revision: '1', reference: 'RECORD-1' };
  const settle = vi.fn();
  call.mockResolvedValueOnce(reply({ ...confirmed, revision: '3' }));
  await expect(lean.record(owner, body, signal, settle)).rejects.toThrow(/receipt/);
  call.mockResolvedValueOnce(reply({ ...confirmed, outcome: 'held' }));
  await expect(owner.commands.retry(owner, signal)).rejects.toThrow(/receipt/);
  expect(settle).not.toHaveBeenCalled();
  call.mockResolvedValueOnce(reply(confirmed));
  await expect(owner.commands.retry(owner, signal)).resolves.toMatchObject(confirmed);
  expect(settle).toHaveBeenCalledOnce();
  const sent = call.mock.calls[0][1]!;
  expect(sent.commandId).toBeTruthy();
  expect(JSON.parse(String(sent.body))).toEqual({ ...body, expected_context: context });
  for (const [, request] of call.mock.calls)
    expect(request).toMatchObject({
      path: '/lean/record-procedure',
      body: sent.body,
      commandId: sent.commandId,
    });
});

it('accepts a past approval but never silently opens the current, a draft or an unrelated revision', async () => {
  const detail = leanGuideHandler()(
    '/lean/procedure',
    JSON.stringify({ ...source, expected_context: context }),
  ).data as ProcedureResponse;
  const selected = { ...detail.selected, revision: '1' };
  const sheet = { ...detail, selected };
  call.mockResolvedValueOnce(reply(sheet));
  expect((await readSheet(owner, source, signal)).selected).toEqual(selected);
  expect(JSON.parse(String(call.mock.calls[0][1]?.body))).toEqual({
    ...source,
    expected_context: context,
  });
  for (const mismatch of [
    detail,
    { ...sheet, selected: { ...selected, status: 'draft' } },
    { ...sheet, current: null },
    { ...sheet, current: { ...selected, procedure_id: 'OTHER' } },
    { ...sheet, content: { ...detail.content, procedure_id: 'OTHER' } },
    { ...sheet, selected: { ...selected, procedure_id: 'OTHER' } },
  ]) {
    call.mockResolvedValueOnce(reply(mismatch));
    await expect(readSheet(owner, source, signal)).rejects.toThrow(/approved/i);
  }
  expect(
    call.mock.calls.every(
      ([, params]) => params?.path === '/lean/procedure' && params.commandId === '',
    ),
  ).toBe(true);
});

it('hides a mismatched page, mixed scope, duplicate results or a partial resolution', async () => {
  const item: SopMyFeedbackItem = {
    ...source,
    record_id: 'R21',
    title: 'Measure',
    station: 'Station',
    step: 1,
    language: 'en',
    note: 'Clarify',
    job: null,
    recorded_at: '2026-12-24T11:22:33Z',
    resolution: null,
    resolved_at: null,
  };
  const query = { ...source, offset: 0, open_only: true };
  call.mockResolvedValueOnce(reply({ items: [item], next_offset: null }));
  expect((await readFeedback(owner, query, signal)).items).toEqual([item]);
  for (const mismatch of [
    { items: [item, item] },
    { items: [item], next_offset: 20 },
    { items: [{ ...item, procedure_id: 'OTHER' }] },
    { items: [{ ...item, actor: 'another' }] },
    { items: [{ ...item, resolution: 'Done' }] },
    { items: [{ ...item, resolution: 'Done', resolved_at: item.recorded_at }] },
    { items: [{ ...item, revision: '2' }] },
    { items: [{ ...item, recorded_at: 'invalid' }] },
  ]) {
    call.mockResolvedValueOnce(reply({ next_offset: null, ...mismatch }));
    await expect(readFeedback(owner, query, signal)).rejects.toThrow(/feedback/i);
  }
});
