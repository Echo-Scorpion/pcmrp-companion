import type { QuoteLine, QuoteSupplier } from './supplierQuoteClient';

export type PartSuppliers = Record<string, QuoteSupplier[]>;
export type SupplierGroup = { lines: QuoteLine[]; suppliers: QuoteSupplier[] };
export const maxQuoteSuppliers = 25;

export function supplierKey(supplier: QuoteSupplier) {
  return supplier.supplier_id.toUpperCase();
}

// The request builder accepts up to 25 distinct lines. When an otherwise
// valid suggestion leaves gaps, try alternate picks without disturbing an
// explicit recipient. Each bit represents one *still eligible* line.
function coverShortfall(groups: QuoteSupplier[][], slots: number): QuoteSupplier[] | undefined {
  if (slots < 1 || groups.length > 25) return;
  const covers = new Map<string, number>();
  groups.forEach((group, index) => {
    for (const vendor of group) {
      const id = supplierKey(vendor);
      covers.set(id, (covers.get(id) ?? 0) | (1 << index));
    }
  });
  const choices = groups.map((group) => {
    const options = new Map<number, QuoteSupplier>();
    for (const vendor of group) {
      const mask = covers.get(supplierKey(vendor))!;
      if (!options.has(mask)) options.set(mask, vendor);
    }
    return [...options];
  });
  const combined = choices.map((group) => group.reduce((all, [mask]) => all | mask, 0));
  // A capacity bound also handles dense sets of overlapping alternatives.
  const size = (bits: number) => {
    let count = 0;
    for (let rest = bits; rest; rest &= rest - 1) count++;
    return count;
  };
  const largest = [...covers.values()].reduce((best, mask) => Math.max(best, size(mask)), 0);
  const failed = new Map<number, number>();
  const visit = (open: number, left: number): QuoteSupplier[] | undefined => {
    if (!open) return [];
    if (left * largest < size(open) || (failed.get(open) ?? 0) >= left) return;

    // If no common supplier exists between two lines each requires a slot.
    // Remove every line that could share this one before counting another.
    let separate = open;
    for (let count = 0; separate; count++) {
      if (count >= left) return;
      separate &= ~combined[31 - Math.clz32(separate & -separate)];
    }
    // Any complete cover must include a supplier of this remaining line.
    // The caller sorted the most constrained lines first.
    const next = 31 - Math.clz32(open & -open);
    for (const [mask, vendor] of choices[next]) {
      const rest = visit(open & ~mask, left - 1);
      if (rest) return [vendor, ...rest];
    }
    failed.set(open, left);
    return;
  };
  return visit((1 << groups.length) - 1, slots);
}

function optionsForPart(options: PartSuppliers, part: string): QuoteSupplier[] {
  return Object.hasOwn(options, part) ? options[part] : [];
}

export function suggestQuoteSuppliers(
  current: QuoteSupplier[],
  parts: string[],
  options: PartSuppliers,
  removed: ReadonlySet<string>,
  excluded: Record<string, string[]>,
) {
  const chosen = new Map(current.map((s) => [supplierKey(s), s]));
  const choices = parts.map((part) =>
    optionsForPart(options, part).filter((supplier) => {
      const key = supplierKey(supplier);
      return !removed.has(key) && !excluded[key]?.includes(part);
    }),
  );
  const available = new Map(choices.flat().map((s) => [supplierKey(s), s]));
  const all = new Map([...chosen, ...available]);
  if (all.size <= maxQuoteSuppliers) return [...all.values()];

  // Keep explicit recipients. Start with the part with the fewest alternatives.
  // When slots are scarce, prefer an option covering more of the remaining
  // parts. At the last slot this finds a shared supplier whenever one exists.
  const manual = current.filter((s) => s.supplier_id.startsWith('manual:'));
  const needed = choices
    .filter(
      (group, index) =>
        group.length &&
        !group.some((s) => chosen.has(supplierKey(s))) &&
        !manual.some((s) => !excluded[supplierKey(s)]?.includes(parts[index])),
    )
    .sort((a, b) => a.length - b.length);
  let remaining = needed;
  while (remaining.length && chosen.size < maxQuoteSuppliers) {
    const candidates = remaining[0];
    let pick = candidates[0];
    if (chosen.size + remaining.length > maxQuoteSuppliers && candidates.length > 1) {
      const count = new Map<string, number>();
      for (const group of remaining) {
        for (const key of new Set(group.map(supplierKey)))
          count.set(key, (count.get(key) ?? 0) + 1);
      }
      for (const candidate of candidates) {
        if (count.get(supplierKey(candidate))! > count.get(supplierKey(pick))!) pick = candidate;
      }
    }
    const key = supplierKey(pick);
    chosen.set(key, pick);
    remaining = remaining.filter((group) => !group.some((s) => supplierKey(s) === key));
  }
  if (remaining.length) {
    const alternate = coverShortfall(
      needed,
      maxQuoteSuppliers - new Set(current.map(supplierKey)).size,
    );
    if (alternate) {
      chosen.clear();
      for (const supplier of [...current, ...alternate])
        chosen.set(supplierKey(supplier), supplier);
    }
  }
  for (const [key, supplier] of available) {
    if (chosen.size >= maxQuoteSuppliers) break;
    if (!chosen.has(key)) chosen.set(key, supplier);
  }
  return [...chosen.values()];
}

export function supplierCoverage(
  supplier: QuoteSupplier,
  lines: QuoteLine[],
  options: PartSuppliers,
) {
  return lines.filter(
    (line) =>
      supplier.supplier_id.startsWith('manual:') ||
      optionsForPart(options, line.part_number).some(
        (listed) => supplierKey(listed) === supplierKey(supplier),
      ),
  );
}

export function quoteGroups(
  lines: QuoteLine[],
  selected: QuoteSupplier[],
  options: PartSuppliers,
  excluded: Record<string, string[]>,
) {
  const groups: SupplierGroup[] = [];
  const covered = new Set<string>();
  const empty: QuoteSupplier[] = [];
  for (const supplier of selected) {
    const coveredLines = supplierCoverage(supplier, lines, options).filter(
      (line) => !excluded[supplierKey(supplier)]?.includes(line.part_number),
    );
    if (!coveredLines.length) {
      empty.push(supplier);
      continue;
    }
    // Suppliers who cover the very same lines can compete in one comparison.
    const previous = groups.find(
      (group) =>
        group.suppliers.length < 10 &&
        group.lines.length === coveredLines.length &&
        group.lines.every((line, index) => line.part_number === coveredLines[index].part_number),
    );
    if (previous) previous.suppliers.push(supplier);
    else groups.push({ lines: coveredLines, suppliers: [supplier] });
    for (const line of coveredLines) covered.add(line.part_number);
  }
  return { groups, empty, missing: lines.filter((line) => !covered.has(line.part_number)) };
}
