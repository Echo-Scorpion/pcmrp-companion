import type { CopyDraft, CopyPlan, CopyRow, CopyTree, Replacement } from './assemblyCopy';
import { copyOccurrenceLimit } from './assemblyCopy';

export type SharedPlacement = {
  positions: number[];
  target: string[];
  detail?: 'Substitution' | 'Inside a substituted assembly' | 'Edited usage or reference';
};

type Subtree = { rows: CopyRow[]; depth: number };
export type ReplacementTrees = ReadonlyMap<string, CopyTree | null>;

// Use an unedited occurrence as a template. A replacement links the existing
// assembly, even if the engineer is making a separate copy at another position.
function capturedSubtree(tree: CopyTree, index: number): Subtree {
  const depth = tree.rows[index].positions.length;
  let end = index + 1;
  while (end < tree.rows.length && tree.rows[end].positions.length > depth) end++;
  return { rows: tree.rows.slice(index + 1, end), depth };
}

export function copyImpact(
  tree: CopyTree,
  draft: CopyDraft,
  plan: CopyPlan,
  replacements?: ReplacementTrees,
) {
  const copies = plan.placements.map((node, i) => ({
    node,
    number: plan.branches[i].new_part_number.trim().toUpperCase(),
    otherParents: node.assembly!.parents.filter(
      (part) => part !== node.ancestors.at(-1)?.part_number,
    ),
  }));
  const newNumbers = new Map(
    copies.map(({ node, number }) => [node.key, number || 'Number needed']),
  );
  const shared: SharedPlacement[] = [];
  const retained: SharedPlacement[] = [];
  const replacedParts = new Set(
    plan.changed
      .filter((row) => draft.edits[row.key]?.replacement)
      .map((row) => row.line.part_number),
  );
  const parts = new Set<string>();
  const missing = new Map<string, Replacement>();
  const subtrees = new Map<string, Subtree & { retained: CopyRow[] }>();
  const captured = new Map<string, number>();
  tree.rows.forEach((row, i) => {
    if (row.assembly && !captured.has(row.line.part_number)) captured.set(row.line.part_number, i);
  });
  // Reusing a large BOM many times can yield millions of occurrences. The
  // totals include all of them, with display rows bounded by the copy limit.
  let sharedCount = 0;
  let retainedCount = 0;

  function addChildren(replacement: Replacement, parent: SharedPlacement) {
    const { number, fingerprint } = replacement;
    const index = captured.get(number);
    const external = replacements?.get(fingerprint);
    const key = JSON.stringify([number, fingerprint]);
    let subtree = subtrees.get(key);
    if (!subtree) {
      let source: Subtree;
      if (index !== undefined) source = capturedSubtree(tree, index);
      else if (external?.root.assembly?.part_number === number)
        source = { rows: external.rows, depth: 0 };
      else {
        if (replacement.hasChildren ?? replacement.part_kind === 'A')
          missing.set(fingerprint, replacement);
        return;
      }
      subtree = {
        ...source,
        retained: source.rows.filter((member) => replacedParts.has(member.line.part_number)),
      };
      subtrees.set(key, subtree);
      for (const member of subtree.rows) parts.add(member.line.part_number);
    }
    const { rows, depth } = subtree;
    sharedCount += rows.length;
    retainedCount += subtree.retained.length;
    function append(list: SharedPlacement[], members: CopyRow[]) {
      for (const member of members) {
        if (list.length >= copyOccurrenceLimit) break;
        list.push({
          positions: [...parent.positions, ...member.positions.slice(depth)],
          target: [
            ...parent.target,
            ...member.ancestors.slice(depth + 1).map((a) => a.part_number),
            member.line.part_number,
          ],
          detail: 'Inside a substituted assembly',
        });
      }
    }
    append(shared, rows);
    append(retained, subtree.retained);
  }

  const substitutions: { row: CopyRow; replacement: Replacement }[] = [];
  let replacedDepth = Infinity;
  const path = [newNumbers.get(tree.root.key)!];
  for (const row of tree.rows) {
    if (row.path.length > replacedDepth) continue;
    const replacement = draft.edits[row.key]?.replacement;
    replacedDepth = replacement ? row.path.length : Infinity;
    const number = replacement?.number ?? newNumbers.get(row.key) ?? row.line.part_number;
    path.length = row.positions.length;
    path.push(number);
    if (!replacement && newNumbers.has(row.key)) continue;
    parts.add(number);
    sharedCount++;
    const placement: SharedPlacement = {
      positions: row.positions,
      target: [...path],
      detail: replacement
        ? 'Substitution'
        : plan.changedKeys.has(row.key)
          ? 'Edited usage or reference'
          : undefined,
    };
    if (shared.length < copyOccurrenceLimit) shared.push(placement);
    if (replacedParts.has(number)) {
      retainedCount++;
      if (retained.length < copyOccurrenceLimit) retained.push(placement);
    }
    if (replacement) {
      substitutions.push({ row, replacement });
      addChildren(replacement, placement);
    }
  }

  function route(row: CopyRow) {
    const original = row.ancestors.map((a) => a.part_number);
    const target = original.map(
      (part, i) => newNumbers.get(JSON.stringify(row.path.slice(0, i))) ?? part,
    );
    return {
      source: [...original, row.line.part_number],
      target: [
        ...target,
        newNumbers.get(row.key) ??
          draft.edits[row.key]?.replacement?.number ??
          row.line.part_number,
      ],
    };
  }
  return {
    copies,
    shared,
    route,
    substitutions,
    retained,
    retainedCount,
    sharedParts: parts.size,
    sharedCount,
    missing: [...missing.values()],
  };
}
