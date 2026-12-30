import { validIndividualPart } from '../../../apps/aerial-book-builder/src/service/individualIdentity.ts';

type Occurrence = { path: readonly string[]; occurrence_path: readonly string[] };
type Change = { occurrencePath: readonly string[]; replacementPart: string };
export type CopyLine = {
  lineId: string;
  sourcePart: string;
  targetPart: string | null;
  action: 'reuse' | 'replace' | 'copy';
};
export type CopyBranch = {
  occurrencePath: readonly string[];
  sourcePart: string;
  targetPart: string | null;
  action: 'copy';
  lines: CopyLine[];
};

export const occurrenceKey = (path: readonly string[]) => JSON.stringify(path);
const rootKey = occurrenceKey([]);

function part(value: string) {
  const number = value.trim().toUpperCase();
  if (!validIndividualPart(number)) throw new Error('Enter a valid part number.');
  return number;
}

export type BomCopyInput = (
  | { mode: 'serial'; serialNumber: string }
  | { mode: 'design'; serialNumber?: never }
) & {
  sourcePart: string;
  sourceRevision: string;
  rows: readonly Occurrence[];
  changes: readonly Change[];
  numbers: Readonly<Record<string, string>>;
  copyBranches?: readonly (readonly string[])[];
};

/** Read-only occurrence-level preview. Direct children retain their original order and identity.
 * A save must resolve every assigned number against Inventory and recheck complete source revisions.
 */
export function planBomCopy({
  mode,
  serialNumber,
  sourcePart,
  sourceRevision,
  rows,
  changes,
  numbers,
  copyBranches = [],
}: BomCopyInput) {
  const root = part(sourcePart);
  if (mode === 'design' && serialNumber !== undefined)
    throw new Error('Choose an independent design without a serial number.');
  const serialPart = mode === 'serial' ? part(serialNumber) : null;
  if (rows.length > 20000 || changes.length > 1000 || copyBranches.length > 1000)
    throw new Error('Narrow the selection to a smaller BOM.');

  const paths = new Map<string, Occurrence>([[rootKey, { path: [root], occurrence_path: [] }]]);
  const children = new Map<string, Occurrence[]>();
  const existing = new Set([root]);
  if (serialPart) existing.add(serialPart);
  for (const row of rows) {
    const ids = row.occurrence_path;
    if (
      row.path[0] !== root ||
      row.path.length !== ids.length + 1 ||
      !ids.length ||
      ids.length > 128 ||
      ids.some((id) => !id || id.length > 256)
    )
      throw new Error('Reload the BOM to get a complete occurrence path.');
    const key = occurrenceKey(ids);
    if (paths.has(key)) throw new Error('Reload the BOM to resolve a duplicate occurrence.');
    paths.set(key, row);
    existing.add(row.path.at(-1)!);
    const parent = occurrenceKey(ids.slice(0, -1));
    const lines = children.get(parent);
    if (lines) lines.push(row);
    else children.set(parent, [row]);
  }
  for (const [parentKey, lines] of children) {
    const parent = paths.get(parentKey);
    if (!parent || lines.some((line) => parent.path.some((value, i) => line.path[i] !== value)))
      throw new Error('Reload the complete BOM before choosing a branch.');
  }

  const affected = new Set<string>();
  const replacements = new Map<string, string>();
  function markAncestors(ids: readonly string[]) {
    const row = paths.get(occurrenceKey(ids));
    if (!row) throw new Error('The selected occurrence has changed. Reload the BOM.');
    if (new Set(row.path).size !== row.path.length)
      throw new Error('Resolve the circular BOM before copying this branch.');
    for (let length = 0; length <= ids.length; length++)
      affected.add(occurrenceKey(ids.slice(0, length)));
  }
  if (mode === 'design') affected.add(rootKey);
  if (mode === 'serial' && copyBranches.length)
    throw new Error('Select the component changes for this serial.');
  for (const ids of copyBranches) {
    const key = occurrenceKey(ids);
    if (!children.has(key)) throw new Error('Select a branch with a BOM to copy.');
    markAncestors(ids);
  }
  for (const change of changes) {
    const key = occurrenceKey(change.occurrencePath);
    const row = paths.get(key);
    if (!row || !change.occurrencePath.length)
      throw new Error('Choose a component occurrence to replace.');
    if (replacements.has(key)) throw new Error('Choose one replacement per occurrence.');
    const replacement = part(change.replacementPart);
    if (row.path.includes(replacement))
      throw new Error('Choose a different component outside its ancestor path.');
    existing.add(replacement);
    replacements.set(key, replacement);
    markAncestors(change.occurrencePath.slice(0, -1));
  }

  const targetNumbers = new Map<string, string | null>();
  const missingNumbers: string[] = [];
  for (const key of affected) {
    if (replacements.has(key))
      throw new Error('Choose either a replacement assembly or changes inside it.');

    const input = numbers[key]?.trim();
    if (!input) {
      missingNumbers.push(key);
      targetNumbers.set(key, null);
      continue;
    }
    const number = part(input);
    if (existing.has(number))
      throw new Error('Use a different new part number for each copied BOM.');
    existing.add(number);
    targetNumbers.set(key, number);
  }

  const branches: CopyBranch[] = [...affected].map((key) => {
    const row = paths.get(key)!;
    const lines: CopyLine[] = (children.get(key) ?? []).map((line) => {
      const id = occurrenceKey(line.occurrence_path),
        source = line.path.at(-1)!;
      if (replacements.has(id))
        return {
          lineId: line.occurrence_path.at(-1)!,
          sourcePart: source,
          targetPart: replacements.get(id)!,
          action: 'replace',
        };
      if (targetNumbers.has(id))
        return {
          lineId: line.occurrence_path.at(-1)!,
          sourcePart: source,
          targetPart: targetNumbers.get(id)!,
          action: 'copy',
        };
      return {
        lineId: line.occurrence_path.at(-1)!,
        sourcePart: source,
        targetPart: source,
        action: 'reuse',
      };
    });
    return {
      occurrencePath: row.occurrence_path,
      sourcePart: row.path.at(-1)!,
      targetPart: targetNumbers.get(key)!,
      action: 'copy',
      lines,
    };
  });
  branches.sort((a, b) => b.occurrencePath.length - a.occurrencePath.length);
  const rootPart = targetNumbers.get(rootKey) ?? null;
  const ready = rootPart !== null && !missingNumbers.length;
  return {
    mode,
    sourcePart: root,
    sourceRevision,
    rootPart,
    serialPart,
    serialLink: ready && serialPart ? { serialNumber: serialPart, bomPart: rootPart } : null,
    branches,
    missingNumbers,
    ready,
  };
}
