import { sourceKind } from './engineeringBomLines';
import { readBomWorkspace } from './engineeringWorkspaceClient';
import { ExcelExportProblem, type ExcelCell, type ExcelWorkbook } from './excelWorkbook';
import type { BomCatalogPage, BomCatalogRow, DiscoverBoms } from './generated/types.gen';

export function catalogStatus(row: BomCatalogRow) {
  if (row.status === 'source') return row.has_source === false ? 'No BOM yet' : 'pc/MRP BOM';
  return row.status.charAt(0).toUpperCase() + row.status.slice(1);
}

function fields(row: BomCatalogRow) {
  return [
    row.part_number,
    row.description,
    row.part_category,
    sourceKind(row.part_kind),
    row.source_revision,
    catalogStatus(row),
    row.revision_label ?? '',
  ];
}

export async function catalogWorkbook(
  authority: Parameters<typeof readBomWorkspace>[0],
  criteria: Omit<DiscoverBoms, 'action' | 'limit' | 'offset'>,
  visible: BomCatalogPage | null,
  start: number,
  signal: AbortSignal,
  progress: (done: number, total: number) => void,
): Promise<ExcelWorkbook> {
  signal.throwIfAborted();
  const rows: ExcelCell[][] = [];
  const seen = new Set<string>();
  const first = visible
    ? undefined
    : await readBomWorkspace(
        authority,
        { action: 'discover', ...criteria, offset: 0, limit: 200 },
        signal,
      );
  signal.throwIfAborted();
  const total = (visible ?? first)!.total;
  if (!Number.isSafeInteger(total) || total < 1 || total > 100_000)
    throw new ExcelExportProblem('Filter the catalog to between 1 and 100,000 rows to export.');
  const changed = new ExcelExportProblem(
    'The BOM catalog changed. Refresh the results before exporting.',
  );
  while (rows.length < total) {
    signal.throwIfAborted();
    const limit = Math.min(200, total - rows.length);
    const page =
      (!rows.length && first) ||
      (await readBomWorkspace(
        authority,
        { action: 'discover', ...criteria, offset: rows.length, limit },
        signal,
      ));
    signal.throwIfAborted();
    if (page.total !== total || page.rows.length !== limit) throw changed;
    for (const row of page.rows) {
      const current = visible?.rows[rows.length - start];
      const values = fields(row);
      if (
        !row.part_number ||
        seen.has(row.part_number) ||
        (current &&
          (current.draft_revision !== row.draft_revision ||
            fields(current).some((s, i) => s !== values[i])))
      )
        throw changed;
      seen.add(row.part_number);
      rows.push(values);
    }
    progress(rows.length, total);
    signal.throwIfAborted();
  }
  return {
    name: 'BOM catalog',
    sheets: [
      {
        name: 'BOM catalog',
        columns: [
          'Part number',
          'Description',
          'Part type',
          'pc/MRP kind',
          'Source revision',
          'Status',
          'Revision',
        ],
        rows,
      },
      {
        name: 'Selection',
        columns: ['Field', 'Value'],
        rows: [
          ['Results', total],
          ['Search', criteria.query ?? ''],
          ['Scope', criteria.filter ?? 'all'],
          ['Type', criteria.category || 'All'],
          ['Status', criteria.status ?? 'All'],
          [
            'Sort',
            (criteria.sort === 'description' ? 'Description' : 'Part number') +
              (criteria.descending ? ' descending' : ' ascending'),
          ],
        ],
      },
    ],
  };
}
