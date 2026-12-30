import { sameContext } from '../lib/remoteProtocol';
import { queryInventory } from './client';
import type { InventoryQuery, InventoryResponse } from './generated/types.gen';

export type LookupOwner = Pick<InventoryResponse, 'context' | 'role'>;

export async function lookupInventory(
  criteria: InventoryQuery,
  owner: LookupOwner,
  onAccessLost: () => void,
  signal: AbortSignal,
) {
  const reply = await queryInventory({
    headers: { 'X-PCMRP-Contract': 'companion-v1' },
    body: criteria,
    signal,
  });
  signal.throwIfAborted();
  const data = reply.data;
  if (
    [401, 403].includes(reply.response?.status ?? 0) ||
    (data && (!sameContext(data.context, owner.context) || data.role !== owner.role))
  ) {
    onAccessLost();
    throw new Error('Access to inventory changed.');
  }
  if (!data || reply.response?.status !== 200 || data.contract !== 'companion-v1')
    throw new Error('Inventory could not be loaded. Try again.');
  return data;
}

export function exactPartQuery(part: string): InventoryQuery {
  return {
    column_filters: { partno: { type: 'set', values: [part.trim().toUpperCase()] } },
    limit: 1,
    include_purchase_sizing: true,
  };
}

export function invalidStockRange(query: InventoryQuery) {
  return Object.values(query.column_filters ?? {}).some(
    (f) => f.type === 'numeric' && f.min != null && f.max != null && f.min > f.max,
  );
}
