import { UiFailure } from './interfaceLanguage/issue';
import type { LeanVersion } from './generated/types.gen';
import { loadSelection, printLimit } from './kanbanBatch';
import type { LeanOwner } from './leanClient';
import {
  kanban,
  type Card,
  type CardQuery,
  type ReleasedCard,
  type PrintRecord,
  type Publication,
} from './kanbanClient';
import { ExcelExportProblem, type ExcelWorkbook, type ExcelSheet } from './excelWorkbook';
import {
  bulkHeaders,
  cardCode,
  labelStatus,
  printNames,
  refillNames,
  sourceNames,
  targetNames,
  verifySelection,
} from './kanbanCards';
import { parseTable } from './bomChangePreview';
import { refillProgress } from './kanbanProgress';

function fields(card: Card) {
  const design = card.design;
  return [
    card.card_id,
    card.part_number,
    card.description ?? null,
    card.stock_unit,
    Number(card.trigger),
    Number(card.refill),
    card.area,
    card.bin,
    card.second_bin ?? null,
    sourceNames[card.source_kind],
    card.source,
    card.order_quantity ? Number(card.order_quantity) : null,
    card.order_unit ?? null,
    card.lead_days ?? null,
    card.procedure_id ?? null,
    design?.tags?.join(', ') ?? null,
    design?.template === 'write_on' ? 'Write-on' : 'Standard',
    design?.color ?? 'auto',
    design?.item_code ?? null,
    design?.barcode ?? null,
    design?.code128 ?? null,
    design?.barcode_on_bins ? 'Yes' : null,
    card.second_procedure_id ?? null,
    design?.custom_field_1 ?? null,
    design?.custom_field_2 ?? null,
    design?.print_language ?? null,
    design?.header_color ?? null,
    design?.header_text_color ?? null,
  ];
}
export const sampleSheet: ExcelWorkbook = {
  name: 'Kanban import example',
  sheets: [
    {
      name: 'Cards',
      columns: bulkHeaders,
      rows: [
        [
          'BIN-24',
          'CLIP-24',
          'Retaining clip',
          'EA',
          20,
          40,
          'Bay 4',
          'A1',
          'A2',
          'Buy',
          'Practice Supply',
          2,
          'BOX',
          5,
          null,
          'Assembly, Clips',
          'Write-on',
          'blue',
          'C-24',
          'CLIP-24',
          null,
          null,
          null,
          'Jig 193',
          '0012',
          'en',
          '#CDEFBC',
          'black',
        ],
        [
          'BIN-25',
          'CLIP-25',
          'Spare clip',
          'EA',
          10,
          30,
          'Bay 4',
          'B3',
          null,
          'Move',
          'Stores',
          null,
          null,
          1,
          null,
          'Assembly',
          'Standard',
          'green',
          null,
          null,
          'Clip/a-25',
          'Yes',
          null,
          null,
          null,
          null,
          null,
          null,
        ],
      ],
    },
  ],
};
export function kanbanWorkbook(rows: ReleasedCard[]): ExcelWorkbook {
  const status: ExcelSheet = {
    name: 'Status',
    columns: [
      'Card ID',
      'Version',
      'Changed at',
      'Card',
      'Label',
      'Pull QR action',
      'Pull code',
      'Request',
      'Signal',
      'Requested at',
      'Last action',
      'Reference',
      'Expected',
      'Order revision',
      'PO',
      'Line',
      'Open at link',
      'Stock unit',
      'Promised',
      'Split promise',
      'Reason',
      'Request quantity',
      'Placed total',
      'Still needed',
      'Placed at last action',
    ],
    rows: rows.map(({ card, refill, version, ...row }) => {
      const target = card.design?.qr_target ?? 'refill';
      const balance = refillProgress(card, refill);
      return [
        card.card_id,
        version,
        row.changed_at,
        card.retired ? 'Retired' : 'Active',
        card.retired ? null : printNames[labelStatus({ ...row, card, refill, version })],
        targetNames[target],
        cardCode(card.card_id, version, target),
        refill ? [card.card_id, version, refill.request].join('/') : null,
        refill ? refillNames[refill.state] : null,
        row.requested_at ?? null,
        row.event_at,
        refill?.reference ?? null,
        refill?.expected_date ?? null,
        refill?.line?.revision ?? null,
        refill?.line?.po_number ?? null,
        refill?.line?.line_number ?? null,
        refill?.line?.open_quantity ?? null,
        card.stock_unit,
        refill?.line?.promised_date ?? null,
        refill?.line ? (refill.line.split ? 'Yes' : 'No') : null,
        refill?.reason ?? null,
        balance ? Number(balance.requested) : null,
        balance ? Number(balance.placed) : null,
        balance && refill?.state !== 'cancelled' ? Number(balance.remaining) : null,
        balance && refill?.placed_quantity ? Number(refill.placed_quantity) : null,
      ];
    }),
  };
  return {
    name: 'Kanban cards',
    sheets: [
      { name: 'Cards', columns: bulkHeaders, rows: rows.map((row) => fields(row.card)) },
      status,
    ],
  };
}
export async function exportCards(
  owner: LeanOwner,
  filter: Omit<CardQuery, 'expected_context'>,
  selection: LeanVersion[],
  signal: AbortSignal,
  progress: (done: number, total: number) => void,
) {
  if (selection.length > printLimit) {
    const { items } = await loadSelection(owner, { selection }, signal);
    progress(items.length, items.length);
    return kanbanWorkbook(items);
  }
  const values: ReleasedCard[] = [];
  const seen = new Set<string>();
  const query = selection.length
    ? { show: 'all' as const, card_ids: selection.map((item) => item.key) }
    : filter;
  let offset: number | null = 0;
  let total: number | undefined;
  let revision: string | undefined;
  do {
    const page = await kanban.cards(owner, { ...query, offset, summary_only: true }, signal);
    if (
      (total !== undefined && total !== page.total) ||
      (revision !== undefined && revision !== page.access?.revision) ||
      (page.next_offset !== null && page.next_offset <= offset)
    )
      throw new ExcelExportProblem(
        new UiFailure('The card list changed. Refresh and export again.'),
      );
    total = page.total;
    revision = page.access?.revision;
    for (const row of page.items) {
      if (seen.has(row.card.card_id))
        throw new ExcelExportProblem(
          new UiFailure('Card order changed. Refresh and export again.'),
        );
      seen.add(row.card.card_id);
      values.push(row);
    }
    if ((total ?? values.length) > 20000)
      throw new ExcelExportProblem(new UiFailure('Narrow the list to 20,000 cards or fewer.'));
    progress(values.length, total ?? values.length);
    offset = page.next_offset;
  } while (offset !== null);
  if (!values.length || (total != null && values.length !== total))
    throw new ExcelExportProblem(
      new UiFailure('Refresh the cards and check the filters before exporting.'),
    );
  try {
    return kanbanWorkbook(selection.length ? verifySelection(selection, values) : values);
  } catch {
    throw new ExcelExportProblem(
      new UiFailure('A selected version changed. Refresh and select it again.'),
    );
  }
}

export async function exportVersions(owner: LeanOwner, id: string, signal: AbortSignal) {
  let offset: number | null = 0;
  const versions: Publication[] = [];
  const prints: PrintRecord[] = [];
  do {
    const page = await kanban.desk(owner, { view: 'history', card_id: id, offset }, signal);
    versions.push(...page.versions);
    prints.push(...page.prints);
    if (
      (page.next_offset !== null && page.next_offset <= offset) ||
      versions.length + prints.length > 20000
    )
      throw new ExcelExportProblem(new UiFailure('The history is too large for one workbook.'));
    offset = page.next_offset;
  } while (offset !== null);
  if (!versions.length || new Set(versions.map((v) => v.version)).size !== versions.length)
    throw new ExcelExportProblem(
      new UiFailure('The history changed. Reopen the card and export again.'),
    );
  return {
    name: 'Kanban ' + id + ' history',
    sheets: [
      {
        name: 'Versions',
        columns: [
          'Version',
          'When',
          'Author',
          'Change',
          'Reviewer',
          'Decision note',
          ...bulkHeaders,
        ],
        rows: versions.map((v) => [
          v.version,
          v.changed_at,
          v.author_name ?? v.author,
          v.note,
          v.reviewer_name ?? v.reviewer,
          v.review_note,
          ...fields(v.card),
        ]),
      },
      {
        name: 'Print activity',
        columns: ['Version', 'When', 'By', 'Action', 'Size', 'Layout'],
        rows: prints.map((p) => [
          p.version,
          p.recorded_at,
          p.actor_name ?? p.actor,
          p.action,
          p.size,
          p.layout,
        ]),
      },
    ],
  } satisfies ExcelWorkbook;
}

export async function importCards(file: File) {
  if (file.size > 2_000_000)
    throw new UiFailure('Use a spreadsheet under 2 MB with up to 100 cards.');
  let rows: string[][];
  if (/\.xlsx$/i.test(file.name)) {
    const { default: readWorkbook } = await import('read-excel-file/universal-single-thread');
    const sheets = await readWorkbook(file, { trim: false });
    const sheet =
      sheets.find((s) => s.sheet === 'Cards') ?? (sheets.length === 1 ? sheets[0] : null);
    if (!sheet) throw new UiFailure('Name the sheet Cards or use a single-sheet workbook.');
    rows = sheet.data.map((row) =>
      row.map((v) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? ''))),
    );
  } else if (/\.(csv|tsv|txt)$/i.test(file.name)) rows = parseTable(await file.text());
  else throw new UiFailure('Use an XLSX, CSV or TSV file.');
  if (rows.some((row) => row.some((value) => /[\r\n\t]/.test(value))))
    throw new UiFailure('Remove line breaks and tabs inside spreadsheet cells.');
  return rows.map((row) => row.join('\t')).join('\n');
}
