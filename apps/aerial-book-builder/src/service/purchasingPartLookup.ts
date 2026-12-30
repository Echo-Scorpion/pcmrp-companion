import { planningPartNumber } from './deliveryEvidence';
import type { InventoryQuery, InventoryResponse, InventoryRow } from './generated/types.gen';
import { completePurchasingRow, planningBasis, readPurchasingPage } from './purchasingPlan';

export async function readPurchasingPart(
  partNumber: string,
  view: InventoryResponse,
  basis: string,
  signal: AbortSignal,
  onAccessLost: () => void,
): Promise<InventoryRow | null> {
  const number = planningPartNumber(partNumber);
  if (!number || number.length > 256) return null;
  const invalid = 'The service returned an incomplete or mismatched part. Try the lookup again.';
  async function read(query: InventoryQuery & { limit: number }) {
    const page = await readPurchasingPage(query, view, signal, onAccessLost);
    if (planningBasis(page) !== basis)
      throw new Error('The purchasing plan changed. Refresh it and look up the part again.');
    const { items, total } = page.result;
    if (
      !Number.isSafeInteger(total) ||
      total < 0 ||
      !Array.isArray(items) ||
      items.length !== Math.min(query.limit, total - (query.offset ?? 0))
    )
      throw new Error(invalid);
    return page.result;
  }

  const literal = await read({
    column_filters: { partno: { type: 'set', values: [number] } },
    limit: 1,
  });
  if (literal.total) {
    const [row] = literal.items;
    if (
      literal.total !== 1 ||
      planningPartNumber(row?.partno) !== number ||
      !completePurchasingRow(row)
    )
      throw new Error(invalid);
    return row;
  }

  // Set filters compare the displayed spelling. Search can recover that spelling
  // after a miss, but even a single result may be a description or a longer part.
  // Leave space for escaping every search operator within the 256-character limit.
  const search = Array.from(number)
    .slice(0, 128)
    .join('')
    .replace(/[&*%_\\]/gu, '\\$&');
  const limit = 500;
  let count: number | undefined;
  let match: InventoryRow | null = null;
  for (let offset = 0; ; offset += limit) {
    const { items, total } = await read({ search, limit, offset });
    count ??= total;
    if (total !== count) throw new Error(invalid);
    for (const row of items) {
      if (planningPartNumber(row?.partno) !== number) continue;
      if (match || !completePurchasingRow(row)) throw new Error(invalid);
      match = row;
    }
    if (offset + items.length === total) return match;
  }
}
