import type { BomLine, BomLineInput } from './engineeringBomClient';
import type { EditableLine } from './engineeringBomLines';
import type { ResolvedLines } from './generated/types.gen';

// Merge replies carry editable fields only. Recover approval links from the
// exact occurrence and part kept by the engineer, never from the row position.
export function mergeOccurrenceDetails(
  resolved: EditableLine[],
  local: EditableLine[],
  latest: BomLine[],
): EditableLine[] {
  const edited = new Map(local.map((line) => [line.line_id, line]));
  const stored = new Map(latest.map((line) => [line.line_id, line]));
  return resolved.map((row) => {
    const before = edited.get(row.line_id);
    const current = stored.get(row.line_id);
    const mine = before?.part_number === row.part_number ? before : undefined;
    const theirs = current?.part_number === row.part_number ? current : undefined;
    const selected = mine ?? theirs;
    if (!selected) return row;
    const latestLink = theirs?.component_request;
    const sameLink =
      latestLink &&
      latestLink.kind === selected.component_request?.kind &&
      latestLink.proposal_id === selected.component_request.proposal_id;
    return {
      ...row,
      description: selected.description,
      unit: selected.unit,
      part_category: selected.part_category,
      part_kind: selected.part_kind,
      has_children: selected.has_children,
      component_request: selected.component_request,
      component_requirement: sameLink
        ? theirs?.component_requirement
        : selected.component_requirement,
      savedStockUnit: mine?.savedStockUnit,
      quantity:
        mine && Number(mine.quantity) === Number(row.quantity) ? mine.quantity : row.quantity,
    };
  });
}

export function resolveChoices(
  merged: ResolvedLines,
  choices: Record<number, 'mine' | 'theirs'>,
  display: BomLine[],
): { rows: EditableLine[]; comment: string; nativeComments?: string[] } {
  let rows: BomLineInput[] = merged.lines.map((line) => ({ ...line })),
    comment = merged.header_comment;
  const nativeComments = merged.routing_edit ? [...merged.routing_edit.slots] : undefined;
  merged.conflicts.forEach((conflict, i) => {
    const choice = choices[i];
    if (!choice) throw new Error('Choose a value for each conflicting edit.');
    const value = JSON.parse(conflict[choice]);
    if (conflict.line_id === 'routing') {
      const slot = /^COMMENT([1-9]|1[0-9]|20)$/.exec(conflict.field);
      if (!slot || nativeComments?.length !== 20 || typeof value !== 'string')
        throw new Error('The source BOM comments changed. Reopen the comparison.');
      nativeComments[Number(slot[1]) - 1] = value;
      return;
    }
    if (conflict.field === 'header_comment') {
      comment = value;
      return;
    }
    if (conflict.field === 'order') {
      const order = new Set<string>(value);
      const byId = new Map(rows.map((r) => [r.line_id, r]));
      const ordered = [...order].flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
      let next = 0;
      rows = rows.map((row) => (order.has(row.line_id) ? ordered[next++] : row));
      return;
    }
    const index = rows.findIndex((row) => row.line_id === conflict.line_id);
    if (conflict.field === 'occurrence') {
      if (value === null) {
        if (index >= 0) rows.splice(index, 1);
      } else if (value.line_id !== conflict.line_id)
        throw new Error('A conflicting occurrence changed identity. Reopen the comparison.');
      else if (index >= 0) rows[index] = value;
      else {
        const anchor = choice === 'mine' ? conflict.mine_after : conflict.theirs_after;
        const position = choice === 'mine' ? conflict.mine_index : conflict.theirs_index;
        const previous = anchor == null ? -1 : rows.findIndex((row) => row.line_id === anchor);
        const insertion =
          previous >= 0 ? previous + 1 : Math.min(position ?? rows.length, rows.length);
        rows.splice(insertion, 0, value);
      }
    } else if (index >= 0) rows[index] = { ...rows[index], [conflict.field]: value };
  });
  const catalog = new Map(display.map((line) => [line.part_number, line]));
  return {
    comment,
    nativeComments,
    rows: rows.map((row) => ({
      ...catalog.get(row.part_number),
      description: catalog.get(row.part_number)?.description ?? '',
      unit: catalog.get(row.part_number)?.unit ?? '',
      has_children: catalog.get(row.part_number)?.has_children ?? true,
      ...row,
      quantity: String(row.quantity),
    })),
  };
}
