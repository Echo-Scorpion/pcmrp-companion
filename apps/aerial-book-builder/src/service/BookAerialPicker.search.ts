import { compileSearch } from '../lib/search';
import { sameContext } from '../lib/remoteProtocol';
import {
  queryInventory,
  readReportComponents,
  searchOpenSalesOrders,
  searchServiceAssemblies,
} from './client';
import type { InventoryRow, SalesOrderResponse, ServiceContext } from './generated/types.gen';
import { validIndividualPart } from './individualIdentity';
import { readAssemblyPage } from './individualProtocol';

// Matches ProductionSelections.classify_sales_part. The parity test reads the Python domain list.
export const aerialPrefixes = [
  'UTLN',
  'UTLI',
  'UVN',
  'UVI',
  'UJI',
  'UJN',
  'UTN',
  'UTI',
  'ARP',
  'ASC',
  'ASP',
];
type BookRoot = { partno: string; descript: string };
export type BookRootMatches = { items: BookRoot[]; hasMore: boolean; generation: string };
const headers = { 'X-PCMRP-Contract': 'companion-v1' } as const;
const visibleLimit = 25;

export async function searchBookRoots(
  query: string,
  context: ServiceContext,
  signal: AbortSignal,
): Promise<BookRootMatches> {
  const needle = query.trim().toUpperCase();
  const matches = compileSearch(query);
  const isAerial = (number: string) => aerialPrefixes.some((prefix) => number.startsWith(prefix));
  const [assemblyReply, inventoryReply] = await Promise.all([
    searchServiceAssemblies({
      headers,
      body: { query, offset: 0, limit: visibleLimit + 1 },
      signal,
    }),
    queryInventory({ headers, body: { search: query, offset: 0, limit: 100 }, signal }),
  ]);
  const assembly = readAssemblyPage(assemblyReply.data, context.instance_id);
  const roots = new Map<string, BookRoot>();
  const sales = new Map<string, string>();
  function verify<
    T extends Pick<
      SalesOrderResponse,
      'contract' | 'context' | 'generation_id' | 'policy_revision'
    >,
  >(page: T | undefined): T {
    signal.throwIfAborted();
    if (
      !page ||
      page.contract !== 'companion-v1' ||
      !sameContext(page.context, context) ||
      page.generation_id !== assembly.generation_id ||
      page.policy_revision !== assembly.policy_revision
    )
      throw new Error('The source changed while searching for Book parts.');
    return page;
  }
  verify(assembly);
  function add(part: string, description: string | null) {
    const number = part.trim().toUpperCase();
    if (validIndividualPart(number))
      roots.set(number, {
        partno: number,
        descript: description?.trim() || sales.get(number) || '',
      });
  }
  for (const row of assembly.result.items) add(row.partno, row.descript);

  // Sales returns the other lines of a matching order too. A sales description may differ
  // from its inventory master, or refer to a master that has since been removed.
  const ordersReply = await searchOpenSalesOrders({
    headers,
    body: { query, offset: 0, limit: 500 },
    signal,
  });
  const orderPage = verify(ordersReply.data).result;
  for (const row of orderPage.items) {
    const number = row.part_number.trim().toUpperCase();
    if (validIndividualPart(number) && isAerial(number) && matches(number, row.description))
      sales.set(number, row.description);
  }

  // Keep typeahead bounded even when one letter matches the whole inventory. Check
  // exact identity separately so an exact aerial or BOM outside the sample still wins.
  const stockPage = verify(inventoryReply.data).result;
  const moreStock = stockPage.items.length < stockPage.total;
  const masters = new Map<string, InventoryRow>();
  for (const row of stockPage.items) masters.set(row.partno.trim().toUpperCase(), row);
  const missing = new Set(
    [...sales.keys()].filter((part) => !masters.has(part) && !roots.has(part)),
  );
  if (
    moreStock &&
    !/[&*%]/.test(query) &&
    validIndividualPart(needle) &&
    !masters.has(needle) &&
    !roots.has(needle)
  )
    missing.add(needle);
  const ids = [...missing];
  for (let offset = 0; offset < ids.length; offset += 500) {
    const values = ids.slice(offset, offset + 500);
    const reply = await queryInventory({
      headers,
      body: { column_filters: { partno: { type: 'set', values } }, limit: values.length },
      signal,
    });
    const permitted = new Set(values);
    for (const row of verify(reply.data).result.items) {
      const part = row.partno.trim().toUpperCase();
      if (permitted.has(part)) masters.set(part, row);
    }
  }
  for (const [part, row] of masters) if (isAerial(part)) add(part, row.descript);
  const exact = masters.get(needle);
  if (exact && !roots.has(needle)) {
    const reply = await readReportComponents({ headers, body: { part_number: needle }, signal });
    if (verify(reply.data).result.total > 0) add(needle, exact.descript);
  }
  const rank = (row: BookRoot) =>
    row.partno === needle ? 0 : row.partno.startsWith(needle) ? 1 : sales.has(row.partno) ? 2 : 3;
  const items = [...roots.values()].sort(
    (a, b) => rank(a) - rank(b) || a.partno.localeCompare(b.partno),
  );
  return {
    items: items.slice(0, visibleLimit),
    generation: assembly.generation_id,
    hasMore:
      items.length > visibleLimit ||
      moreStock ||
      orderPage.total > orderPage.items.length ||
      assembly.result.total > assembly.result.items.length,
  };
}
