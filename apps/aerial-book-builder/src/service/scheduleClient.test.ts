import { ReceiptCounts } from './sessionWork';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sidecarCall } from '../hooks/useSidecar';
import { scheduleClient } from './scheduleClient';

vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));

const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const meta = {
  contract: 'companion-v1',
  context,
  generation_id: 'a'.repeat(64),
  policy_revision: '1',
};
const reply = (value: unknown, status = 200) => ({
  status,
  headers: { 'Content-Type': 'application/json' },
  bodyBase64: btoa(JSON.stringify(value)),
});
const call = vi.mocked(sidecarCall);
const lost = vi.fn();
const api = scheduleClient(context, lost);
const signal = new AbortController().signal;
const id = '22222222-2222-4222-8222-222222222222';
const draft = { demand_ids: ['sales:one'] };

beforeEach(() => {
  call.mockReset();
  lost.mockReset();
});

describe('Production Planning contract', () => {
  it('uses named service routes and binds a comparison to the displayed generation, policy and user', async () => {
    call
      .mockResolvedValueOnce(reply({ ...meta, projection: { sources: [] } }))
      .mockResolvedValueOnce(reply({ ...meta, run: { ...meta, draft } }))
      .mockResolvedValueOnce(reply({ ...meta, entries: [] }))
      .mockResolvedValueOnce(reply({ ...meta, entry: { scenario_id: id, revision: '2' } }));
    const page = await api.sources({ search: 'PILOT' }, signal);
    await api.preview(page, draft, signal);
    await api.list(0, signal);
    await api.open(id, signal, '2');
    expect(call.mock.calls.map(([, args]) => [args?.path, args?.commandId])).toEqual([
      ['/schedule/sources', ''],
      ['/schedule/preview', ''],
      ['/schedule/list', ''],
      ['/schedule/open', ''],
    ]);
    const encoded = String(call.mock.calls[1][1]?.body);
    expect(JSON.parse(encoded)).toEqual({
      draft,
      expected_context: context,
      generation_id: meta.generation_id,
      policy_revision: '1',
    });
  });

  it('reuses an uncertain command only for an identical retry and never auto-retries a write', async () => {
    const change = {
      action: 'review' as const,
      scenario_id: id,
      expected_revision: '2',
      reason: 'Checked all shifts',
    };
    call.mockResolvedValueOnce(reply({ error: 'capacity' }, 503)).mockResolvedValueOnce(
      reply({
        ...meta,
        scenario_id: id,
        revision: '3',
        action: 'review',
      }),
    );
    await expect(api.change(change, signal)).rejects.toThrow(/confirm/i);
    expect(call).toHaveBeenCalledTimes(1);
    expect((await api.change(change, signal)).revision).toBe('3');
    expect(call.mock.calls[0][1]?.commandId).toBeTruthy();
    expect(call.mock.calls[1][1]?.commandId).toBe(call.mock.calls[0][1]?.commandId);
    expect(call.mock.calls[1][1]?.path).toBe('/schedule/command');
  });

  it('tracks unconfirmed decisions separately, counts only a checked receipt and clears a refusal', async () => {
    const confirmed = vi.fn();
    const counts = new ReceiptCounts(confirmed);
    const client = scheduleClient(context, lost, counts);
    const change = {
      action: 'review' as const,
      scenario_id: id,
      expected_revision: '1',
      reason: 'Check capacity',
    };
    const valid = { ...meta, scenario_id: id, revision: '2', action: 'review' };
    call
      .mockResolvedValueOnce(reply({ error: 'capacity' }, 503))
      .mockResolvedValueOnce(reply({ ...valid, revision: '9' }))
      .mockResolvedValueOnce(reply({ ...valid, revision: 'bad' }))
      .mockResolvedValueOnce(reply({ error: 'stale_revision' }, 409))
      .mockResolvedValueOnce(reply(valid));
    await expect(client.change(change, signal)).rejects.toThrow(/confirm/i);
    expect(counts.snapshot()).toBe(1);
    await expect(client.change(change, signal)).rejects.toThrow(/confirm/i);
    await expect(client.change(change, signal)).rejects.toThrow(/confirm/i);
    expect(counts.snapshot()).toBe(1);
    await expect(client.change({ ...change, reason: 'Separate review' }, signal)).rejects.toThrow(
      /latest/i,
    );
    expect(counts.snapshot()).toBe(1);
    expect(confirmed).not.toHaveBeenCalled();
    await client.change(change, signal);
    expect(counts.snapshot()).toBe(0);
    expect(confirmed).toHaveBeenCalledOnce();
    expect(call).toHaveBeenCalledTimes(5);
  });

  it('refuses mismatched identity, changed sources and wrong retained revisions', async () => {
    call
      .mockResolvedValueOnce(
        reply({ ...meta, context: { ...context, actor_sid: 'S-1-5-21-1-2-3-1002' } }),
      )
      .mockResolvedValueOnce(reply({ error: 'forbidden' }, 403))
      .mockResolvedValueOnce(reply({ error: 'schedule_inputs_changed' }, 409))
      .mockResolvedValueOnce(reply({ ...meta, entry: { scenario_id: id, revision: '4' } }));
    await expect(api.list(0, signal)).rejects.toThrow(/access/i);
    await expect(api.list(0, signal)).rejects.toThrow(/access/i);
    expect(lost).toHaveBeenCalledTimes(2);
    await expect(api.preview(meta, draft, signal)).rejects.toThrow(/inputs changed/i);
    await expect(api.open(id, signal, '3')).rejects.toThrow(/revision/i);
  });
});
