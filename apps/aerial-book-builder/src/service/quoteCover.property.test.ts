import { expect, it } from 'vitest';

import { quoteGroups, suggestQuoteSuppliers, supplierKey } from './quoteGroups';

const vendor = (supplier_id: string) => ({ supplier_id, name: 'Workshop' });
const fixed = (count: number) => Array.from({ length: count }, (_, i) => vendor('Fixed' + i));
const part = (part_number: string) => ({
  part_number,
  quantity: '1',
  stock_unit: 'EA',
  description: 'Plate',
});

it('finds a permitted cover whenever an independent enumeration of recipient sets finds one', () => {
  // Enumerate lists of supplier IDs independently of the implementation's line masks.
  const lists = ['A', 'B', 'C', 'AB', 'AC', 'BC', 'ABC'];
  const prior = fixed(23);
  const ids = ['1', '2', '3', '4'];
  const pairs = ['AB', 'AC', 'BC'];
  let checked = 0;
  for (const a of lists)
    for (const b of lists)
      for (const c of lists)
        for (const d of lists) {
          const rows = [a, b, c, d];
          const possible = pairs.some((pair) =>
            rows.every((ids) => [...pair].some((id) => ids.includes(id))),
          );
          const options = Object.fromEntries(rows.map((row, i) => [ids[i], [...row].map(vendor)]));
          const picks = suggestQuoteSuppliers(prior, ids, options, new Set(), {});
          const recipients = new Set(picks.map(supplierKey));
          const covered = rows.every((row) => [...row].some((id) => recipients.has(id)));
          if (
            picks.length > 25 ||
            picks.length !== recipients.size ||
            covered !== possible ||
            prior.some((s) => !recipients.has(supplierKey(s)))
          ) {
            throw Error(JSON.stringify({ rows, possible, recipients: [...recipients] }));
          }
          checked++;
        }
  expect(checked).toBe(2401);
});

it('keeps the last of 25 lines in the supplier search and respects both kinds of exclusions', () => {
  const prior = fixed(23);
  const lines = Array.from({ length: 25 }, (_, n) => part(String(n)));
  // A is the preferred supplier for both common line groups. B and C are
  // required by the two exceptional lines, including the highest bit.
  const allowed = lines.map((_, i) => (i === 24 ? 'CE' : i === 23 ? 'BD' : i % 2 ? 'AC' : 'AB'));
  const options = Object.fromEntries(
    lines.map(({ part_number }, i) => [part_number, [...(allowed[i] + 'XY')].map(vendor)]),
  );
  const excluded = { Y: lines.map((l) => l.part_number) };
  for (const order of [lines, [...lines].reverse()]) {
    const picks = suggestQuoteSuppliers(
      prior,
      order.map((l) => l.part_number),
      options,
      new Set(['X']),
      excluded,
    );
    expect(picks.slice(0, 23)).toEqual(prior);
    expect(picks.slice(23).map(supplierKey).sort()).toEqual(['B', 'C']);
    expect(quoteGroups(order, picks, options, excluded).missing).toEqual([]);
  }
});

it('treats a missing lookup as no choices even if the part name matches an object property', () => {
  for (const label of ['constructor', 'toString', '__proto__', 'valueOf']) {
    const line = part(label);
    expect(suggestQuoteSuppliers([], [label], {}, new Set(), {})).toEqual([]);
    expect(quoteGroups([line], [vendor('A')], {}, {}).missing).toEqual([line]);
    const options = { [label]: [vendor('A')] };
    expect(suggestQuoteSuppliers([], [label], options, new Set(), {})).toEqual([vendor('A')]);
    expect(quoteGroups([line], [vendor('A')], options, {}).missing).toEqual([]);
  }
});
