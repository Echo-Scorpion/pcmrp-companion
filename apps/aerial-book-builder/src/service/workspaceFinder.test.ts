import { describe, expect, it, vi, beforeEach } from 'vitest';
import { lookupWorkspace, searchOpenSalesOrders } from './client';
import { readBomWorkspace } from './engineeringWorkspaceClient';
import { lookupInventory } from './inventoryLookup';
import type { UserAccessResponse } from './generated/types.gen';
import { findReferences, readAttention } from './workspaceFinder';
vi.mock('./client', () => ({ lookupWorkspace: vi.fn(), searchOpenSalesOrders: vi.fn() }));
vi.mock('./engineeringWorkspaceClient', () => ({ readBomWorkspace: vi.fn() }));
vi.mock('./inventoryLookup', () => ({
  lookupInventory: vi.fn(),
  exactPartQuery: (x: string) => ({ part: x }),
}));
const context = { actor_sid: 'Pat', instance_id: 'one' };
const access: UserAccessResponse = {
  contract: 'companion-v1',
  context,
  role: 'Operator',
  permissions: {
    manage_part_types: false,
    manage_users: false,
    submit_suggestions: false,
    assign_part_types: false,
    purchasing: true,
    approve_purchases: true,
    release_boms: false,
    edit_bom_drafts: true,
  },
  systems: { revision: '1', enabled: [], supervised: [] },
};
const receipt = (data: object) => ({
  response: { status: 200 },
  data: { contract: 'companion-v1', context, ...data },
});
const failed = vi.fn();
const handler = (id: string, owner = access) =>
  findReferences(id, owner, failed, new AbortController().signal);
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(lookupWorkspace).mockResolvedValue(
    receipt({
      matches: [
        { kind: 'purchase', number: '0042', id: '8', description: 'Supply' },
        { kind: 'purchase', number: '00420', id: '48', description: 'No match' },
      ],
      attention: [
        { queue: 'ecn_send', count: 5 },
        { queue: 'approval', count: 3 },
      ],
    }) as never,
  );
  vi.mocked(lookupInventory).mockResolvedValue({
    result: { items: [{ partno: '0042', descript: 'Plate' }] },
  } as never);
  vi.mocked(searchOpenSalesOrders).mockResolvedValue(
    receipt({
      result: {
        items: [
          { sales_order: '0042', part_number: 'TEST' },
          { sales_order: '0042', part_number: 'TEST2' },
          { sales_order: '00420' },
        ],
      },
    }) as never,
  );
  vi.mocked(readBomWorkspace).mockResolvedValue({
    rows: [{ part_number: '0042', description: 'Plate' }],
  } as never);
});
describe('exact record lookup', () => {
  it('keeps typed purchase and quote prefixes exact across numeric boundaries and mixed replies', async () => {
    const failures: string[] = [];
    for (const number of [
      '0',
      '1',
      '0001',
      '42',
      '9223372036854775807',
      '9223372036854775808',
      '12345678901234567890',
    ]) {
      for (const prefix of ['', 'po-', 'PO #', 'rfq', 'Quote ']) {
        const identifier = prefix + number;
        const validInternal = ['1', '42', '9223372036854775807'].includes(number);
        const purchase = { kind: 'purchase', number, id: '4', description: 'Order' };
        const quote = { kind: 'quote', number, id: number, description: 'Quote' };
        const noise = [
          { ...quote, id: '12', description: 'Different request' },
          { ...purchase, number: number + '0', description: 'Similar order' },
          { ...purchase, id: '9223372036854775808', description: 'Invalid key' },
          { ...purchase, id: '04', description: 'Invalid key' },
        ];
        const expected = [];
        if (number.length <= 19 && ['', 'po-', 'PO #'].includes(prefix)) expected.push('Order');
        if (validInternal && ['', 'rfq', 'Quote '].includes(prefix)) expected.push('Quote');
        for (const rows of [
          [purchase, ...noise, quote],
          [quote, ...noise, purchase],
        ]) {
          vi.mocked(lookupWorkspace).mockResolvedValue(receipt({ matches: rows }) as never);
          const result = await handler(' ' + identifier + ' ');
          const actual = result.matches.map((m) => m.description).sort();
          if (actual.join() !== expected.join() || result.unavailable.length)
            failures.push(
              JSON.stringify({ identifier, actual, expected, unavailable: result.unavailable }),
            );
        }
      }
    }
    expect(failures.slice(0, 5)).toEqual([]);
  });

  it('separates every combination of partial lookup failures from revoked identity and cancelled work', async () => {
    const sources = ['Inventory', 'Sales orders', 'BOMs', 'Purchasing'];
    const kinds = ['part', 'sales', 'bom', 'purchase'];
    for (let mask = 0; mask < 16; mask++) {
      const interrupted = new Error('offline');
      if (mask & 1) vi.mocked(lookupInventory).mockRejectedValueOnce(interrupted);
      if (mask & 2) vi.mocked(searchOpenSalesOrders).mockRejectedValueOnce(interrupted);
      if (mask & 4) vi.mocked(readBomWorkspace).mockRejectedValueOnce(interrupted);
      if (mask & 8) vi.mocked(lookupWorkspace).mockRejectedValueOnce(interrupted);
      const response = await handler('0042');
      expect(response.unavailable).toEqual(sources.filter((_, i) => mask & (1 << i)));
      expect(response.matches.map((m) => m.kind)).toEqual(
        kinds.filter((_, i) => !(mask & (1 << i))),
      );
      expect(failed).not.toHaveBeenCalled();
    }

    for (const problem of [
      { response: { status: 401 } },
      { response: { status: 403 } },
      receipt({ context: { ...context, actor_sid: 'Changed' } }),
      receipt({ context: { ...context, instance_id: 'Changed' } }),
    ]) {
      for (const revoked of [1, 2, 3]) {
        failed.mockClear();
        if (revoked & 1) vi.mocked(searchOpenSalesOrders).mockResolvedValueOnce(problem as never);
        if (revoked & 2) vi.mocked(lookupWorkspace).mockResolvedValueOnce(problem as never);
        expect(await handler('0042')).toEqual({ matches: [], unavailable: ['Access changed'] });
        expect(failed).toHaveBeenCalledOnce();
      }
    }
    for (const early of [true, false]) {
      vi.clearAllMocks();
      const ctrl = new AbortController();
      if (early) ctrl.abort();
      const pending = findReferences('0042', access, failed, ctrl.signal);
      if (!early) ctrl.abort();
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      expect(failed).not.toHaveBeenCalled();
      if (early)
        for (const source of [
          lookupInventory,
          searchOpenSalesOrders,
          readBomWorkspace,
          lookupWorkspace,
        ])
          expect(source).not.toHaveBeenCalled();
    }
  });

  it('keeps leading zeros, groups the same number by kind and suppresses partial matches', async () => {
    const found = await handler(' 0042 ');
    expect(found.matches.map((row) => row.kind).sort()).toEqual([
      'bom',
      'part',
      'purchase',
      'sales',
    ]);
    expect(found.matches.find((row) => row.kind === 'purchase')?.id).toBe('8');
    expect(found.matches.every((row) => row.number === '0042')).toBe(true);
    expect(found.unavailable).toHaveLength(0);
  });
  it('does not fetch purchasing data or disclose denied queues after permission loss', async () => {
    const limited = {
      ...access,
      permissions: { ...access.permissions, purchasing: false, edit_bom_drafts: false },
    };
    expect((await handler('0042', limited)).matches.some((r) => r.kind === 'purchase')).toBe(false);
    expect(lookupWorkspace).not.toHaveBeenCalled();
    expect(await readAttention(access, failed, new AbortController().signal)).toEqual([
      { queue: 'approval', count: 3 },
    ]);
  });
  it('aborts a stale search when another identity answers and never treats a failed lookup as zero', async () => {
    vi.mocked(searchOpenSalesOrders).mockResolvedValue(
      receipt({ context: { ...context, actor_sid: 'Someone else' } }) as never,
    );
    const result = await handler('0042');
    expect(failed).toHaveBeenCalledOnce();
    expect(result.matches).toEqual([]);
    vi.mocked(searchOpenSalesOrders).mockRejectedValue(new Error('unavailable'));
    expect((await handler('0042')).unavailable).toContain('Sales orders');
  });
});
