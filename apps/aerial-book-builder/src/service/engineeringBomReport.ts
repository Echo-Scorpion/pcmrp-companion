import type { BomAnalysis, EngineeringBom } from './generated/types.gen';
import { officialSlots } from './nativeBomComments';

export type ReportForm = 'single' | 'exploded' | 'comparison' | 'consolidated';
export type ReportCell = string | number;
export const reportNames: Record<ReportForm, string> = {
  single: 'Single-level BOM',
  exploded: 'Exploded BOM',
  comparison: 'BOM comparison',
  consolidated: 'Consolidated quantities',
};

export function buildEngineeringReport(
  form: ReportForm,
  data: BomAnalysis,
  bom: EngineeringBom,
  draftLabel: string,
  headerComment = bom.draft?.header_comment ?? bom.source_comment ?? '',
  nativeComments = bom.draft?.routing_edit?.slots ?? officialSlots(bom.source_routing),
) {
  const currentComments = officialSlots(bom.source_routing);
  const commentsLabel =
    !currentComments || nativeComments?.some((value, i) => value !== currentComments[i])
      ? 'Proposed pc/MRP BOM comment'
      : 'pc/MRP BOM comment';
  const metadata: ReportCell[][] = [
    ['Engineering BOM', reportNames[form]],
    ['Part', bom.parent_part_number, bom.description],
    ['Source revision', bom.source_revision || 'Unspecified'],
    ['Reviewing', draftLabel],
    ...(headerComment ? [['Companion revision note', headerComment]] : []),
    ...(!currentComments
      ? [
          [
            'pc/MRP BOM Comments source',
            bom.source_routing?.state === 'ambiguous'
              ? 'Multiple records for this BOM'
              : 'Unavailable in this snapshot',
          ],
        ]
      : []),
    ...(nativeComments ?? []).flatMap((value, i) =>
      value ? [[commentsLabel + ' ' + (i + 1), value]] : [],
    ),
    ...(data.review_status
      ? [['Saved parent release status', data.review_status, data.effective_date ?? '']]
      : []),
    ['As of', data.as_of],
    ['Build quantity', data.build_quantity],
    ...(data.warnings ?? []).map((text) => ['Warning', text]),
  ];
  if (form === 'consolidated')
    return {
      metadata,
      headers: ['Part', 'Stock unit', 'Source total', 'Proposed total', 'Change'],
      rows: (data.totals ?? []).map((r) => [
        r.part_number,
        r.unit,
        r.before,
        r.after,
        r.after - r.before,
      ]),
    };
  if (form === 'comparison') {
    const columns = {
      part_number: 'Part',
      item_number: 'Item',
      quantity: 'Qty per parent',
      extended: 'Extended',
      unit: 'Unit',
      reference: 'Instructions',
      effective_from: 'Effective from',
      effective_to: 'Effective to',
      position: 'Line position',
    } as const;
    const rows: ReportCell[][] = [];
    for (const change of data.changes ?? []) {
      const occurrence = change.after ?? change.before;
      if (!occurrence) continue;
      const keys = Object.keys(columns) as (keyof typeof columns)[];
      for (const key of keys) {
        if (change.before && change.after && !change.fields.includes(key)) continue;
        const old = change.before?.[key] ?? '';
        const proposed = change.after?.[key] ?? '';
        if (old === '' && proposed === '') continue;
        rows.push([
          change.change,
          occurrence.position_path.join('.') + ' · ' + occurrence.path.join(' › '),
          occurrence.item_number,
          columns[key],
          old,
          proposed,
        ]);
      }
    }
    if (headerComment !== (bom.source_comment ?? ''))
      rows.unshift([
        'edited',
        bom.parent_part_number,
        '',
        'Companion revision note',
        bom.source_comment ?? '',
        headerComment,
      ]);
    if (currentComments && nativeComments) {
      const comments = nativeComments.flatMap((value, index) =>
        currentComments[index] === value
          ? []
          : [
              [
                'edited',
                bom.parent_part_number,
                '',
                'pc/MRP BOM comment ' + (index + 1),
                currentComments[index],
                value,
              ],
            ],
      );
      rows.unshift(...comments);
    }
    return {
      metadata,
      headers: ['Change', 'Occurrence path', 'Item', 'Field', 'Source', 'Proposed'],
      rows,
    };
  }
  return {
    metadata,
    headers: [
      'Level',
      'Path',
      'Item',
      'Component',
      'Description',
      'Category',
      'Qty/parent',
      'Extended',
      'Unit',
      'Instructions',
      'Effective from',
      'Effective to',
      'Parent revision',
    ],
    rows: (data.rows ?? [])
      .filter((r) => form === 'exploded' || r.path.length === 2)
      .map((r) => [
        r.path.length - 1,
        r.position_path.join('.') + ' · ' + r.path.join(' › '),
        r.item_number,
        r.part_number,
        r.description,
        r.category,
        r.quantity,
        r.extended,
        r.unit,
        r.reference,
        r.effective_from ?? '',
        r.effective_to ?? '',
        r.revision,
      ]),
  };
}

function csvCell(value: ReportCell) {
  if (typeof value === 'number') return String(value);
  // Spreadsheet programs evaluate formula-like text even inside quotes.
  const text = /^[\s\uFEFF]*[=+@-]/u.test(value) || /^[\t\r\n]/u.test(value) ? "'" + value : value;
  return '"' + text.replaceAll('"', '""') + '"';
}
export function reportCsv(report: ReturnType<typeof buildEngineeringReport>) {
  return (
    '\ufeff' +
    [...report.metadata, [], report.headers, ...report.rows]
      .map((row) => row.map(csvCell).join(','))
      .join('\r\n') +
    '\r\n'
  );
}
