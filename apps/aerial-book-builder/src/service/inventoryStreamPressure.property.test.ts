import { expect, it, vi } from 'vitest';
import { RemoteStreamRejection } from '../lib/remoteFetch';
import {
  pollInventoryEvents,
  queryInventory,
  readServiceAccess,
  subscribeInventory,
} from './client';
import type { UserAccessResponse } from './generated/types.gen';
import { InventorySession } from './inventorySession';
import { context, inventoryBasis } from './reportTestFixtures';

vi.mock('./client', () => ({
  pollInventoryEvents: vi.fn(),
  queryInventory: vi.fn(),
  readServiceAccess: vi.fn(),
  subscribeInventory: vi.fn(),
}));

const ok = <T>(data: T) => ({
  request: new Request('https://fixture.invalid'),
  response: new Response('', { status: 200 }),
  data,
});

function stock(cursor: string, source: string, onhand: number) {
  const page = inventoryBasis();
  const totals = { ...page.result.aggregates, onhand, avail: onhand };
  const row = {
    ...totals,
    partno: 'CLIP-2',
    parttype: 'FAB',
    descript: 'Practice clip',
    locate: '',
    ltime: 1,
    lead_days: 1,
    lead_source: 'pcmrp' as const,
  };
  return ok({
    ...page,
    cursor,
    generation_id: source.repeat(64),
    result: { ...page.result, total: 1, aggregates: totals, items: [row] },
  });
}

const denials = [
  { status: 401, error: 'unauthorized' },
  { status: 403, error: 'forbidden' },
  { status: 426, error: 'incompatible_contract' },
] as const;

const cases = denials.flatMap((fault) =>
  ['Inventory', 'access'].map((channel) => ({ ...fault, channel })),
);

it('refreshes Inventory under stream pressure and withdraws cached stock on either denial path', async () => {
  for (const { channel, status, error } of cases) {
    vi.useFakeTimers();
    const grants = ok<UserAccessResponse>({
      contract: 'companion-v1',
      role: 'Operator',
      context,
      supports_event_poll: false,
      permissions: {
        assign_part_types: false,
        manage_part_types: false,
        manage_users: false,
        submit_suggestions: false,
      },
    });
    const access = vi.mocked(readServiceAccess).mockResolvedValue(grants);
    const read = vi
      .mocked(queryInventory)
      .mockResolvedValueOnce(stock('1', 'a', 4))
      .mockResolvedValueOnce(stock('12', 'b', 7))
      .mockRejectedValueOnce(new Error('private transport detail'))
      .mockResolvedValue(stock('21', 'c', 2));
    // No event ever arrives. Exercise refusal both at admission and on the first stream read.
    const busy = new RemoteStreamRejection(503);
    const streams = vi
      .mocked(subscribeInventory)
      .mockRejectedValueOnce(busy)
      .mockImplementationOnce(async (options) => ({
        stream: (async function* () {
          options.onSseError?.(busy);
          yield* [];
        })(),
      }))
      .mockRejectedValue(busy);

    const session = new InventorySession(context.instance_id);
    const stop = session.start();
    const connected = (cursor: string, onhand: number) => {
      expect(session.getSnapshot()).toMatchObject({
        online: true,
        blocked: false,
        lastRead: 'connected',
        access: grants.data,
        view: { cursor, result: { items: [{ partno: 'CLIP-2', onhand }] } },
      });
      expect(streams.mock.lastCall?.[0].headers).toMatchObject({ 'Last-Event-ID': cursor });
    };
    try {
      await vi.advanceTimersByTimeAsync(2999);
      connected('1', 4);
      expect(read).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      connected('12', 7);
      const lastGood = session.getSnapshot().view;

      await vi.advanceTimersByTimeAsync(3000);
      expect(session.getSnapshot()).toMatchObject({
        online: false,
        lastRead: 'failed',
        blocked: false,
        access: null,
        view: lastGood,
      });
      expect(session.getSnapshot().message).not.toContain('private transport detail');
      expect(session.getSnapshot().message).toContain('OP-');
      expect(session.getSource()).toBeNull();
      expect(streams).toHaveBeenCalledTimes(2);

      await vi.advanceTimersByTimeAsync(3000);
      connected('21', 2);
      expect(access).toHaveBeenCalledTimes(2);

      const refusal = {
        request: new Request('https://fixture.invalid'),
        response: new Response('', { status }),
        data: undefined,
        error: { error },
      };
      // The next Inventory renewal is at 12 s. The independent grant check is at 30 s.
      if (channel === 'Inventory') read.mockResolvedValueOnce(refusal);
      else access.mockResolvedValueOnce(refusal);
      await vi.advanceTimersByTimeAsync(channel === 'Inventory' ? 2999 : 20_999);
      connected('21', 2);
      await vi.advanceTimersByTimeAsync(1);
      expect(session.getSnapshot()).toMatchObject({
        online: false,
        blocked: true,
        access: null,
        view: null,
      });
      const calls = () => [read, access, streams].map((mock) => mock.mock.calls.length);
      const stopped = calls();
      await vi.advanceTimersByTimeAsync(31_000);
      expect(calls()).toEqual(stopped);
      expect(pollInventoryEvents).not.toHaveBeenCalled();
    } finally {
      stop();
      vi.useRealTimers();
      vi.resetAllMocks();
    }
  }
});
