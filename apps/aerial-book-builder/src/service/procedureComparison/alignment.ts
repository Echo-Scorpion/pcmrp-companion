import type { ProcedureStep } from '../generated/types.gen';

// Signed steps have no persistent ID. Compare content exactly before using a
// unique title or a unique instruction/result pair to recognize an edited step.
// The key stays in memory and never becomes a React key, label or stored value.
export function signature(value: unknown) {
  return JSON.stringify(value, (_, item) => {
    if (item == null || item === false || (Array.isArray(item) && !item.length)) return undefined;
    if (typeof item !== 'object' || Array.isArray(item)) return item;
    return Object.fromEntries(
      Object.keys(item)
        .sort()
        .map((key) => [key, item[key]]),
    );
  });
}

type Position = {
  before?: number;
  after?: number;
  uncertain?: boolean;
  repeated?: boolean;
  moved?: boolean;
};

function index(steps: ProcedureStep[]) {
  const keys = steps.map((step) => [
    signature(step),
    step.title,
    JSON.stringify([step.instruction, step.expected]),
  ]);
  const lookup = [0, 1, 2].map((field) => {
    const result = new Map<string, number[]>();
    keys.forEach((row, n) => result.set(row[field], [...(result.get(row[field]) ?? []), n]));
    return result;
  });
  return { keys, lookup };
}

function longest(sequence: number[]) {
  const lengths: number[] = [];
  sequence.forEach((value, i) => {
    lengths[i] = 1;
    for (let j = 0; j < i; j++)
      if (sequence[j] < value) lengths[i] = Math.max(lengths[i], lengths[j] + 1);
  });
  return lengths;
}

type Repeat = { old: number[]; next: number[] };

function markMoves(rows: Position[], repeats: Repeat[]) {
  // An insertion shifts numbers without changing the relative order. A step
  // outside every longest ordered sequence is a move. For equivalent choices
  // (a swap), show both changed positions instead of picking an arbitrary one.
  const matched = rows.filter(
    (row): row is Position & { before: number; after: number } =>
      row.before !== undefined && row.after !== undefined,
  );
  const sequence = matched.map((row) => row.before);
  const left = longest(sequence);
  const right = longest(sequence.map((n) => -n).reverse()).reverse();
  const length = Math.max(...left);
  const shifted = left.map((count, i) => count + right[i] - 1 < length);
  matched.forEach((row, i) => {
    if (row.before === row.after || row.repeated) return;
    // The same number of identical steps can cross a unique step. Count on
    // either side of the unique anchor without pairing any repeated copies.
    const crossed = repeats.some(
      ({ old, next }) =>
        old.filter((value) => value < row.before).length !==
        next.filter((value) => value < row.after).length,
    );
    row.moved =
      crossed ||
      shifted[i] ||
      sequence.some((value, j) => !shifted[j] && (i - j) * (row.before - value) < 0);
  });
}

export function align(before: ProcedureStep[], after: ProcedureStep[]): Position[] {
  const a = index(before),
    b = index(after);
  const used = new Set<number>();
  const repeats: Repeat[] = [];
  const results = new Map<number, Position>();
  function match(old: number, next: number, repeated = false) {
    results.set(next, { before: old, after: next, repeated });
    used.add(old);
  }
  for (const [key, old] of a.lookup[0]) {
    const next = b.lookup[0].get(key);
    if (!next) continue;
    if (old.length === 1 && next.length === 1) match(old[0], next[0]);
    else if (old.length === next.length && old.every((position, i) => position === next[i]))
      old.forEach((position) => match(position, position, true));
    else if (old.length === next.length) repeats.push({ old, next });
  }
  const candidates = new Map<number, Set<number>>();
  const reverse = new Map<number, Set<number>>();
  const uncertainOld = new Set<number>(),
    uncertainNew = new Set<number>();
  before.forEach((_, old) => {
    if (used.has(old)) return;
    for (const field of [1, 2]) {
      const key = a.keys[old][field];
      const possible = b.lookup[field].get(key) ?? [];
      for (const next of possible) {
        if (results.has(next)) continue;
        uncertainOld.add(old);
        uncertainNew.add(next);
        if (possible.length !== 1 || a.lookup[field].get(key)?.length !== 1) continue;
        if (!candidates.has(old)) candidates.set(old, new Set());
        if (!reverse.has(next)) reverse.set(next, new Set());
        candidates.get(old)!.add(next);
        reverse.get(next)!.add(old);
      }
    }
  });
  for (const [old, choices] of candidates) {
    const [next] = choices;
    if (choices.size === 1 && reverse.get(next)?.size === 1) match(old, next);
  }
  const rows: Position[] = after.map(
    (_, next) => results.get(next) ?? { after: next, uncertain: uncertainNew.has(next) },
  );
  before.forEach((_, old) => {
    if (!used.has(old)) rows.push({ before: old, uncertain: uncertainOld.has(old) });
  });
  markMoves(rows, repeats);
  return rows;
}

// Draft warnings and translations must follow the same action as the
// revision comparison. For a complete rewrite keep the old same-slot check
// only when neither side already belongs to a different action.
export function stepOrigins(before: ProcedureStep[], after: ProcedureStep[]) {
  const origins = new Map<number, number>();
  const unmatched = new Set<number>();
  for (const row of align(before, after)) {
    if (row.before === undefined) continue;
    if (row.after === undefined) unmatched.add(row.before);
    else origins.set(row.after, row.before);
  }
  for (const n of unmatched) if (n < after.length && !origins.has(n)) origins.set(n, n);
  return origins;
}
