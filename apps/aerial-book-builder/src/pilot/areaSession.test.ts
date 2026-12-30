import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sidecarCall } from '../hooks/useSidecar';
import { AreaWork } from './InventoryAreas';
import { AreaSession, validOperation } from './areaSession';
import type { AreaEntry, AreaView, PendingCount, Transfer } from './generated/types.gen';
import { MemoryStorage } from './testFixtures';

vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const call = vi.mocked(sidecarCall);
const nil = '00000000-0000-0000-0000-000000000000';
const context = {
  instance_id: '00000000-0000-4000-8000-000000000001',
  actor_sid: 'S-1-5-21-1-2-3-1002',
};
const position = {
  stores: '8',
  paint: '2',
  inspection: '3',
  total_on_hand: '13',
  planning_eligible_on_hand: '10',
  planning_available: '4',
  to_make: '0',
};
const view: AreaView = {
  contract: 'pilot-v2',
  role: 'Operator',
  context,
  revision: '1',
  part_number: 'PILOT-STOCK-1',
  position,
  history: [],
  entries_checked: '0',
  next_before: null,
  count: null,
};
const transfer: Transfer = {
  action: 'transfer',
  source: 'STORES',
  destination: 'AREA2',
  quantity: '1.125001',
  reason: 'Paint replenishment',
};
const moved = { ...position, stores: '6.874999', paint: '3.125001' };
const transferred: AreaEntry = {
  actor_sid: context.actor_sid,
  role: 'Operator',
  at: '2026-12-17T00:00:00+00:00',
  assertion_id: crypto.randomUUID(),
  command_id: crypto.randomUUID(),
  part_number: view.part_number,
  expected_revision: '1',
  operation: transfer,
  revision: '2',
  status: 'transferred',
  before: position,
  after: moved,
};
const admin = { ...context, actor_sid: 'S-1-5-21-1-2-3-1001' };
const proposed = {
  ...position,
  stores: '5',
  total_on_hand: '10',
  planning_eligible_on_hand: '7',
  planning_available: '1',
};
const count: PendingCount = {
  count_id: crypto.randomUUID(),
  revision: '2',
  actor_sid: context.actor_sid,
  at: transferred.at,
  area: 'STORES',
  counted: '5',
  expected: '8',
  variance: '-3',
  reason: 'Shelf count',
  proposed,
};
const review: AreaView = {
  ...view,
  role: 'Administrator',
  context: admin,
  count,
  revision: '2',
  entries_checked: '1',
};
const approve = { action: 'approve', count_id: count.count_id, reason: 'Verified' } as const;
const adjusted: AreaEntry = {
  ...transferred,
  role: 'Administrator',
  actor_sid: admin.actor_sid,
  operation: approve,
  expected_revision: '2',
  revision: '3',
  status: 'adjusted',
  after: proposed,
};
const oldDecline: AreaEntry = {
  ...adjusted,
  revision: '2',
  operation: { ...approve, count_id: nil },
  status: 'unknown_count',
  after: position,
};
const reply = (value: unknown, status = 200) => ({
  status,
  headers: { 'Content-Type': 'application/json' },
  bodyBase64: btoa(JSON.stringify(value)),
});

function outcome(entry: AreaEntry, http = 200) {
  let recorded = entry;
  call.mockImplementationOnce(async (_method, params) => {
    recorded = { ...entry, command_id: String(params?.commandId) };
    return reply(
      {
        contract: 'pilot-v2',
        context: { ...context, actor_sid: entry.actor_sid },
        status: entry.status,
        entry: recorded,
      },
      http,
    );
  });
  return () => recorded;
}

// A rejection appends one row without changing the revision or balances.
// Replay returns that same row, even after subsequent movements.
function rejectedTransfer(
  origin: AreaView,
  operation: Transfer,
  status: 'area_limit' | 'insufficient_stock',
) {
  return outcome(
    {
      ...transferred,
      assertion_id: crypto.randomUUID(),
      operation,
      status,
      expected_revision: origin.revision,
      revision: origin.revision,
      before: origin.position,
      after: origin.position,
    },
    409,
  );
}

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

describe('Inventory Areas in the enrolled pilot', () => {
  it('shows the correct work and stock comparison for each role and review state', () => {
    for (const actor of [view, review]) {
      for (const stage of ['none', 'open', 'conflict']) {
        const operator = actor.role === 'Operator';
        const snapshot = {
          ...actor,
          count: stage === 'none' ? null : count,
          revision: stage === 'conflict' ? '3' : '2',
          entries_checked: '2',
          position: stage === 'conflict' ? moved : position,
        };
        const html = renderToStaticMarkup(
          createElement(AreaWork, {
            view: snapshot,
            session: new AreaSession(actor.context, new MemoryStorage()),
            paused: false,
          }),
        );
        expect(html).toContain('<caption>');
        expect(html.includes('If approved')).toBe(stage === 'open');
        expect(html.includes('Physical count')).toBe(operator);
        expect(html.includes('Approve adjustment')).toBe(!operator && stage !== 'none');
        expect(html.includes('Dismiss count')).toBe(!operator && stage !== 'none');
        expect(html.includes('Stock moved after the count')).toBe(stage === 'conflict');
        if (operator) {
          expect(html).toContain('including zero');
          expect(html).toContain('aria-describedby=');
          expect(html).not.toMatch(/maxlength=/i);
        } else if (stage === 'conflict') {
          expect(html).toMatch(/<button[^>]*disabled[^>]*>Approve adjustment/);
        }
      }
    }
  });

  it('keeps rejected transfers recoverable unless both the signed boundary and journal entry agree', async () => {
    for (const source of ['STORES', 'AREA2'] as const) {
      const destination = source === 'STORES' ? 'AREA2' : 'STORES';
      const available = source === 'STORES' ? 8 : 2;
      for (const micro of [-1, 0, 1]) {
        const quantity = (available + micro / 1_000_000).toFixed(6);
        const operation: Transfer = { ...transfer, source, destination, quantity };
        for (const status of ['insufficient_stock', 'area_limit'] as const) {
          for (const proof of ['absent', 'different', 'exact']) {
            call.mockReset();
            const storage = new MemoryStorage();
            const session = new AreaSession(context, storage);
            call.mockResolvedValueOnce(reply(view));
            await session.refresh();
            const receipt = rejectedTransfer(view, operation, status);
            call.mockImplementationOnce(async () => {
              const row = receipt();
              return reply({
                ...view,
                entries_checked: proof === 'absent' ? '0' : '1',
                history:
                  proof === 'absent'
                    ? []
                    : [proof === 'exact' ? row : { ...row, assertion_id: crypto.randomUUID() }],
              });
            });
            await session.submit(operation, view.revision);
            // Neither destination is near capacity. Only one millionth over
            // the source stock can explain a rejection in this family.
            const explained = micro === 1 && status === 'insufficient_stock' && proof === 'exact';
            const result = session.getSnapshot();
            expect(result.status).toBe(explained ? status : null);
            expect(result.view?.position).toEqual(explained ? position : undefined);
            expect(result.pending).toHaveLength(explained ? 0 : 1);
            expect(storage.length).toBe(result.pending.length);
          }
        }
      }
    }
  });

  it('requires a new journal row per revision before acknowledging any transfer', async () => {
    // A rejection can increase entries_checked alone, so check both absolute
    // and incremental bounds. A later transfer may already have undone ours.
    for (const earlierDeclines of [0, 1, 3]) {
      for (const advances of [1, 2]) {
        for (const rows of [advances - 1, advances, advances + 1]) {
          const storage = new MemoryStorage();
          const session = new AreaSession(context, storage);
          call.mockResolvedValueOnce(reply({ ...view, entries_checked: String(earlierDeclines) }));
          await session.refresh();
          outcome(transferred);
          const latest = {
            ...view,
            revision: String(1 + advances),
            entries_checked: String(earlierDeclines + rows),
            position: advances === 1 ? moved : position,
          };
          call.mockResolvedValueOnce(reply(latest));
          await session.submit(transfer, '1');
          const state = session.getSnapshot();
          const enough = rows >= advances;
          expect(state.status, JSON.stringify({ earlierDeclines, advances, rows })).toBe(
            enough ? 'transferred' : null,
          );
          expect(state.view).toEqual(enough ? latest : null);
          expect(storage.length).toBe(enough ? 0 : 1);
          expect(state.pending).toHaveLength(storage.length);
        }
      }
    }
  });

  it('holds stock and the exact reviewed count fixed through failures and history paging at one revision', async () => {
    for (const before of [undefined, '2']) {
      for (const extraRows of [0, 1]) {
        for (const changes of [
          { position: moved },
          { count: { ...count, reason: 'Different shelf' } },
          {
            count: {
              ...count,
              counted: '6',
              variance: '-2',
              proposed: {
                ...proposed,
                stores: '6',
                total_on_hand: '11',
                planning_eligible_on_hand: '8',
                planning_available: '2',
              },
            },
          },
          { count: null },
        ]) {
          const session = new AreaSession(admin, new MemoryStorage());
          const initial = {
            ...review,
            entries_checked: '2',
            count: 'position' in changes ? null : count,
          };
          const next = { ...initial, entries_checked: String(2 + extraRows) };
          call
            .mockResolvedValueOnce(reply(initial))
            .mockRejectedValueOnce(new Error('Offline'))
            .mockResolvedValueOnce(reply({ ...next, ...changes }))
            .mockResolvedValueOnce(reply(next));
          await session.refresh();
          expect(session.getSnapshot().view).toEqual(initial);
          await session.refresh();
          expect(session.getSnapshot().view).toBeNull();
          await session.refresh(before);
          expect(session.getSnapshot().view).toBeNull();
          const calls = call.mock.calls.length;
          await session.submit(approve, '2');
          expect(call.mock.calls.length).toBe(calls);
          await session.refresh();
          expect(session.getSnapshot().view).toEqual(next);
        }
      }
    }
  });

  it('rejects a held unit or simultaneous shortage and surplus in every stock evidence channel', async () => {
    for (const corrupt of [
      { planning_eligible_on_hand: '10.000001' },
      { planning_available: '10.000001' },
      { to_make: '0.000001' },
    ]) {
      for (const source of ['balance', 'proposal', 'history']) {
        const session = new AreaSession(admin, new MemoryStorage());
        const snapshot =
          source === 'balance'
            ? { ...review, position: { ...position, ...corrupt } }
            : source === 'proposal'
              ? { ...review, count: { ...count, proposed: { ...proposed, ...corrupt } } }
              : {
                  ...review,
                  entries_checked: '2',
                  history: [
                    {
                      ...oldDecline,
                      before: { ...position, ...corrupt },
                      after: { ...position, ...corrupt },
                    },
                  ],
                };
        call.mockResolvedValueOnce(reply(snapshot));
        await session.refresh();
        expect(session.getSnapshot().view).toBeNull();
      }
    }
  });

  it.each([
    ['old revision', { revision: '1' }],
    ['skipped revision', { revision: '3' }],
    ['unchanged', { after: position }],
    ['debit only', { after: { ...moved, paint: position.paint } }],
    ['credit only', { after: { ...moved, stores: position.stores } }],
    ['wrong sign', { after: { ...position, stores: '9.125001', paint: '0.874999' } }],
    ['rounded legs', { after: { ...position, stores: '6.875', paint: '3.125' } }],
    ['wrong role', { role: 'Administrator' }],
    ['nil assertion', { assertion_id: nil }],
    ['calendar rollover', { at: '2026-02-30T12:00:00+00:00' }],
    ['local time', { at: '2026-02-28T12:00:00' }],
    ['UTC offset', { at: '2026-02-28T13:00:00+01:00' }],
    ['noncanonical UTC', { at: '2026-02-28T12:00:00Z' }],
    ['millisecond precision', { at: '2026-02-28T12:00:00.123+00:00' }],
    ['zero microseconds', { at: '2026-02-28T12:00:00.000000+00:00' }],
    ['changed hold', { after: { ...moved, inspection: '4', total_on_hand: '14' } }],
    ['changed Planning', { after: { ...moved, planning_available: '5' } }],
  ] as const)('retains a same-ID transfer with impossible evidence (%s)', async (_, change) => {
    const storage = new MemoryStorage();
    const session = new AreaSession(context, storage);
    call.mockResolvedValueOnce(reply(view));
    outcome({ ...transferred, ...change });
    // Even a later read cannot legitimize an impossible receipt.
    call.mockResolvedValueOnce(reply({ ...view, revision: '4', entries_checked: '3' }));
    await session.refresh();
    await session.submit(transfer, '1');
    expect(session.getSnapshot()).toMatchObject({ view: null, status: null });
    expect(new AreaSession(context, storage).getSnapshot().pending).toHaveLength(1);
  });

  it.each([
    { command_id: nil },
    { assertion_id: nil },
    { at: '2026-02-29T12:00:00.000001+00:00' },
    { at: '0000-12-31T00:00:00+00:00' },
    { at: '2026-01-01T24:00:00+00:00' },
    { at: '2026-01-01T00:00:00-00:00' },
  ])('keeps the command when the confirming history has invalid metadata %o', async (change) => {
    const session = new AreaSession(context, new MemoryStorage());
    call.mockResolvedValueOnce(reply(view));
    const recorded = outcome(transferred);
    call.mockImplementationOnce(async () =>
      reply({
        ...view,
        revision: '2',
        entries_checked: '1',
        position: moved,
        history: [{ ...recorded(), ...change }],
      }),
    );
    await session.refresh();
    await session.submit(transfer, '1');
    expect(session.getSnapshot()).toMatchObject({ view: null, status: null });
    expect(session.getSnapshot().pending).toHaveLength(1);
  });

  it.each([view, review])(
    'lets the $role read prior nil-target declines without enabling either operation',
    async (reader) => {
      const session = new AreaSession(reader.context, new MemoryStorage());
      const stale: AreaEntry = {
        ...oldDecline,
        command_id: crypto.randomUUID(),
        assertion_id: crypto.randomUUID(),
        expected_revision: '1',
        status: 'stale_revision',
        operation: { action: 'dismiss', count_id: nil, reason: 'Earlier dismissal' },
      };
      const history = [stale, oldDecline];
      const latest = {
        ...reader,
        revision: '2',
        count,
        entries_checked: '3',
        next_before: '2',
        history,
      };
      call.mockResolvedValueOnce(reply(latest));
      await session.refresh();
      expect(session.getSnapshot()).toMatchObject({ view: latest, message: '', pending: [] });
      for (const entry of history) {
        expect(validOperation(entry.operation)).toBe(false);
        await session.submit(entry.operation, latest.revision);
      }
      expect(call).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    { status: 'count_conflict' },
    { after: moved },
    { assertion_id: nil },
    { operation: { ...approve, count_id: 'not-an-id' } },
    { operation: { ...approve, count_id: nil, reason: '' } },
  ])('keeps rejecting a damaged historical decline %o', async (change) => {
    const session = new AreaSession(admin, new MemoryStorage());
    call.mockResolvedValueOnce(
      reply({ ...review, entries_checked: '2', history: [{ ...oldDecline, ...change }] }),
    );
    await session.refresh();
    expect(session.getSnapshot().view).toBeNull();
  });

  it('rejects a historical approval linked to a nil count ID', async () => {
    const session = new AreaSession(admin, new MemoryStorage());
    call.mockResolvedValueOnce(
      reply({
        ...review,
        revision: '3',
        entries_checked: '2',
        count: null,
        position: proposed,
        history: [{ ...adjusted, operation: { ...approve, count_id: nil } }],
      }),
    );
    await session.refresh();
    expect(session.getSnapshot().view).toBeNull();
  });

  it('preserves leap-day microseconds in outcomes, history and open counts', async () => {
    const session = new AreaSession(context, new MemoryStorage());
    const at = '2024-02-29T23:59:59.000001+00:00';
    const operation = {
      action: 'count',
      area: count.area,
      quantity: '5',
      reason: count.reason,
    } as const;
    call.mockResolvedValueOnce(reply(view));
    const recorded = outcome({ ...transferred, operation, at, after: position, status: 'counted' });
    call.mockImplementationOnce(async () =>
      reply({
        ...view,
        revision: '2',
        entries_checked: '1',
        history: [recorded()],
        count: { ...count, at, count_id: recorded().command_id },
      }),
    );
    await session.refresh();
    await session.submit(operation, '1');
    expect(session.getSnapshot()).toMatchObject({
      view: { count: { at }, history: [{ at }] },
      status: 'counted',
      pending: [],
    });
  });

  it('waits for a corroborating read before clearing a valid transfer receipt', async () => {
    const storage = new MemoryStorage();
    const session = new AreaSession(context, storage);
    call.mockResolvedValueOnce(reply(view));
    outcome(transferred);
    call.mockResolvedValueOnce(reply(view));
    await session.refresh();
    await session.submit(transfer, '1');
    expect(session.getSnapshot()).toMatchObject({ view: null, status: null });
    const [pending] = session.getSnapshot().pending;
    const latest = { ...view, revision: '2', entries_checked: '1', position: moved };
    call.mockResolvedValueOnce(reply(latest));
    await session.refresh();
    outcome(transferred);
    call.mockResolvedValueOnce(reply(latest));
    await session.retry(pending.id);
    expect(call.mock.calls[4]).toEqual(call.mock.calls[1]);
    expect(session.getSnapshot()).toMatchObject({
      view: latest,
      status: 'transferred',
      pending: [],
    });
  });

  it('confirms a one-millionth transfer from Paint to Stores without rounding', async () => {
    const session = new AreaSession(context, new MemoryStorage());
    const operation = {
      action: 'transfer',
      source: 'AREA2',
      destination: 'STORES',
      quantity: '0.000001',
      reason: 'Return',
    } as const;
    const after = { ...position, paint: '1.999999', stores: '8.000001' };
    call.mockResolvedValueOnce(reply(view));
    outcome({ ...transferred, operation, after });
    call.mockResolvedValueOnce(
      reply({ ...view, revision: '2', entries_checked: '1', position: after }),
    );
    await session.refresh();
    await session.submit(operation, '1');
    expect(session.getSnapshot()).toMatchObject({ status: 'transferred', pending: [] });
  });

  it.each([
    ['counted', '5'],
    ['matched', '8'],
  ] as const)('rejects a %s outcome that moves stock', async (status, quantity) => {
    const session = new AreaSession(context, new MemoryStorage());
    const operation = { action: 'count', area: 'STORES', quantity, reason: 'Count' } as const;
    call.mockResolvedValueOnce(reply(view));
    outcome({ ...transferred, status, operation });
    call.mockResolvedValueOnce(reply({ ...view, revision: '3', entries_checked: '2' }));
    await session.refresh();
    await session.submit(operation, '1');
    expect(session.getSnapshot().pending).toHaveLength(1);
    expect(session.getSnapshot().status).toBeNull();
  });

  it('rejects a conflict claiming a stock movement', async () => {
    const session = new AreaSession(context, new MemoryStorage());
    call.mockResolvedValueOnce(reply(view));
    outcome({ ...transferred, status: 'stale_revision' }, 409);
    call.mockResolvedValueOnce(reply({ ...view, revision: '3', entries_checked: '3' }));
    await session.refresh();
    await session.submit(transfer, '1');
    expect(session.getSnapshot().pending).toHaveLength(1);
    expect(session.getSnapshot().status).toBeNull();
  });

  it('keeps a rejected overdraw that incorrectly advances the stock revision', async () => {
    const session = new AreaSession(context, new MemoryStorage());
    const operation = { ...transfer, quantity: '8.000001' };
    call.mockResolvedValueOnce(reply(view));
    outcome({ ...transferred, operation, status: 'insufficient_stock', after: position }, 409);
    await session.refresh();
    await session.submit(operation, view.revision);
    expect(call).toHaveBeenCalledTimes(2);
    expect(session.getSnapshot()).toMatchObject({ view: null, status: null });
    expect(session.getSnapshot().pending).toHaveLength(1);
  });

  it.each([
    ['one unit from eight', 'insufficient_stock', '1', 'matching'],
    ['one unit from eight without a journal', 'insufficient_stock', '1', 'empty'],
    ['exactly enough stock', 'insufficient_stock', '8', 'matching'],
    ['destination below limit', 'area_limit', '1', 'matching'],
    ['no recorded rejection', 'insufficient_stock', '8.000001', 'empty'],
    ['zero checked entries', 'insufficient_stock', '8.000001', 'zero'],
    ['different command', 'insufficient_stock', '8.000001', 'other'],
    ['different assertion', 'insufficient_stock', '8.000001', 'changed'],
  ] as const)('retains an unproven rejection (%s)', async (_, status, quantity, proof) => {
    const session = new AreaSession(context, new MemoryStorage());
    const operation = { ...transfer, quantity };
    call.mockResolvedValueOnce(reply(view));
    const recorded = rejectedTransfer(view, operation, status);
    call.mockImplementationOnce(async () => {
      const entry = { ...recorded() };
      if (proof === 'other') entry.command_id = crypto.randomUUID();
      if (proof === 'changed') entry.assertion_id = crypto.randomUUID();
      return reply({
        ...view,
        entries_checked: proof === 'empty' || proof === 'zero' ? '0' : '1',
        history: proof === 'empty' ? [] : [entry],
      });
    });
    await session.refresh();
    await session.submit(operation, '1');
    // A real overdraw must reach the journal check. Impossible claims fail
    // on the reply itself, before the desktop asks for corroboration.
    expect(call.mock.calls.map(([, params]) => params?.method)).toEqual(
      quantity === '8.000001' ? ['GET', 'POST', 'GET'] : ['GET', 'POST'],
    );
    expect(session.getSnapshot()).toMatchObject({ view: null, status: null });
    expect(session.getSnapshot().pending).toHaveLength(1);
  });

  it.each(['unknown_count', 'count_conflict'] as const)(
    'rejects a %s claim that contradicts the open review at the same revision',
    async (status) => {
      const session = new AreaSession(admin, new MemoryStorage());
      call.mockResolvedValueOnce(reply(review));
      const recorded = outcome({ ...adjusted, revision: '2', status, after: position }, 409);
      call.mockImplementationOnce(async () =>
        reply({ ...review, entries_checked: '2', history: [recorded()] }),
      );
      await session.refresh();
      await session.submit(approve, '2');
      expect(session.getSnapshot()).toMatchObject({ view: null, status: null });
      expect(session.getSnapshot().pending).toHaveLength(1);
    },
  );

  it.each([false, true])(
    'requires a prior different intent for a changed-command conflict (different %s)',
    async (different) => {
      const session = new AreaSession(context, new MemoryStorage());
      call.mockResolvedValueOnce(reply(view));
      let id = '';
      call.mockImplementationOnce(async (_method, params) => {
        id = String(params?.commandId);
        return reply(
          { contract: 'pilot-v2', context, status: 'changed_command', entry: null },
          409,
        );
      });
      call.mockImplementationOnce(async () =>
        reply({
          ...view,
          revision: '2',
          entries_checked: '1',
          position: moved,
          history: [
            {
              ...transferred,
              command_id: id,
              operation: different ? { ...transfer, reason: 'Prior request' } : transfer,
            },
          ],
        }),
      );
      await session.refresh();
      await session.submit(transfer, '1');
      expect(session.getSnapshot().status).toBe(different ? 'changed_command' : null);
      expect(session.getSnapshot().pending).toHaveLength(different ? 0 : 1);
    },
  );

  it('confirms an exact destination limit only with its recorded conflict', async () => {
    const session = new AreaSession(context, new MemoryStorage());
    const before = {
      ...position,
      paint: '9999999',
      total_on_hand: '10000010',
      planning_eligible_on_hand: '10000007',
      planning_available: '10000001',
    };
    const operation = { ...transfer, quantity: '1' };
    const paintCount: AreaEntry = {
      ...transferred,
      assertion_id: crypto.randomUUID(),
      command_id: count.count_id,
      operation: { action: 'count', area: 'AREA2', quantity: before.paint, reason: count.reason },
      status: 'counted',
      after: position,
    };
    const approval = { ...adjusted, after: before };
    const latest = {
      ...view,
      revision: '3',
      entries_checked: '2',
      position: before,
      history: [approval, paintCount],
    };
    call.mockResolvedValueOnce(reply(latest));
    const recorded = rejectedTransfer(latest, operation, 'area_limit');
    call.mockImplementationOnce(async () =>
      reply({ ...latest, entries_checked: '3', history: [recorded(), approval], next_before: '2' }),
    );
    await session.refresh();
    await session.submit(operation, latest.revision);
    expect(session.getSnapshot()).toMatchObject({
      view: { revision: latest.revision, entries_checked: '3', position: before },
      status: 'area_limit',
      pending: [],
    });
  });

  it('can confirm an older rejection after later transfers made stock available', async () => {
    const session = new AreaSession(context, new MemoryStorage());
    const operation = {
      ...transfer,
      source: 'AREA2',
      destination: 'STORES',
      quantity: '3',
    } as const;
    call.mockResolvedValueOnce(reply(view)).mockRejectedValueOnce(new Error('Lost reply'));
    await session.refresh();
    await session.submit(operation, '1');
    const [pending] = session.getSnapshot().pending;
    const after = { ...moved, stores: '5.749998', paint: '4.250002' };
    const latest = {
      ...view,
      revision: '3',
      entries_checked: '3',
      position: after,
      history: [
        {
          ...transferred,
          command_id: crypto.randomUUID(),
          expected_revision: '2',
          revision: '3',
          before: moved,
          after,
        },
        transferred,
      ],
      next_before: '2',
    };
    call.mockResolvedValueOnce(reply(latest));
    await session.refresh();
    const recorded = rejectedTransfer(view, operation, 'insufficient_stock');
    call
      .mockResolvedValueOnce(reply(latest))
      .mockImplementationOnce(async () =>
        reply({ ...latest, history: [recorded()], next_before: null }),
      );
    await session.retry(pending.id);
    expect(call).toHaveBeenLastCalledWith(
      'pilot.http',
      expect.objectContaining({ method: 'GET', path: '/inventory-areas/history/2' }),
    );
    expect(session.getSnapshot()).toMatchObject({
      view: latest,
      status: 'insufficient_stock',
      pending: [],
    });
  });

  it.each([
    [
      'dismissal moved stock',
      { status: 'dismissed', operation: { ...approve, action: 'dismiss' } },
    ],
    ['unchanged adjustment', { after: position }],
    ['wrong area', { after: { ...proposed, stores: '6', paint: '1' } }],
    ['wrong Planning projection', { after: { ...proposed, planning_available: '2' } }],
    [
      'different variance',
      {
        after: {
          ...proposed,
          stores: '4',
          total_on_hand: '9',
          planning_eligible_on_hand: '6',
          planning_available: '0',
        },
      },
    ],
  ] as const)('keeps an impossible review unconfirmed (%s)', async (_, change) => {
    const session = new AreaSession(admin, new MemoryStorage());
    const entry = { ...adjusted, ...change };
    call.mockResolvedValueOnce(reply(review));
    outcome(entry);
    call.mockResolvedValueOnce(
      reply({ ...review, revision: '4', entries_checked: '3', count: null }),
    );
    await session.refresh();
    await session.submit(entry.operation, '2');
    expect(session.getSnapshot().pending).toHaveLength(1);
    expect(session.getSnapshot().status).toBeNull();
  });

  it.each([
    { count_id: nil },
    { at: '2026-02-30T12:00:00+00:00' },
    { at: '2026-02-28T12:00:00.1234567+00:00' },
    { at: '2026-02-28T12:00:00+01:00' },
    { at: '2026-02-28T12:00:00' },
    { variance: '3' },
    { expected: '9', variance: '-4' },
    { counted: '4', variance: '-4' },
    { proposed: { ...proposed, stores: '4', paint: '3' } },
    { actor_sid: admin.actor_sid },
  ])('does not enable review of inconsistent count evidence %o', async (change) => {
    const session = new AreaSession(admin, new MemoryStorage());
    call.mockResolvedValueOnce(reply({ ...review, count: { ...count, ...change } }));
    await session.refresh();
    await session.submit(approve, '2');
    expect(session.getSnapshot().view).toBeNull();
    expect(call).toHaveBeenCalledTimes(1);
  });

  it('accepts a reviewed positive adjustment of one millionth in Paint', async () => {
    const session = new AreaSession(admin, new MemoryStorage());
    const after = {
      ...position,
      paint: '2.000001',
      total_on_hand: '13.000001',
      planning_eligible_on_hand: '10.000001',
      planning_available: '4.000001',
    };
    const increase: PendingCount = {
      ...count,
      area: 'AREA2',
      expected: '2',
      counted: '2.000001',
      variance: '0.000001',
      proposed: after,
    };
    call.mockResolvedValueOnce(reply({ ...review, count: increase }));
    outcome({ ...adjusted, after });
    call.mockResolvedValueOnce(
      reply({ ...review, count: null, revision: '3', entries_checked: '2', position: after }),
    );
    await session.refresh();
    await session.submit(approve, '2');
    expect(session.getSnapshot()).toMatchObject({
      status: 'adjusted',
      view: { position: after },
      pending: [],
    });
  });

  it.each(['stable', 'wrong count', 'transfer while paging', 'regressed final read'])(
    'checks the original count and latest balances on approval recovery (%s)',
    async (scenario) => {
      const storage = new MemoryStorage();
      const first = new AreaSession(admin, storage);
      call.mockResolvedValueOnce(reply(review)).mockRejectedValueOnce(new Error('Lost reply'));
      await first.refresh();
      await first.submit(approve, '2');
      const [pending] = first.getSnapshot().pending;
      const recorded: AreaEntry = {
        ...transferred,
        command_id: count.count_id,
        operation: {
          action: 'count',
          area: count.area,
          quantity: scenario === 'wrong count' ? '6' : count.counted,
          reason: count.reason,
        },
        status: 'counted',
        after: position,
      };
      const later = { ...proposed, stores: '3.874999', paint: '3.125001' };
      const current: AreaView = {
        ...review,
        revision: '4',
        entries_checked: '3',
        position: later,
        count: null,
        history: [
          {
            ...transferred,
            expected_revision: '3',
            revision: '4',
            before: proposed,
            after: later,
          },
          { ...adjusted, command_id: pending.id },
        ],
        next_before: '2',
      };
      const reopened = new AreaSession(admin, storage);
      call.mockResolvedValueOnce(reply(current));
      await reopened.refresh();
      outcome(adjusted);
      const concurrent =
        scenario === 'transfer while paging' || scenario === 'regressed final read';
      const after = { ...later, stores: '2.749998', paint: '4.250002' };
      const newest: AreaView = {
        ...current,
        revision: '5',
        entries_checked: '4',
        position: after,
        history: [
          {
            ...transferred,
            command_id: crypto.randomUUID(),
            expected_revision: '4',
            revision: '5',
            before: later,
            after,
          },
          current.history[0],
        ],
        next_before: '3',
      };
      const latest = concurrent ? newest : current;
      call
        .mockResolvedValueOnce(reply(current))
        .mockResolvedValueOnce(reply({ ...latest, history: [recorded], next_before: null }));
      if (concurrent)
        call.mockResolvedValueOnce(reply(scenario === 'regressed final read' ? current : newest));
      await reopened.retry(pending.id);
      expect(call.mock.calls[3]).toEqual(call.mock.calls[1]);
      expect(call).toHaveBeenNthCalledWith(
        6,
        'pilot.http',
        expect.objectContaining({ method: 'GET', path: '/inventory-areas/history/2' }),
      );
      if (concurrent)
        expect(call).toHaveBeenLastCalledWith(
          'pilot.http',
          expect.objectContaining({ method: 'GET', path: '/inventory-areas' }),
        );
      if (scenario === 'stable' || scenario === 'transfer while paging') {
        expect(reopened.getSnapshot()).toMatchObject({
          view: latest,
          status: 'adjusted',
          pending: [],
        });
        expect(storage.length).toBe(0);
      } else {
        expect(reopened.getSnapshot()).toMatchObject({
          view: null,
          status: null,
          pending: [pending],
        });
        expect(storage.length).toBe(1);
        if (scenario === 'regressed final read') {
          call.mockResolvedValueOnce(reply(current));
          await reopened.refresh();
          expect(reopened.getSnapshot().view).toBeNull();
          call.mockResolvedValueOnce(reply(newest));
          await reopened.refresh();
          expect(reopened.getSnapshot()).toMatchObject({ view: newest, pending: [pending] });
        }
      }
    },
  );

  it.each([false, true])(
    'preserves the recovery index at capacity without dispatch (concurrent write %s)',
    async (interleaved) => {
      class SharedStorage extends MemoryStorage {
        override setItem(key: string, value: string) {
          if (interleaved && key.includes(':area-command:')) {
            super.setItem('other-window', 'keep');
          }
          super.setItem(key, value);
        }
      }
      const storage = new SharedStorage();
      const occupied = interleaved ? 999 : 1000;
      for (let i = 0; i < occupied; i++) storage.setItem(String(i), 'keep');
      const session = new AreaSession(context, storage);
      call.mockResolvedValueOnce(reply(view));
      await session.refresh();
      await session.submit(transfer, '1');
      expect(call).toHaveBeenCalledTimes(1);
      expect(session.getSnapshot().storageError).toBe(true);
      expect(storage.length).toBe(1000);
      expect([...storage.values.values()].every((value) => value === 'keep')).toBe(true);
      if (interleaved) expect(storage.getItem('other-window')).toBe('keep');
    },
  );

  it('keeps a damaged nil recovery ID out of dispatch', async () => {
    const storage = new MemoryStorage();
    const session = new AreaSession(context, storage);
    call.mockResolvedValueOnce(reply(view)).mockRejectedValueOnce(new Error('Lost reply'));
    await session.refresh();
    await session.submit(transfer, '1');
    const [pending] = session.getSnapshot().pending;
    const [key] = storage.values.keys();
    storage.removeItem(key);
    storage.setItem(key.replace(pending.id, nil), JSON.stringify({ ...pending, id: nil }));
    const reopened = new AreaSession(context, storage);
    call.mockResolvedValueOnce(reply(view));
    await reopened.refresh();
    await reopened.retry(nil);
    expect(reopened.getSnapshot().storageError).toBe(true);
    expect(call).toHaveBeenCalledTimes(3);
    expect(storage.length).toBe(1);
  });

  it('can load and explicitly retry a lost reply in the last available recovery slot', async () => {
    const storage = new MemoryStorage();
    for (let i = 0; i < 999; i++) storage.setItem(String(i), 'keep');
    const first = new AreaSession(context, storage);
    call.mockResolvedValueOnce(reply(view)).mockRejectedValueOnce(new Error('Lost reply'));
    await first.refresh();
    await first.submit(transfer, '1');
    expect(storage.length).toBe(1000);
    const reopened = new AreaSession(context, storage);
    const [pending] = reopened.getSnapshot().pending;
    call.mockResolvedValueOnce(reply(view)).mockRejectedValueOnce(new Error('Still offline'));
    await reopened.refresh();
    await reopened.retry(pending.id);
    expect(call.mock.calls[3]).toEqual(call.mock.calls[1]);
    expect(reopened.getSnapshot()).toMatchObject({ storageError: false, pending: [pending] });
    expect(storage.length).toBe(1000);
  });

  it.each(['network', 'unavailable', 'malformed'])(
    'offers a read-only refresh after a temporary first read failure (%s)',
    async (failure) => {
      const session = new AreaSession(context, new MemoryStorage());
      if (failure === 'network') call.mockRejectedValueOnce(new Error('Disconnected'));
      else if (failure === 'unavailable')
        call.mockResolvedValueOnce(reply({ error: 'unavailable' }, 503));
      else call.mockResolvedValueOnce(reply({ ...view, position: null }));
      await session.refresh();
      expect(session.getSnapshot()).toMatchObject({
        view: null,
        message: expect.stringMatching(/refresh/i),
        visible: true,
      });
      await session.submit(transfer, '1');
      expect(call).toHaveBeenCalledTimes(1);
      call.mockResolvedValueOnce(reply(view));
      await session.refresh();
      expect(session.getSnapshot()).toMatchObject({ view, message: '', visible: true });
      expect(call.mock.calls.map(([, params]) => params?.method)).toEqual(['GET', 'GET']);
    },
  );

  it.each([
    [403, 'forbidden'],
    [404, 'not_found'],
  ] as const)(
    'hides the panel and denies writes after confirmed %s, including with a retained request',
    async (status, error) => {
      const storage = new MemoryStorage();
      const session = new AreaSession(context, storage);
      call.mockResolvedValueOnce(reply(view)).mockRejectedValueOnce(new Error('Lost reply'));
      await session.refresh();
      await session.submit(transfer, '1');
      const [pending] = session.getSnapshot().pending;
      call.mockResolvedValueOnce(reply({ error }, status));
      await session.refresh();
      expect(session.getSnapshot()).toMatchObject({ view: null, message: '', visible: false });
      await session.retry(pending.id);
      expect(storage.length).toBe(1);
      expect(call).toHaveBeenCalledTimes(3);
    },
  );

  it('reads only the signed pilot context and preserves the server Planning view', async () => {
    const session = new AreaSession(context, new MemoryStorage());
    call.mockResolvedValueOnce(reply(view));
    await session.refresh();
    expect(session.getSnapshot().view).toEqual(view);
    expect(call).toHaveBeenCalledExactlyOnceWith(
      'pilot.http',
      expect.objectContaining({
        method: 'GET',
        path: '/inventory-areas',
        contract: 'pilot-v2',
      }),
    );
    expect(fetch).not.toHaveBeenCalled();
    call.mockResolvedValueOnce(
      reply({ ...view, context: { ...context, actor_sid: 'S-1-5-21-1-2-3-1001' } }),
    );
    await session.refresh();
    expect(session.getSnapshot().view).toBeNull();
    await session.submit(transfer, view.revision);
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('retains an ambiguous transfer, then retries only the original intent and refreshes past its outcome', async () => {
    const storage = new MemoryStorage();
    const session = new AreaSession(context, storage);
    call.mockResolvedValueOnce(reply(view)).mockRejectedValueOnce(new Error('Lost reply'));
    await session.refresh();
    await session.submit(transfer, '1');
    const [original] = session.getSnapshot().pending;
    expect(original.body).toEqual({
      expected_context: context,
      expected_revision: '1',
      part_number: view.part_number,
      operation: transfer,
    });
    const request = call.mock.calls[1];
    expect(request).toEqual([
      'pilot.http',
      expect.objectContaining({
        method: 'POST',
        path: '/inventory-areas',
        contract: 'pilot-v2',
        commandId: original.id,
        body: JSON.stringify(original.body),
      }),
    ]);
    const restarted = new AreaSession(context, storage);
    call.mockResolvedValueOnce(reply(view));
    await restarted.refresh();
    await restarted.submit(transfer, '1');
    expect(call).toHaveBeenCalledTimes(3);
    outcome(transferred);
    call.mockResolvedValueOnce(reply({ ...view, revision: '3', entries_checked: '2' }));
    await restarted.retry(original.id);
    expect(call.mock.calls[3]).toEqual(request);
    expect(restarted.getSnapshot()).toMatchObject({
      view: { revision: '3', position },
      pending: [],
      status: 'transferred',
      busy: false,
    });
    expect(storage.length).toBe(0);
  });

  it('keeps a stale review, invalid quantities and wrong-role actions out of dispatch', async () => {
    const session = new AreaSession(context, new MemoryStorage());
    call.mockResolvedValueOnce(reply({ ...view, count, revision: '2', entries_checked: '1' }));
    await session.refresh();
    expect(session.getSnapshot().view?.count).toEqual(count);
    await session.submit(approve, '2');
    await session.submit(
      { action: 'count', area: 'STORES', quantity: '8', reason: 'New count' },
      '2',
    );
    await session.submit(transfer, '1');
    for (const quantity of ['0', '-2', '1.0000001', '1E+5', '1,999', '0.000000']) {
      await session.submit({ ...transfer, quantity }, '2');
    }
    expect(call).toHaveBeenCalledTimes(1);
    const reviewer = new AreaSession(admin, new MemoryStorage());
    call.mockResolvedValueOnce(
      reply({ ...review, revision: '3', entries_checked: '2', position: moved }),
    );
    await reviewer.refresh();
    expect(reviewer.getSnapshot().view?.count).toEqual(count);
    await reviewer.submit(approve, '3');
    await reviewer.submit(transfer, '3');
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('never retries for another actor, or acknowledges an unrelated reply', async () => {
    const storage = new MemoryStorage();
    const session = new AreaSession(context, storage);
    call.mockResolvedValueOnce(reply(view)).mockResolvedValueOnce(
      reply({
        contract: 'pilot-v2',
        context,
        status: 'transferred',
        entry: { command_id: crypto.randomUUID() },
      }),
    );
    await session.refresh();
    await session.submit(transfer, '1');
    const [saved] = session.getSnapshot().pending;
    const reviewer = new AreaSession(admin, storage);
    call.mockResolvedValueOnce(reply({ ...view, role: 'Administrator', context: admin }));
    await reviewer.refresh();
    await reviewer.retry(saved.id);
    expect(reviewer.getSnapshot().pending).toHaveLength(0);
    call.mockResolvedValueOnce(reply({ ...view, role: 'Administrator' }));
    await session.refresh();
    await session.retry(saved.id);
    expect(call).toHaveBeenCalledTimes(4);
    expect(storage.length).toBe(1);
  });

  it('confirms a stock conflict, shows the latest balances and reads an older history page', async () => {
    const session = new AreaSession(context, new MemoryStorage());
    const fresh = {
      ...view,
      position: moved,
      revision: '2',
      entries_checked: '3',
      next_before: '2',
    };
    call.mockResolvedValueOnce(reply(view));
    const stale: AreaEntry = {
      ...transferred,
      status: 'stale_revision',
      before: moved,
      after: moved,
    };
    const recorded = outcome(stale, 409);
    call.mockImplementationOnce(async () =>
      reply({ ...fresh, history: [recorded(), { ...stale, command_id: crypto.randomUUID() }] }),
    );
    await session.refresh();
    await session.submit(transfer, '1');
    expect(session.getSnapshot()).toMatchObject({
      status: 'stale_revision',
      view: { position: moved, revision: '2', next_before: '2' },
      pending: [],
    });
    call.mockResolvedValueOnce(reply({ ...fresh, history: [transferred], next_before: null }));
    await session.refresh('2');
    expect(call).toHaveBeenLastCalledWith(
      'pilot.http',
      expect.objectContaining({
        method: 'GET',
        path: '/inventory-areas/history/2',
        contract: 'pilot-v2',
      }),
    );
    expect(session.getSnapshot().view?.next_before).toBeNull();
  });

  it('never authorizes changes from a regressed or malformed read', async () => {
    const session = new AreaSession(context, new MemoryStorage());
    call
      .mockResolvedValueOnce(reply({ ...view, revision: '2', entries_checked: '1' }))
      .mockResolvedValueOnce(reply(view))
      .mockResolvedValueOnce(
        reply({
          ...view,
          revision: '3',
          entries_checked: '2',
          count: {
            count_id: crypto.randomUUID(),
            revision: '3',
            area: 'STORES',
            proposed: position,
          },
        }),
      );
    await session.refresh();
    await session.refresh();
    expect(session.getSnapshot().view).toBeNull();
    await session.refresh();
    expect(session.getSnapshot().view).toBeNull();
    await session.submit(transfer, '3');
    expect(call).toHaveBeenCalledTimes(3);
  });
});
