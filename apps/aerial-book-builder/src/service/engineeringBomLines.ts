import { revisionName } from './bomRevisionLabel';
import type { PickedPart } from './bomPartSearch';
import type { BomLine, BomLineInput } from './engineeringBomClient';
import type { BomBranchChoice, BomCopyOrigin, ComponentRequest } from './generated/types.gen';
export type { BomBranchChoice, BomCopyOrigin } from './generated/types.gen';

export type EditableLine = Omit<BomLine, 'quantity'> & {
  quantity: string;
  savedStockUnit?: string;
};
export type Branch =
  | { status: 'loading' | 'error'; message?: string }
  | {
      status: 'ready';
      lines: EditableLine[];
      sourceRevision?: string;
      preliminary?: number;
      preliminaryLabel?: string;
      alternative?: {
        revision: number;
        revisionLabel?: string;
        sourceRevision: string;
        stale: boolean;
        lines: EditableLine[];
      };
    };
export type VisibleLine = {
  key: string;
  line: EditableLine;
  depth: number;
  path: string[];
  parentPart: string;
  ordinal: number;
  positions?: number[];
  cyclic: boolean;
  note?: string;
};
export function retainedCopyOrigins(
  origins: BomCopyOrigin[],
  lines: EditableLine[],
): BomCopyOrigin[] {
  const remaining = new Set(lines.map((line) => line.line_id));
  return origins.flatMap((origin) => {
    const selected: string[] = [],
      target: string[] = [];
    origin.target_line_ids?.forEach((id, index) => {
      if (remaining.has(id)) {
        target.push(id);
        selected.push(origin.selected_line_ids[index]);
      }
    });
    return target.length
      ? [{ ...origin, selected_line_ids: selected, target_line_ids: target }]
      : [];
  });
}

export function branchChoices(
  visible: VisibleLine[],
  expanded: ReadonlySet<string>,
  branches: ReadonlyMap<string, Branch>,
  drafts: ReadonlySet<string>,
): BomBranchChoice[] {
  return visible.flatMap((entry) => {
    if (entry.cyclic || !expanded.has(entry.key)) return [];
    const branch = branches.get(entry.line.part_number);
    if (branch?.status !== 'ready') return [];
    return [
      {
        occurrence_path: entry.key.slice(1).split('/'),
        part_number: entry.line.part_number,
        revision:
          branch.preliminary ??
          (drafts.has(entry.key) ? branch.alternative?.revision : undefined) ??
          0,
      },
    ];
  });
}

export const editableLines = (lines: BomLine[]): EditableLine[] =>
  lines.map((line) => ({ ...line, quantity: String(line.quantity) }));

export const copyBomLines = (lines: BomLine[]): EditableLine[] =>
  editableLines(lines).map((line) => ({ ...line, line_id: crypto.randomUUID() }));

export function sourceKind(value?: string) {
  return value === 'A' ? 'Assembly' : value === 'P' ? 'Part' : value || '—';
}

export function renumberItems(rows: EditableLine[], keepGroups: boolean) {
  const groups = new Map<string, EditableLine[]>();
  for (const row of rows) {
    const old = row.item_number.trim();
    const item = /^\d+$/.test(old) ? old.replace(/^0+(?=\d)/, '') : old;
    const key = keepGroups && item ? 'item:' + item : 'line:' + row.line_id;
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  if (groups.size > 10000) return null;
  const step = groups.size <= 999 ? 10 : 1;
  let item = groups.size === 10000 ? 0 : step;
  return [...groups.values()].flatMap((group) => {
    const number = String(item);
    item += step;
    return group.map((row) => ({ ...row, item_number: number }));
  });
}

export function lineQuantity(value: string): number | null {
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())) return null;
  const result = Number(value);
  // Number("1e-324") is zero. Only accept zero when the entered mantissa was zero.
  if (result === 0 && /[1-9]/.test(value.split(/[eE]/, 1)[0])) return null;
  return Number.isFinite(result) ? result : null;
}

export function writableLine(line: EditableLine): BomLineInput {
  const quantity = lineQuantity(line.quantity);
  if (quantity === null) throw new Error('Enter a number for every component quantity.');
  return {
    line_id: line.line_id,
    part_number: line.part_number,
    item_number: line.item_number,
    quantity,
    reference: line.reference,
    effective_from: line.effective_from,
    effective_to: line.effective_to,
  };
}

export function unitConfirmations(lines: EditableLine[]) {
  return Object.fromEntries(
    lines.flatMap((line) => {
      const quantity = lineQuantity(line.quantity);
      return line.savedStockUnit && quantity !== null
        ? [[line.line_id, { from_unit: line.savedStockUnit, to_unit: line.unit, quantity }]]
        : [];
    }),
  );
}

// A reference follows the selected number across repeated occurrences. Clearing
// the final reference explicitly also lets an operator reselect a released item.
export function componentRequests(lines: EditableLine[], previouslyLinked = false) {
  const links = new Map<string, ComponentRequest>();
  for (const { part_number: number, component_request: request } of lines) {
    if (!request) continue;
    const existing = links.get(number);
    if (
      existing &&
      (existing.kind !== request.kind || existing.proposal_id !== request.proposal_id)
    )
      throw new Error('Review the different ECNs for ' + number + ' before saving.');
    links.set(number, request);
  }
  return links.size || previouslyLinked ? { component_requests: Object.fromEntries(links) } : {};
}

export function componentRequirements(lines: EditableLine[]) {
  const shown = new Set<string>();
  return lines.flatMap(
    ({ part_number: number, component_request: request, component_requirement: requirement }) => {
      if (!requirement || !request || shown.has(number)) return [];
      shown.add(number);
      return [{ number, kind: request.kind, requirement, proposalId: request.proposal_id }];
    },
  );
}

// A path uses occurrence IDs, so duplicate parts and common subassemblies expand independently.
export function visibleLines(
  parent: string,
  lines: EditableLine[],
  expanded: Set<string>,
  branches: Map<string, Branch>,
  draftBranches: ReadonlySet<string> = new Set(),
): VisibleLine[] {
  const visible: VisibleLine[] = [];
  function visit(
    rows: EditableLine[],
    prefix: string,
    ancestors: Set<string>,
    positions: number[],
  ) {
    rows.forEach((line, index) => {
      const key = prefix + '/' + line.line_id;
      const cyclic = ancestors.has(line.part_number);
      const entry: VisibleLine = {
        key,
        line,
        path: [...ancestors, line.part_number],
        parentPart: [...ancestors].at(-1)!,
        depth: ancestors.size - 1,
        ordinal: index + 1,
        positions: [...positions, index + 1],
        cyclic,
      };
      visible.push(entry);
      if (!expanded.has(key) || cyclic) return;
      const branch = branches.get(line.part_number);
      if (branch?.status === 'ready') {
        if (branch.preliminary)
          entry.note = revisionName(branch.preliminaryLabel) + ' · no pc/MRP lines';
        const useAlternative = branch.alternative && draftBranches.has(key);
        const children = useAlternative ? branch.alternative!.lines : branch.lines;
        if (children.length)
          visit(children, key, new Set([...ancestors, line.part_number]), [
            ...positions,
            index + 1,
          ]);
        else
          entry.note =
            branch.preliminary || useAlternative
              ? 'No components in this Preliminary.'
              : 'No components in the pc/MRP BOM.';
      } else entry.note = branch?.status === 'error' ? branch.message : 'Opening sub-BOM…';
    });
  }
  visit(lines, '', new Set([parent]), []);
  return visible;
}

// Keep occurrence indices in table order, including virtual rows in expanded branches.
export function componentMatches(rows: readonly VisibleLine[], query: string): number[] {
  const terms = query.trim().toLowerCase().split(/\s+/);
  if (!terms[0]) return [];
  return rows.flatMap(({ line }, index) => {
    const text = [
      line.part_number,
      line.description,
      line.reference,
      line.item_number,
      line.part_category,
    ]
      .join(' ')
      .toLowerCase();
    return terms.every((term) => text.includes(term)) ? [index] : [];
  });
}

export function newOccurrence(part: PickedPart): EditableLine {
  return {
    line_id: crypto.randomUUID(),
    part_number: part.partno,
    description: part.descript ?? '',
    unit: part.purchase_sizing?.stock_unit ?? '',
    part_category: part.parttype,
    part_kind: '',
    item_number: '',
    quantity: '1',
    reference: '',
    effective_from: null,
    effective_to: null,
    has_children: true,
  };
}

const maxNativeItem = 9999;

function nativeItem(value: string) {
  const item = /^\d+$/.test(value.trim()) ? Number(value) : NaN;
  return item <= maxNativeItem ? item : NaN;
}

/** Allocate native item numbers in display order without altering existing numbers when a gap fits. */
export function insertOccurrences(
  rows: EditableLine[],
  at: number,
  incoming: EditableLine[],
): EditableLine[] {
  if (!incoming.length) return rows;
  const items = rows.map((row) => nativeItem(row.item_number));
  const left = (start: number) => (start ? items[start - 1] : -1);
  const right = (end: number) => (end < items.length ? items[end] : maxNativeItem + 1);
  const fits = (start: number, end: number) =>
    right(end) - left(start) - 1 >= end - start + incoming.length;

  // Retain the longest already ordered prefix and suffix. Older drafts can contain blanks
  // or hand-edited numbers out of order, which must be inside the interval we renumber.
  let prefix = 0;
  while (prefix < at && items[prefix] >= left(prefix)) prefix++;
  let suffix = items.length;
  while (suffix > at && items[suffix - 1] <= right(suffix)) suffix--;
  let start = prefix,
    end = suffix;
  if (!fits(start, end)) {
    // Opening up a tied block can consume more slots than it frees. Keep just the left
    // boundaries that gain room, then find the shortest feasible interval in one scan.
    const starts = [prefix];
    for (let i = prefix - 1; i >= 0; i--) {
      const last = starts[starts.length - 1];
      if (i - left(i) > last - left(last)) starts.push(i);
    }
    let candidate = starts.length - 1;
    let shortest = Infinity,
      mostRoom = -Infinity;
    for (let j = suffix; j <= items.length; j++) {
      const room = right(j) - j;
      if (room <= mostRoom) continue;
      mostRoom = room;
      while (candidate > 0 && fits(starts[candidate - 1], j)) candidate--;
      const i = starts[candidate];
      if (fits(i, j) && j - i < shortest) {
        start = i;
        end = j;
        shortest = j - i;
      }
    }
    if (!Number.isFinite(shortest))
      throw new Error('No free pc/MRP item numbers remain at this position (0–9999).');
  }
  // A native tie is valid only for the original records at their original number, in
  // physical order. Every inserted or re-spaced occurrence therefore gets a distinct number.
  const changed = [...rows.slice(start, at), ...incoming, ...rows.slice(at, end)];
  const lower = Math.max(0, left(start)),
    upper = right(end);
  // Keep the existing sequence when appending to a BOM numbered 1, 2, 3, �
  const singleSteps =
    start === rows.length && start >= 2 && items[start - 1] - items[start - 2] === 1;
  const step = Math.max(
    1,
    Math.min(singleSteps ? 1 : 10, Math.floor((upper - lower) / (changed.length + 1))),
  );
  const first = Math.min(lower + step, upper - changed.length * step);
  return [
    ...rows.slice(0, start),
    ...changed.map((line, index) => {
      const item = String(first + index * step);
      return line.item_number === item ? line : { ...line, item_number: item };
    }),
    ...rows.slice(end),
  ];
}

/** Move an occurrence into a displayed position; the native numbers belong to positions. */
export function moveOccurrenceTo(rows: EditableLine[], from: number, to: number) {
  if (from < 0 || from >= rows.length || to < 0 || to >= rows.length || from === to) return rows;
  const reordered = [...rows];
  const moved = reordered.splice(from, 1);
  // Tied positions cannot exchange native records: readback breaks ties by physical record.
  // Include the neighbors, since moving an outsider into an existing tie is invalid as well.
  const start = Math.max(0, Math.min(from, to) - 1);
  const stop = Math.min(rows.length, Math.max(from, to) + 2);
  const items = rows.slice(start, stop).map((line) => nativeItem(line.item_number));
  if (!items.every((item, i) => Number.isFinite(item) && (i === 0 || item > items[i - 1])))
    return insertOccurrences(reordered, to, moved);
  reordered.splice(to, 0, ...moved);
  return reordered.map((line, i) =>
    line.item_number === rows[i].item_number ? line : { ...line, item_number: rows[i].item_number },
  );
}

export function moveOccurrence(rows: EditableLine[], index: number, direction: -1 | 1) {
  return moveOccurrenceTo(rows, index, index + direction);
}

export function replacementLine(
  line: EditableLine,
  part: PickedPart,
  quantity: string,
  unit = part.purchase_sizing?.stock_unit ?? '',
  sourceUnit = line.unit,
) {
  if (lineQuantity(quantity) === null) throw new Error('Enter a numeric usage per parent.');
  const savedUnit = line.savedStockUnit ?? sourceUnit;
  if (Boolean(savedUnit) !== Boolean(unit)) throw new Error('One part is missing its stock unit.');
  return {
    ...line,
    part_number: part.partno,
    component_request: undefined,
    component_requirement: undefined,
    description: part.descript ?? '',
    part_category: part.parttype,
    part_kind: '',
    unit,
    savedStockUnit: savedUnit.toUpperCase() === unit.toUpperCase() ? undefined : savedUnit,
    quantity,
    has_children: true,
  };
}
