import { ExcelExportProblem, type ExcelWorkbook } from './excelWorkbook';
import { excelDecimal } from './excelDecimal';
import type { EngineeringBom } from './generated/types.gen';
import { commentText, officialSlots, type RoutingEdit } from './nativeBomComments';
import { analysisBasis, type RestartBasis } from './bomOccurrenceScope';
import { revisionName } from './bomRevisionLabel';
import {
  componentRequirements,
  lineQuantity,
  sourceKind,
  type EditableLine,
} from './engineeringBomLines';
import { reportNames, type ReportForm, type buildEngineeringReport } from './engineeringBomReport';

export type EditedLevel = {
  bom: EngineeringBom;
  rows: EditableLine[];
  dirty: boolean;
  restarted: RestartBasis;
  comment: string;
  routing: RoutingEdit | null;
  commentText?: string;
  commentError?: string;
  saveDescription?: string;
};

export function workingBomWorkbook(
  doc: EditedLevel,
  types: ReadonlyMap<string, string> = new Map(),
): ExcelWorkbook {
  const bom = analysisBasis(doc.bom, doc.restarted);
  const slots = doc.routing?.slots ?? officialSlots(bom.source_routing);
  const revision = bom.draft ? revisionName(bom.draft.revision_label) : 'pc/MRP source';
  const table = doc.rows.map((line, index) => {
    const usage = lineQuantity(line.quantity);
    if (usage === null)
      throw new ExcelExportProblem(
        'Enter a numeric usage on item ' + (line.item_number || index + 1) + ' before exporting.',
      );
    return [
      line.item_number,
      line.part_number,
      line.description,
      types.get(line.part_number) ?? line.part_category ?? '',
      sourceKind(line.part_kind),
      excelDecimal(line.quantity),
      line.unit,
      line.reference,
      line.effective_from,
      line.effective_to,
    ];
  });
  return {
    name: 'BOM ' + bom.parent_part_number,
    sheets: [
      {
        name: 'Components',
        columns: [
          'Item',
          'Part number',
          'Description',
          'Part type',
          'pc/MRP kind',
          'Usage per parent',
          'Unit',
          'Reference',
          'Effective from',
          'Effective to',
        ],
        rows: table,
      },
      {
        name: 'Assembly',
        columns: ['Field', 'Value'],
        rows: [
          ['Part number', bom.parent_part_number],
          ['Description', bom.description],
          ['Part type', types.get(bom.parent_part_number) ?? bom.part_category ?? ''],
          ['Stock unit', bom.unit ?? null],
          ['Version', doc.dirty ? 'Unsaved changes' : revision],
          ['Based on', revision],
          ['Source revision', bom.source_revision || 'Unspecified'],
          ['Direct components', doc.rows.length],
          ...(table.some((row) => typeof row[5] === 'string')
            ? [['Usage precision', 'Long quantities are stored as text to keep every digit.']]
            : []),
          ['Companion revision note', doc.comment],
          ['Save description', doc.saveDescription ?? null],
          [
            'pc/MRP BOM comments',
            doc.commentText ?? (slots ? commentText(slots) : 'Unavailable in this snapshot'),
          ],
          ['Comment warning', doc.commentError ?? null],
          ...componentRequirements(doc.rows).map(({ number, kind, requirement }) => [
            (kind === 'bom' ? 'BOM ' : 'Part ') + number,
            requirement === 'approval'
              ? 'Awaiting ECN approval'
              : requirement === 'capture'
                ? 'Awaiting pc/MRP refresh'
                : 'Changed, reselect before review',
          ]),
        ],
      },
    ],
  };
}

export function reportWorkbook(
  part: string,
  form: ReportForm,
  report: ReturnType<typeof buildEngineeringReport>,
): ExcelWorkbook {
  return {
    name: reportNames[form] + ' ' + part,
    sheets: [
      { name: reportNames[form], columns: report.headers, rows: report.rows },
      {
        name: 'Review details',
        columns: ['Field', 'Value', 'Details'],
        rows: report.metadata.map(([field, value, extra]) => [field, value, extra ?? null]),
      },
    ],
  };
}
