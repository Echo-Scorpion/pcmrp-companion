import type { VisibleLine, BomBranchChoice } from './engineeringBomLines';
import type { EngineeringBom, OccurrenceScope, ReadOperationSheet } from './generated/types.gen';

export type RestartBasis = 'captured' | 'merged' | null;

export function analysisBasis(bom: EngineeringBom, restarted: RestartBasis): EngineeringBom {
  // A merge keeps saved occurrences. Only starting over from pc/MRP discards their units.
  return restarted === 'captured' ? { ...bom, draft: null } : bom;
}

export function usesCapturedLines(bom: EngineeringBom) {
  const native = bom.native_release;
  return !!native && native.state !== 'awaiting_capture' && native.revision === bom.draft?.revision;
}

function displayedRoot(bom: EngineeringBom) {
  return {
    parent_part_number: bom.parent_part_number,
    source_revision: bom.source_revision,
    source_fingerprint: bom.source_fingerprint,
    revision: usesCapturedLines(bom) ? 0 : (bom.draft?.revision ?? 0),
  };
}

export function operationSheetQuery(
  bom: EngineeringBom,
  choices: BomBranchChoice[],
  date: string,
): ReadOperationSheet {
  return { action: 'operation_sheet', ...displayedRoot(bom), branch_choices: choices, as_of: date };
}

export function occurrenceScope(
  bom: EngineeringBom,
  entry: VisibleLine,
  choices: BomBranchChoice[],
): OccurrenceScope | null {
  const ids = entry.key.slice(1).split('/');
  if (
    ids.length !== entry.path.length - 1 ||
    ids.at(-1) !== entry.line.line_id ||
    entry.path[0] !== bom.parent_part_number ||
    entry.cyclic
  )
    return null;
  const branches: number[] = [];
  for (let i = 1; i < ids.length; i++) {
    const match = choices.find(
      (c) =>
        c.occurrence_path.length === i && c.occurrence_path.every((id, index) => id === ids[index]),
    );
    if (!match || match.part_number !== entry.path[i]) return null;
    branches.push(match.revision);
  }
  return {
    ...displayedRoot(bom),
    occurrence_path: ids,
    branch_revisions: branches,
    component: entry.line.part_number,
  };
}

export function pathLabel(path: string[], positions: number[], versions: string[]) {
  return path
    .map((part, index) =>
      index === path.length - 1 ? part : `${part} (${versions[index]}) · line ${positions[index]}`,
    )
    .join(' › ');
}
