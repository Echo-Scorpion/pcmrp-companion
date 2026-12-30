import type { UiKey } from './interfaceLanguage';
import { UiFailure } from './interfaceLanguage/issue';
import { counter, sameContext } from '../lib/remoteProtocol';
import { lookupWorkspace, searchOpenSalesOrders } from './client';
import { exactPartQuery, lookupInventory } from './inventoryLookup';
import { readBomWorkspace } from './engineeringWorkspaceClient';
import { allowedShortcut, queueShortcut } from './workspaceShortcuts';
import type { UserAccessResponse, WorkspaceMatch, ActionCount } from './generated/types.gen';

const headers = { 'X-PCMRP-Contract': 'companion-v1' } as const;
export type RecordMatch =
  | WorkspaceMatch
  | { kind: 'part' | 'sales' | 'bom'; id: string; number: string; description: string };
export type FindResult = { matches: RecordMatch[]; unavailable: UiKey[] };
export const recordLabel = {
  part: 'Inventory',
  sales: 'Open sales order',
  purchase: 'Purchase order',
  quote: 'Supplier quote',
  bom: 'Bill of materials',
} as const;

async function businessLookup(
  identifier: string,
  access: UserAccessResponse,
  lost: () => void,
  signal: AbortSignal,
) {
  const { data, response } = await lookupWorkspace({ headers, body: { identifier }, signal });
  signal.throwIfAborted();
  if (
    response?.status === 403 ||
    response?.status === 401 ||
    (data && !sameContext(access.context, data.context))
  ) {
    lost();
    throw new UiFailure('Access changed');
  }
  if (!data || response?.status !== 200 || data.contract !== 'companion-v1')
    throw new UiFailure('Workspace lookup failed');
  return data;
}

export async function readAttention(
  access: UserAccessResponse,
  lost: () => void,
  signal: AbortSignal,
): Promise<ActionCount[]> {
  if (!access.systems) return [];
  const { attention } = await businessLookup('', access, lost, signal);
  return attention.filter(
    (item) =>
      item.count > 0 &&
      Number.isSafeInteger(item.count) &&
      allowedShortcut(queueShortcut(item.queue), access),
  );
}

export async function findReferences(
  input: string,
  access: UserAccessResponse,
  onLost: () => void,
  signal: AbortSignal,
): Promise<FindResult> {
  signal.throwIfAborted();
  const identifier = input.trim().toUpperCase();
  if (!identifier || identifier.length > 256) return { matches: [], unavailable: [] };
  let revoked = false;
  function lost() {
    if (!revoked && !signal.aborted) {
      revoked = true;
      onLost();
    }
  }
  const checks: { label: UiKey; load: () => Promise<RecordMatch[]> }[] = [];
  const order = identifier.replace(/^S\/?O[ #:-]+/, '');
  checks.push({
    label: 'Inventory',
    load: async () => {
      const data = await lookupInventory(exactPartQuery(identifier), access, lost, signal);
      return data.result.items
        .filter((row) => row.partno.toUpperCase() === identifier)
        .map((row) => ({
          kind: 'part',
          id: row.partno,
          number: row.partno,
          description: row.descript || 'Inventory part',
        }));
    },
  });
  checks.push({
    label: 'Sales orders',
    load: async () => {
      const { data, response } = await searchOpenSalesOrders({
        headers,
        signal,
        body: { query: order, offset: 0, limit: 100 },
      });
      signal.throwIfAborted();
      if (
        response?.status === 403 ||
        response?.status === 401 ||
        (data && !sameContext(access.context, data.context))
      )
        lost();
      if (revoked || !data || response?.status !== 200 || data.contract !== 'companion-v1')
        throw new Error();
      const lines = data.result.items.filter((row) => row.sales_order.toUpperCase() === order);
      if (!lines.length && data.result.total > data.result.items.length)
        throw new UiFailure('Limit the lookup');
      if (!lines.length) return [];
      const first = lines[0];
      return [
        {
          kind: 'sales',
          id: first.sales_order,
          number: first.sales_order,
          description: first.part_number + ' · ' + (first.description || 'View lines'),
        },
      ];
    },
  });
  if (
    access.role === 'Administrator' ||
    access.permissions.edit_bom_drafts === true ||
    access.permissions.release_boms === true
  ) {
    checks.push({
      label: 'BOMs',
      load: async () => {
        const data = await readBomWorkspace(
          { context: access.context, onAccessLost: lost },
          { action: 'discover', query: identifier, offset: 0, limit: 100, filter: 'all' },
          signal,
        );
        const rows = data.rows.filter((r) => r.part_number.toUpperCase() === identifier);
        if (!rows.length && data.total > data.rows.length) throw new UiFailure('Limit the lookup');
        return rows.map((row) => ({
          kind: 'bom',
          id: row.part_number,
          number: row.part_number,
          description: row.description,
        }));
      },
    });
  }
  const reference = /^(?:(PO|RFQ|QUOTE)\s*[-#]?\s*)?([0-9]{1,19})$/.exec(identifier);
  if (reference && access.systems && allowedShortcut({ page: 'purchase-orders' }, access)) {
    const [, prefix, number] = reference;
    checks.push({
      label: 'Purchasing',
      load: async () => {
        const result = await businessLookup(identifier, access, lost, signal);
        // Quote requests use the internal ID. A purchase order may also
        // match its printed number, including leading zeros.
        return result.matches.filter((item) => {
          if (!counter(item.id)) return false;
          if (item.kind === 'quote')
            return prefix !== 'PO' && item.id === number && item.number === number;
          return (
            item.kind === 'purchase' &&
            (!prefix || prefix === 'PO') &&
            (item.id === number || item.number === number)
          );
        });
      },
    });
  }
  const results = await Promise.allSettled(checks.map((check) => check.load()));
  signal.throwIfAborted();
  if (revoked) return { matches: [], unavailable: ['Access changed'] };
  const unavailable: UiKey[] = [],
    matches: RecordMatch[] = [];
  results.forEach((result, index) => {
    if (result.status === 'fulfilled') matches.push(...result.value);
    else unavailable.push(checks[index].label);
  });
  return { matches, unavailable };
}
