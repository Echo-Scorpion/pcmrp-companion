import type { UiText } from './interfaceLanguage';
import { issueText, UiFailure } from './interfaceLanguage/issue';
import Big from 'big.js';
import { analysisBasis } from './bomOccurrenceScope';
import { readBomAnalysis, type BomAuthority } from './engineeringBomAnalysisClient';
import { lineQuantity, writableLine, type BomBranchChoice } from './engineeringBomLines';
import { workingBomWorkbook, type EditedLevel } from './engineeringExcel';
import { excelDecimal } from './excelDecimal';
import { knownUnit } from './excelSummary';
import { ExcelExportProblem, type ExcelCell, type ExcelWorkbook } from './excelWorkbook';
import type { BomAnalysis, BomAnalysisQuery, StructuralLine } from './generated/types.gen';

export type StructureOptions = {
  level: 'first' | 'through' | 'all';
  depth: string;
  quantity: string;
  asOf: string;
  dated: boolean;
  drafts: boolean;
};

export type BomExcelSource = {
  authority: BomAuthority;
  doc: EditedLevel;
  types: ReadonlyMap<string, string>;
  choices: BomBranchChoice[];
  initial?: StructureOptions;
};

export function defaultStructure(): StructureOptions {
  const today = new Date();
  return {
    level: 'first',
    depth: '2',
    quantity: '1',
    drafts: false,
    dated: false,
    asOf: [
      today.getFullYear(),
      String(today.getMonth() + 1).padStart(2, '0'),
      String(today.getDate()).padStart(2, '0'),
    ].join('-'),
  };
}

export function structureProblem(options: StructureOptions, t?: UiText) {
  const issue = structureIssue(options);
  return issue ? (t ? issueText(issue, t) : issue.message) : null;
}

function structureIssue(options: StructureOptions) {
  if (
    options.level === 'through' &&
    (!/^\d+$/.test(options.depth) || Number(options.depth) < 1 || Number(options.depth) > 128)
  )
    return new UiFailure('Enter a whole number of levels from 1 to 128.');
  const build = lineQuantity(options.quantity);
  if (build === null || build <= 0 || build > 1_000_000)
    return new UiFailure('Enter a build quantity above 0 and up to 1,000,000.');
  if (!Big(options.quantity.trim().replace(/^\+/, '')).eq(String(build)))
    return new UiFailure(
      'Use fewer digits in the build quantity so the service can read it exactly.',
    );
  if (options.level !== 'first' || options.dated) {
    // Date.parse can normalize impossible days into the following month.
    const day = Date.parse(options.asOf + 'T00:00:00Z');
    if (
      !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(options.asOf) ||
      !Number.isFinite(day) ||
      new Date(day).toISOString().slice(0, 10) !== options.asOf
    )
      return new UiFailure('Choose the date to check which lines apply.');
  }
  return null;
}

type StructureRequest = BomAnalysisQuery & {
  structure_levels: number | 'all';
  structure_usage?: Record<string, string>;
};
type StructureResult = BomAnalysis & {
  structure_levels?: number | 'all' | null;
  structure_count?: number | null;
};
type StructureRow = StructuralLine & { extended_text?: string; review?: string };

function editedStructure(
  { doc, choices }: BomExcelSource,
  options: StructureOptions,
): StructureRequest {
  const bom = analysisBasis(doc.bom, doc.restarted);
  const levels =
    options.level === 'first' ? 1 : options.level === 'all' ? 'all' : Number(options.depth);
  const lines = doc.rows.map(writableLine);
  const exact: Record<string, string> = Object.create(null);
  doc.rows.forEach((line, i) => {
    const value = line.quantity.trim();
    if (!Big(value.replace(/^\+/, '')).eq(String(lines[i].quantity))) {
      if (value.length > 80 || Math.abs(Big(value.replace(/^\+/, '')).e) > 308)
        throw new ExcelExportProblem(
          new UiFailure(
            'Check the usage on item {item}. Use the open level to keep the original text.',
            { item: String(line.item_number) },
          ),
        );
      exact[line.line_id] = value;
    }
  });
  const captured =
    lines.length === bom.source_lines.length &&
    lines.every((row, i) =>
      Object.entries(row).every(
        ([key, value]) => bom.source_lines[i][key as keyof typeof row] === value,
      ),
    );
  const branches = choices.filter(
    (choice) => levels === 'all' || choice.occurrence_path.length < levels,
  );
  if (branches.length > 1000)
    throw new ExcelExportProblem(
      new UiFailure(
        'More than 1,000 branches are open. Choose fewer levels or collapse some branches.',
      ),
    );
  return {
    mode: 'structure',
    structure_levels: levels,
    parent_part_number: bom.parent_part_number,
    source_fingerprint: bom.source_fingerprint,
    editor_revision: bom.draft?.revision,
    as_of: options.asOf,
    build_quantity: Number(options.quantity),
    use_child_drafts: options.drafts,
    branch_choices: branches,
    ...(Object.keys(exact).length ? { lines, structure_usage: exact } : !captured ? { lines } : {}),
  };
}

const invalid =
  'The BOM response is incomplete or changed. Refresh the BOM and choose the levels again.';

// A branch can occur at many positions. Identify rows by the entire occurrence
// path, including the working line ID. Never deduplicate on the part or item.
function structuralRows(
  data: StructureResult,
  request: StructureRequest,
  { doc, types }: BomExcelSource,
): ExcelCell[][] {
  if (
    data.mode !== 'structure' ||
    data.structure_levels !== request.structure_levels ||
    data.structure_count !== data.rows?.length ||
    data.parent_part_number !== request.parent_part_number ||
    data.as_of !== request.as_of ||
    data.build_quantity !== request.build_quantity ||
    !Array.isArray(data.rows)
  )
    throw new ExcelExportProblem(new UiFailure(invalid));
  const parents: StructureRow[] = [];
  const seen = new Set<string>();
  return data.rows.map((row: StructureRow) => {
    if (
      !Array.isArray(row?.position_path) ||
      !Array.isArray(row.occurrence_path) ||
      !Array.isArray(row.path)
    )
      throw new ExcelExportProblem(new UiFailure(invalid));
    const level = row.position_path.length;
    const key = row.occurrence_path.join('/');
    const root = doc.rows[row.position_path[0] - 1];
    const prior = parents[level - 1];
    if (
      !level ||
      level > (request.structure_levels === 'all' ? 128 : request.structure_levels) ||
      row.path.length !== level + 1 ||
      row.occurrence_path.length !== level ||
      !row.occurrence_path[level - 1]?.trim() ||
      row.position !== row.position_path.at(-1) ||
      !Number.isSafeInteger(row.position) ||
      row.position < 1 ||
      !root ||
      root.line_id !== row.occurrence_path[0] ||
      row.path[0] !== data.parent_part_number ||
      row.part_number !== row.path.at(-1) ||
      !row.part_number?.trim() ||
      !Number.isFinite(row.quantity) ||
      !Number.isFinite(row.extended) ||
      !row.extended_text ||
      Number(row.extended_text) !== row.extended ||
      (level === 1 &&
        (row.part_number !== root.part_number || row.quantity !== Number(root.quantity))) ||
      seen.has(key) ||
      (prior && prior.position >= row.position) ||
      row.position_path
        .slice(0, -1)
        .some(
          (position, i) =>
            parents[i]?.position !== position ||
            parents[i].part_number !== row.path[i + 1] ||
            parents[i].occurrence_path[i] !== row.occurrence_path[i],
        )
    )
      throw new ExcelExportProblem(new UiFailure(invalid));
    const parent = level === 1 ? undefined : parents[level - 2];
    // Engineering stops expansion at a repeated part, even when its usage is zero.
    if (parent && parent.path.slice(0, -1).includes(parent.part_number))
      throw new ExcelExportProblem(new UiFailure(invalid));
    const usage = level === 1 ? root.quantity.trim().replace(/^\+/, '') : String(row.quantity);
    const parentAmount = parent?.extended_text ?? data.build_quantity;
    if (!Big(usage).times(parentAmount).eq(row.extended_text))
      throw new ExcelExportProblem(new UiFailure(invalid));
    const cycle = row.path.slice(0, -1).includes(row.part_number);
    const review =
      row.review ||
      (cycle
        ? 'Cycle · Expansion stopped at this part'
        : !knownUnit(row.unit)
          ? 'Missing stock unit'
          : parent?.review
            ? 'Check parent usage or unit'
            : '');
    parents.length = level;
    parents[level - 1] = review ? { ...row, review } : row;
    seen.add(key);
    return [
      '   '.repeat(level - 1) + row.part_number,
      level,
      row.part_number,
      row.description,
      excelDecimal(level === 1 ? root.quantity : String(row.quantity)),
      row.unit,
      excelDecimal(row.extended_text),
      row.path[level - 1],
      row.position_path.join('.') + ' · ' + row.path.join(' › '),
      row.item_number,
      types.get(row.part_number) ?? row.category,
      row.revision,
      row.reference,
      row.effective_from,
      row.effective_to,
      review,
    ];
  });
}

export async function structureWorkbook(
  source: BomExcelSource,
  options: StructureOptions,
  signal: AbortSignal,
): Promise<ExcelWorkbook> {
  const problem = structureIssue(options);
  if (problem) throw new ExcelExportProblem(problem);
  signal.throwIfAborted();
  const { doc, types } = source;
  const direct = workingBomWorkbook(doc, types);
  const assembly = direct.sheets[1];
  const root = doc.bom.parent_part_number;
  const build = Number(options.quantity);
  const notes: ExcelCell[][] = [];
  let rows: ExcelCell[][];
  if (options.level === 'first' && !options.dated) {
    // Keep the exact unfiltered editor contents, including future and expired lines.
    const version = String(assembly.rows.find(([label]) => label === 'Version')?.[1] ?? '');
    rows = doc.rows.map((row, i) => {
      const usage = Big(row.quantity.trim().replace(/^\+/, ''));
      if (Math.abs(usage.e) > 324)
        throw new ExcelExportProblem(
          new UiFailure(
            'Check the usage on item {item}. Use Export Excel to keep its original text.',
            { item: String(row.item_number || i + 1) },
          ),
        );
      return [
        row.part_number,
        1,
        row.part_number,
        row.description,
        excelDecimal(row.quantity),
        row.unit,
        excelDecimal(usage.times(build).toString()),
        root,
        i + 1 + ' · ' + root + ' › ' + row.part_number,
        row.item_number,
        types.get(row.part_number) ?? row.part_category ?? '',
        version,
        row.reference,
        row.effective_from,
        row.effective_to,
        row.part_number === root
          ? 'Cycle · Expansion stopped at this part'
          : !knownUnit(row.unit)
            ? 'Missing stock unit'
            : row.savedStockUnit
              ? 'Check the change from ' + row.savedStockUnit + ' to ' + row.unit
              : '',
      ];
    });
    notes.push(['Lines', 'All dates on the open level']);
  } else {
    const request = editedStructure(source, options);
    let data: StructureResult;
    try {
      data = await readBomAnalysis(source.authority, request, signal);
    } catch (error) {
      signal.throwIfAborted();
      throw new ExcelExportProblem(
        error instanceof Error
          ? error.message
          : new UiFailure('Could not read the BOM. Try fewer levels.'),
      );
    }
    signal.throwIfAborted();
    rows = structuralRows(data, request, source);
    notes.push(
      ['As of', data.as_of],
      [
        'Child BOMs',
        options.drafts
          ? 'Displayed versions, then available Preliminaries'
          : 'Displayed versions, then pc/MRP source',
      ],
    );
    if (data.review_status) notes.push(['Saved parent release status', data.review_status]);
    for (const warning of data.warnings ?? []) notes.push(['Warning', warning]);
  }
  if (rows.some((row) => typeof row[6] === 'string'))
    notes.push(['Extended precision', 'Long quantities are stored as text to keep every digit.']);
  const level =
    options.level === 'first'
      ? 'First level'
      : options.level === 'all'
        ? 'All levels'
        : 'Through level ' + Number(options.depth);
  return {
    name: direct.name,
    sheets: [
      {
        name: 'BOM tree',
        columns: [
          'Tree',
          'Level',
          'Part number',
          'Description',
          'Usage per parent',
          'Unit',
          'Extended',
          'Parent',
          'Path',
          'Item',
          'Part type',
          'Parent revision',
          'Reference',
          'Effective from',
          'Effective to',
          'Review',
        ],
        rows,
      },
      {
        ...assembly,
        rows: [
          ...assembly.rows,
          ['Levels', level],
          ['Build quantity', excelDecimal(options.quantity)],
          [
            'Extended',
            'Signed usage along this path for the build quantity, before stock or supply.',
          ],
          ...notes,
        ],
      },
    ],
  };
}
