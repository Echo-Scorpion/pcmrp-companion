import { usesCapturedLines } from './bomOccurrenceScope';
import { revisionName } from './bomRevisionLabel';
import type { EngineeringBom, StructuralLine } from './generated/types.gen';
import {
  editableLines,
  lineQuantity,
  visibleLines,
  type BomBranchChoice,
  type Branch,
  type EditableLine,
  type VisibleLine,
} from './engineeringBomLines';

export type BranchView = {
  expanded: Set<string>;
  draftBranches: Set<string>;
  branches: Map<string, Branch>;
};

export function firstLineIssue(
  rows: EditableLine[],
  saved: ReadonlyMap<string, Pick<EditableLine, 'effective_from' | 'effective_to'>>,
) {
  for (const [index, line] of rows.entries()) {
    const entry = { line, ordinal: index + 1 };
    if (lineQuantity(line.quantity) === null) return { ...entry, field: 'quantity' as const };
    const previous = saved.get(line.line_id);
    if (
      line.effective_from &&
      line.effective_to &&
      line.effective_from > line.effective_to &&
      (previous?.effective_from !== line.effective_from ||
        previous?.effective_to !== line.effective_to)
    ) {
      return { ...entry, field: 'dates' as const };
    }
  }
  return null;
}

export function editorBranch(bom: EngineeringBom): Extract<Branch, { status: 'ready' }> {
  // Once the verified revision has been captured it no longer represents
  // another available Preliminary, even when that capture has no children.
  const draft = usesCapturedLines(bom) ? null : bom.draft;
  const preliminary = !bom.source_lines.length ? draft : null;
  return {
    status: 'ready',
    sourceRevision: bom.source_revision,
    lines: editableLines(preliminary?.lines ?? bom.source_lines),
    preliminary: preliminary?.revision,
    preliminaryLabel: preliminary?.revision_label,
    alternative:
      bom.source_lines.length && draft
        ? {
            revision: draft.revision,
            revisionLabel: draft.revision_label,
            sourceRevision: bom.source_revision,
            stale: draft.source_fingerprint !== bom.source_fingerprint,
            lines: editableLines(draft.lines),
          }
        : undefined,
  };
}

export function currentSelection(
  parent: string,
  rows: EditableLine[],
  selected: VisibleLine | null,
) {
  if (!selected || selected.path[0] !== parent) return null;
  const rootId = selected.key.split('/')[1];
  const index = rows.findIndex((row) => row.line_id === rootId);
  const line = rows[index];
  if (!line) return null;
  const positions = [index + 1, ...(selected.positions?.slice(1) ?? [])];
  if (selected.depth > 0) {
    if (line.part_number !== selected.path[1]) return null;
    return { ...selected, positions: selected.positions ? positions : undefined };
  }
  return {
    ...selected,
    line,
    positions,
    ordinal: index + 1,
    path: [parent, line.part_number],
    cyclic: line.part_number === parent,
  };
}

// A move changes the displayed position. Replacing or removing an assembly
// instead invalidates every version and expansion under that occurrence.
export function retainedBranches(before: EditableLine[], after: EditableLine[], keys: Set<string>) {
  if (!keys.size) return keys;
  const previous = new Map(before.map((row) => [row.line_id, row.part_number]));
  const same = new Set(
    after.filter((row) => previous.get(row.line_id) === row.part_number).map((row) => row.line_id),
  );
  const kept = new Set([...keys].filter((key) => same.has(key.split('/')[1])));
  return kept.size === keys.size ? keys : kept;
}

export function withoutDescendants(keys: Set<string>, parent: string) {
  return new Set([...keys].filter((key) => !key.startsWith(parent + '/')));
}

function changed(): never {
  throw new Error(
    'This BOM path changed. Refresh the BOM and search again before selecting the line.',
  );
}

function checkRow(line: EditableLine | undefined, hit: StructuralLine) {
  if (
    !line ||
    line.line_id !== hit.occurrence_path.at(-1) ||
    line.part_number !== hit.part_number ||
    line.item_number !== hit.item_number ||
    lineQuantity(line.quantity) !== hit.quantity ||
    line.reference !== hit.reference ||
    line.effective_from !== hit.effective_from ||
    line.effective_to !== hit.effective_to ||
    line.unit.trim().toUpperCase() !== hit.unit.trim().toUpperCase()
  )
    changed();
}

function branchVersion(
  branch: Extract<Branch, { status: 'ready' }>,
  revision: string,
  choice?: BomBranchChoice,
) {
  const alternative = branch.alternative;
  const matchesPrimary =
    revision ===
      (branch.preliminary ? revisionName(branch.preliminaryLabel) : branch.sourceRevision) &&
    (!choice || choice.revision === (branch.preliminary ?? 0));
  const matchesDraft =
    !!alternative &&
    revision === revisionName(alternative.revisionLabel) &&
    (!choice || choice.revision === alternative.revision);
  // The service labels both branches in the same column. If labels collide,
  // only an explicit occurrence-specific choice can disambiguate the hit.
  if (matchesPrimary === matchesDraft || (matchesDraft && alternative?.stale)) changed();
  return matchesDraft;
}

export type RevealBomLine = (
  report: StructuralLine[],
  hit: StructuralLine,
  signal: AbortSignal,
) => Promise<void>;

export async function revealBomLine(
  root: Pick<EngineeringBom, 'parent_part_number' | 'source_revision'>,
  rows: EditableLine[],
  view: BranchView,
  choices: BomBranchChoice[],
  report: StructuralLine[],
  hit: StructuralLine,
  read: (part: string, signal: AbortSignal) => Promise<EngineeringBom>,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const ids = hit.occurrence_path;
  const parent = root.parent_part_number;
  if (
    !ids.length ||
    ids.length > 128 ||
    ids.length !== hit.position_path.length ||
    ids.length + 1 !== hit.path.length ||
    hit.path[0] !== parent
  )
    changed();
  // A matching part number can occur many times in one assembly. Resolve
  // every prefix by line identity and reject missing or duplicate evidence.
  const chain = new Map<string, StructuralLine>();
  for (const candidate of report) {
    const path = candidate.occurrence_path;
    if (path.length > ids.length || !path.every((id, i) => id === ids[i])) continue;
    const key = '/' + path.join('/');
    if (chain.has(key)) changed();
    chain.set(key, candidate);
  }
  const selected = new Map(
    choices.map((choice) => ['/' + choice.occurrence_path.join('/'), choice]),
  );
  const branches = new Map(view.branches);
  let expanded = new Set(view.expanded),
    draftBranches = new Set(view.draftBranches);
  let children = rows;
  let key = '';
  for (let depth = 0; depth < ids.length; depth++) {
    key += '/' + ids[depth];
    const match = chain.get(key);
    if (
      !match ||
      match.path.length !== depth + 2 ||
      !match.path.every((part, i) => part === hit.path[i]) ||
      match.part_number !== hit.path[depth + 1] ||
      match.position_path.length !== depth + 1 ||
      !match.position_path.every((position, i) => position === hit.position_path[i]) ||
      match.position !== hit.position_path[depth] ||
      (depth === 0 && match.revision !== 'Working copy' && match.revision !== root.source_revision)
    )
      changed();
    checkRow(children[match.position - 1], match);
    if (depth === ids.length - 1) {
      if (match !== hit) changed();
      break;
    }
    const part = match.part_number;
    if (hit.path.slice(0, depth + 1).includes(part)) changed();
    const choice = selected.get(key);
    if (choice && choice.part_number !== part) changed();
    let branch = branches.get(part);
    if (branch?.status !== 'ready') {
      const bom = await read(part, signal);
      signal.throwIfAborted();
      if (bom.parent_part_number !== part) changed();
      branch = editorBranch(bom);
      branches.set(part, branch);
    }
    const next = chain.get(key + '/' + ids[depth + 1]);
    if (!next) changed();
    const draft = branchVersion(branch, next.revision, choice);
    if (draftBranches.has(key) !== draft) {
      expanded = withoutDescendants(expanded, key);
      draftBranches = withoutDescendants(draftBranches, key);
    }
    if (draft) draftBranches.add(key);
    else draftBranches.delete(key);
    expanded.add(key);
    children = draft ? branch.alternative!.lines : branch.lines;
  }
  const entry = visibleLines(parent, rows, expanded, branches, draftBranches).find(
    (row) => row.key === key,
  );
  if (!entry) changed();
  return { entry, expanded, draftBranches, branches };
}
