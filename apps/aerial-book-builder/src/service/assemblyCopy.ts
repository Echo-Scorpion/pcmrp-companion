import { lineQuantity } from './engineeringBomLines';
import { copyDescriptionIssue, copyNumberIssue, copyReferenceIssue } from './assemblyCopyIdentity';
import type {
  BomCommandReceipt,
  CopyAssembly,
  CopyBranch,
  CopyEdit,
  CopySource,
  EngineeringBomDisplayLine,
  SaveCopy,
  SavedCopy,
} from './generated/types.gen';

export type Placement = {
  path: string[];
  positions: number[];
  key: string;
  ancestors: CopyAssembly[];
  assembly?: CopyAssembly;
};
export type CopyRow = Placement & { line: EngineeringBomDisplayLine };
export type Replacement = {
  number: string;
  fingerprint: string;
  hasChildren?: boolean;
  unit: string;
  description: string;
  part_type: string;
  part_kind: string;
};
export type LineEdit = { quantity: string; reference: string; replacement?: Replacement };
export type CopyDraft = {
  mode: SaveCopy['mode'];
  proposalId?: string;
  revision: number;
  edits: Record<string, LineEdit>;
  numbers: Record<string, CopyBranch>;
};

const key = (path: string[]) => JSON.stringify(path);
const normalize = (value: string) => value.trim().toUpperCase();
export const copyOccurrenceLimit = 20000;

export function copyTree(source: CopySource) {
  const [parent] = source.assemblies;
  const byPart = new Map(source.assemblies.map((a) => [a.part_number, a]));
  const incomplete = 'Reopen the source to get a complete BOM.';
  if (!parent || byPart.size !== source.assemblies.length) throw new Error(incomplete);
  const visited = new Set<CopyAssembly>();
  const root: Placement = {
    path: [],
    positions: [],
    ancestors: [],
    key: key([]),
    assembly: parent,
  };
  const rows: CopyRow[] = [];
  function walk(node: Placement, current: CopyAssembly) {
    if (node.path.length >= 128 || node.ancestors.includes(current))
      throw new Error('Resolve the circular or too-deep BOM before copying.');
    if (!current.lines.length) throw new Error(incomplete);
    visited.add(current);
    current.lines.forEach((line, i) => {
      const path = [...node.path, line.line_id];
      const assembly = byPart.get(line.part_number);
      if (!!assembly !== line.has_children) throw new Error(incomplete);
      const row = {
        key: key(path),
        path,
        positions: [...node.positions, i + 1],
        ancestors: [...node.ancestors, current],
        line,
        assembly,
      };
      rows.push(row);
      if (rows.length > copyOccurrenceLimit) throw new Error('This BOM exceeds the copy limit.');
      if (assembly) walk(row, assembly);
    });
  }
  walk(root, parent);
  const indexed = new Map(rows.map((r) => [r.key, r]));
  if (
    rows.length !== source.occurrence_count ||
    indexed.size !== rows.length ||
    visited.size !== byPart.size
  )
    throw new Error(incomplete);
  return { source, root, rows, indexed };
}
export type CopyTree = ReturnType<typeof copyTree>;

export function draftFor(source: CopySource, saved?: SavedCopy): CopyDraft {
  const draft: CopyDraft = {
    mode: saved?.mode ?? 'design',
    proposalId: saved?.proposal_id,
    revision: saved?.revision ?? 0,
    edits: {},
    numbers: {},
  };
  if (!saved) return draft;
  const root = source.assemblies[0];
  const expectedSerial = saved.mode === 'serial' ? root.part_number : null;
  const linked = expectedSerial && saved.status === 'approved';
  const byPath = new Map(saved.branches.map((b) => [key(b.occurrence_path), b]));
  const parent = byPath.get(key([]));
  const mismatch =
    'Reopen Saved copies. The proposal does not match its source or selected changes.';
  if (
    source.source_fingerprint !== saved.source.source_fingerprint ||
    saved.source_part_number !== root.part_number ||
    saved.source_revision !== root.revision ||
    saved.serial_number !== expectedSerial ||
    (expectedSerial && (!source.serial_eligible || !saved.changes.length)) ||
    parent?.new_part_number !== saved.root_part_number ||
    parent?.description !== saved.description ||
    parent?.source_part_number !== root.part_number ||
    saved.branch_count !== byPath.size ||
    saved.branches.length !== byPath.size ||
    (linked
      ? saved.serial_link?.serial_number !== expectedSerial ||
        saved.serial_link?.root_part_number !== saved.root_part_number
      : saved.serial_link !== null)
  )
    throw new Error(mismatch);
  checkSavedBranches(source, saved, byPath, mismatch);
  for (const branch of saved.branches) {
    const { occurrence_path, new_part_number, description, part_type } = branch;
    draft.numbers[key(occurrence_path)] = {
      occurrence_path,
      new_part_number,
      description,
      part_type,
    };
  }
  for (const change of saved.changes) {
    const path = change.occurrence_path;
    const branch = byPath.get(key(path.slice(0, -1)));
    const row = branch?.lines.find((r) => r.line_id === path.at(-1));
    if (
      !row ||
      draft.edits[key(path)] ||
      !!change.replacement !== !!change.replacement_fingerprint ||
      (change.replacement && change.replacement !== row.part_number) ||
      (change.quantity != null && change.quantity !== row.quantity) ||
      (change.reference != null && change.reference !== row.reference)
    )
      throw new Error(mismatch);
    draft.edits[key(path)] = {
      quantity: String(row.quantity),
      reference: row.reference,
      replacement:
        change.replacement && change.replacement_fingerprint
          ? {
              number: row.part_number,
              hasChildren: row.has_children,
              description: row.description,
              unit: row.unit,
              part_kind: row.part_kind ?? '',
              part_type: row.part_category ?? '',
              fingerprint: change.replacement_fingerprint,
            }
          : undefined,
    };
  }
  return draft;
}

// Review renders the captured lines plus explicit edits. Check that this reconstruction
// describes the actual saved BOMs, including every sibling outside the edited path.
function checkSavedBranches(
  source: CopySource,
  saved: SavedCopy,
  branches: Map<string, SavedCopy['branches'][number]>,
  mismatch: string,
) {
  const originals = new Map(source.assemblies.map((a) => [a.part_number, a]));
  const captured = new Set(originals.keys());
  for (const assembly of source.assemblies)
    for (const line of assembly.lines) captured.add(line.part_number);
  const used = new Set(captured);
  for (const edit of saved.changes) if (edit.replacement) used.add(edit.replacement);
  const edits = new Map(saved.changes.map((change) => [key(change.occurrence_path), change]));
  const required = new Set([key([])]);
  for (const { occurrence_path: path } of saved.changes) {
    if (!path.length) throw new Error(mismatch);
    for (let i = 1; i < path.length; i++) required.add(key(path.slice(0, i)));
  }
  if (required.size !== branches.size) throw new Error(mismatch);
  const linked = new Set([key([])]);
  for (const [path, branch] of branches) {
    const original = originals.get(branch.source_part_number);
    const number = normalize(branch.new_part_number);
    if (
      !required.has(path) ||
      !original ||
      copyNumberIssue(number, used.has(number)) ||
      copyDescriptionIssue(branch.description) ||
      branch.unit !== original.unit ||
      branch.lines.length !== original.lines.length
    )
      throw new Error(mismatch);
    used.add(number);
    const ancestors = new Set([branch.source_part_number]);
    for (let i = 0; i < branch.occurrence_path.length; i++) {
      const parent = branches.get(key(branch.occurrence_path.slice(0, i)));
      if (!parent) throw new Error(mismatch);
      ancestors.add(parent.source_part_number);
    }
    original.lines.forEach((before, index) => {
      const id = key([...branch.occurrence_path, before.line_id]);
      const after = branch.lines[index];
      const edit = edits.get(id);
      const child = branches.get(id);
      if (child) linked.add(id);
      const confirmation = edit?.unit_confirmation;
      if (
        (edit?.replacement &&
          (edit.replacement === before.part_number ||
            ancestors.has(edit.replacement) ||
            (captured.has(edit.replacement) &&
              after.has_children !== originals.has(edit.replacement)))) ||
        (edit &&
          !edit.replacement &&
          (edit.quantity ?? before.quantity) === before.quantity &&
          (edit.reference ?? before.reference) === before.reference) ||
        (child && (child.source_part_number !== before.part_number || edit?.replacement)) ||
        after.line_id !== before.line_id ||
        after.part_number !== (child?.new_part_number ?? edit?.replacement ?? before.part_number) ||
        after.quantity !== (edit?.quantity ?? before.quantity) ||
        after.reference !== (edit?.reference ?? before.reference) ||
        after.item_number !== before.item_number ||
        after.effective_from !== before.effective_from ||
        after.effective_to !== before.effective_to ||
        (!edit?.replacement &&
          (after.unit !== before.unit ||
            after.description !== (child?.description ?? before.description) ||
            after.part_kind !== (child ? 'A' : before.part_kind) ||
            after.part_category !== (child?.part_type || before.part_category) ||
            after.has_children !== before.has_children)) ||
        (confirmation
          ? !edit?.replacement ||
            edit.quantity == null ||
            before.unit.toUpperCase() === after.unit.toUpperCase() ||
            confirmation.from_unit !== before.unit ||
            confirmation.to_unit !== after.unit ||
            confirmation.quantity !== after.quantity
          : after.unit.toUpperCase() !== before.unit.toUpperCase())
      )
        throw new Error(mismatch);
    });
  }
  if (linked.size !== branches.size) throw new Error(mismatch);
}

export function lineEdit(draft: CopyDraft, row: CopyRow): LineEdit {
  return (
    draft.edits[row.key] ?? { quantity: String(row.line.quantity), reference: row.line.reference }
  );
}

export function choosePart(row: CopyRow, current: LineEdit, replacement: Replacement): LineEdit {
  const previous = current.replacement?.unit ?? row.line.unit;
  const sameUnit = previous.toUpperCase() === replacement.unit.toUpperCase();
  const originalUnit = row.line.unit.toUpperCase() === replacement.unit.toUpperCase();
  return {
    ...current,
    replacement,
    quantity: sameUnit ? current.quantity : originalUnit ? String(row.line.quantity) : '',
  };
}

export function changeLine(draft: CopyDraft, row: CopyRow, edit: LineEdit | null): CopyDraft {
  const edits = { ...draft.edits };
  if (
    !edit ||
    (!edit.replacement &&
      edit.quantity === String(row.line.quantity) &&
      edit.reference === row.line.reference)
  )
    delete edits[row.key];
  else edits[row.key] = edit;
  return { ...draft, edits };
}

function branchFor(draft: CopyDraft, node: Placement): CopyBranch {
  return (
    draft.numbers[node.key] ?? {
      occurrence_path: node.path,
      new_part_number: '',
      description: node.assembly?.description ?? '',
    }
  );
}

export function numberBranch(
  draft: CopyDraft,
  node: Placement,
  fields: Partial<Omit<CopyBranch, 'occurrence_path'>>,
): CopyDraft {
  return {
    ...draft,
    numbers: { ...draft.numbers, [node.key]: { ...branchFor(draft, node), ...fields } },
  };
}

export function planDraft(tree: CopyTree, draft: CopyDraft) {
  const source = tree.source;
  const root = source.assemblies[0];
  const affected = new Set([tree.root.key]);
  const changes: CopyEdit[] = [];
  // Keep in-progress input (e.g. "1.") without treating formatting as an Engineering change.
  const changed = tree.rows.filter((row) => {
    const edit = draft.edits[row.key];
    return (
      edit &&
      (edit.replacement ||
        edit.reference !== row.line.reference ||
        lineQuantity(edit.quantity) !== row.line.quantity)
    );
  });
  const changedKeys = new Set(changed.map((row) => row.key));
  const problems: string[] = [];
  if (draft.mode === 'serial' && (!source.serial_eligible || !changed.length))
    problems.push('Select at least one change for this serial.');
  for (const row of changed) {
    const { quantity, reference, replacement } = draft.edits[row.key];
    const usage = lineQuantity(quantity);
    const line = row.line;
    const path = row.path;
    for (let n = 1; n < path.length; n++) affected.add(key(path.slice(0, n)));
    const different = replacement && replacement.unit.toUpperCase() !== line.unit.toUpperCase();
    const invalidReference = reference !== line.reference && copyReferenceIssue(reference);
    if (invalidReference) {
      problems.push(invalidReference + ' at position ' + row.positions.join('.') + '.');
      continue;
    }
    if (
      !usage ||
      Math.abs(usage) >= 10000000 ||
      usage.toFixed(4).length > 12 ||
      Number(usage.toFixed(4)) !== usage
    ) {
      problems.push(
        'Enter the usage per parent for ' +
          line.part_number +
          ' at position ' +
          row.positions.join('.') +
          '.',
      );
      continue;
    }
    changes.push({
      occurrence_path: path,
      ...(replacement && {
        replacement: replacement.number,
        replacement_fingerprint: replacement.fingerprint,
      }),
      ...(reference !== line.reference && { reference }),
      ...((different || usage !== line.quantity) && { quantity: usage }),
      ...(different && {
        unit_confirmation: { from_unit: line.unit, to_unit: replacement.unit, quantity: usage },
      }),
    });
  }
  const placements = [tree.root, ...tree.rows.filter((row) => affected.has(row.key))];
  if (placements.length > 100 || changed.length > 1000)
    problems.push('A copy can contain up to 100 new assemblies and 1,000 edited components.');
  if (placements.some((node) => draft.edits[node.key]?.replacement))
    problems.push('Undo the replacement or the changes inside this assembly.');
  const componentProblem = problems[0];
  const branches = placements.map((node) => branchFor(draft, node));
  const used = new Set([
    root.part_number,
    ...tree.rows.map((row) => row.line.part_number),
    ...changes.flatMap((change) => (change.replacement ? [change.replacement] : [])),
  ]);
  const repeated = new Set<string>();
  for (const branch of branches) {
    const number = normalize(branch.new_part_number);
    if (used.has(number)) repeated.add(number);
    used.add(number);
  }
  const identityIssues = branches.map((branch, i) => {
    const node = placements[i];
    const number = normalize(branch.new_part_number);
    const issues = {
      number: copyNumberIssue(number, repeated.has(number)),
      description: copyDescriptionIssue(branch.description),
    };
    const problem = issues.number ?? issues.description;
    if (problem) {
      const position = i ? 'Position ' + node.positions.join('.') : 'Root';
      problems.push(position + ' · ' + node.assembly!.part_number + ' · ' + problem);
    }
    return issues;
  });
  const command: SaveCopy | null = problems.length
    ? null
    : {
        action: 'save_copy',
        mode: draft.mode,
        source_part_number: root.part_number,
        source_fingerprint: source.source_fingerprint,
        expected_revision: draft.revision,
        ...(draft.proposalId && { proposal_id: draft.proposalId }),
        serial_number: draft.mode === 'serial' ? root.part_number : null,
        branches: branches.map((branch) => ({
          ...branch,
          new_part_number: normalize(branch.new_part_number),
          description: branch.description.trim(),
        })),
        changes,
      };
  return {
    placements,
    branches,
    identityIssues,
    changes,
    changed,
    changedKeys,
    affected,
    componentProblem,
    problems,
    command,
  };
}
export type CopyPlan = ReturnType<typeof planDraft>;

// The service orders child branches before parents. Siblings may appear in any order.
export function confirmCopyReceipt(
  receipt: BomCommandReceipt,
  expected: {
    proposalId?: string;
    revision: number;
    status: string;
    parents: string[];
  },
) {
  const parentSet = new Set(receipt.parents);
  if (
    !receipt.proposal_id ||
    (expected.proposalId && expected.proposalId !== receipt.proposal_id) ||
    receipt.status !== expected.status ||
    receipt.revision !== expected.revision ||
    receipt.parents.length !== expected.parents.length ||
    parentSet.size !== expected.parents.length ||
    receipt.parents.at(-1) !== expected.parents.at(-1) ||
    expected.parents.some((n) => !parentSet.has(n))
  ) {
    throw new Error(
      'The reply did not match the whole copy. Reopen Saved copies to confirm its status.',
    );
  }
  return receipt.proposal_id;
}
