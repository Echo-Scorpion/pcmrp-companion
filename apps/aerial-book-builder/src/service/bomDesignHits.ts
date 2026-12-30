import { compileSearch } from '../lib/search';
import type { DesignComparison, DesignPair, StructuralLine } from './generated/types.gen';

export type Level = 'all' | 'direct' | 'nested';
export type DesignSide = 'before' | 'after';
export const changeNames = {
  unchanged: 'Unchanged',
  changed: 'Changed',
  added: 'Added',
  removed: 'Removed',
  moved: 'Moved',
  review: 'Review',
} as const;

export function matchBomLines(query: string, level: Level) {
  const match = compileSearch(query);
  return (row: StructuralLine | null) =>
    !!row &&
    (level === 'all' || (level === 'direct') === (row.path.length === 2)) &&
    match(
      row.part_number,
      row.description,
      row.category,
      row.reference,
      row.item_number,
      ...row.path,
    );
}

export function selectedDesignPath(data: DesignComparison, index: number, side: DesignSide) {
  const path: StructuralLine[] = [];
  let at: number | null = index;
  while (at !== null) {
    const row: DesignPair = data.rows[at];
    const item = row[side];
    if (!item) return [];
    path.unshift(item);
    at = row.parent_index;
  }
  return path;
}

export function designHits(
  data: DesignComparison,
  query: string,
  level: Level,
  changesOnly: boolean,
  expanded: ReadonlySet<number>,
) {
  const matches = matchBomLines(query, level);
  const outline = !!data.as_of && !query.trim() && !changesOnly && level === 'all';
  const visible = new Set<number>();
  const hits: {
    index: number;
    pair: DesignPair;
    change: DesignPair['change'];
    note: string;
    side: DesignSide;
  }[] = [];
  data.rows.forEach((pair, index) => {
    const parent = pair.parent_index;
    if (outline && parent !== null && (!visible.has(parent) || !expanded.has(parent))) return;
    const left = matches(pair.before),
      right = matches(pair.after);
    if (!left && !right) return;
    let change = pair.change,
      note = pair.reason;
    if (left !== right && pair.before && pair.after && change !== 'review') {
      change = left ? 'removed' : 'added';
      note = left
        ? 'Only the left design matches the search'
        : 'Only the right design matches the search';
    }
    if (changesOnly && change === 'unchanged') return;
    visible.add(index);
    // A surviving row can stop matching on one side. Open the matching evidence,
    // including when the result is marked for review rather than added or removed.
    hits.push({ index, pair, change, note, side: right ? 'after' : 'before' });
  });
  return { hits, outline };
}

function reportLine(line: StructuralLine | null) {
  if (!line) return 'No matching occurrence';
  return [
    line.position_path.join('.') + ' · ' + line.path.join(' › '),
    'Item ' + (line.item_number || '—'),
    line.description,
    'Per parent ' + line.quantity + ' ' + (line.unit || 'unit unknown'),
    'Extended ' + line.extended + ' ' + line.unit,
    line.reference,
    line.revision,
    (line.effective_from || line.effective_to) &&
      (line.effective_from || 'start') + ' – ' + (line.effective_to || 'ongoing'),
  ]
    .filter(Boolean)
    .join(' · ');
}

export function designReport(data: DesignComparison) {
  return {
    metadata: [
      ['Engineering BOM', 'Independent design comparison'],
      ['Left design', data.before_label],
      ['Right design', data.after_label],
      ['As of', data.as_of || 'All dates'],
      ['Build quantity', data.build_quantity],
      ['Match', data.match],
      ...data.warnings.map((w) => ['Warning', w]),
    ],
    headers: ['Change', 'Left design', 'Right design', 'Evidence'],
    rows: data.rows.map((pair) => [
      changeNames[pair.change],
      reportLine(pair.before),
      reportLine(pair.after),
      [pair.reason, ...pair.fields.map((field) => field.replaceAll('_', ' '))].join(' · '),
    ]),
  };
}
