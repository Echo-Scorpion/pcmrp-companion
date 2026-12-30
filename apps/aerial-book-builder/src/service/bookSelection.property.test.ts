import { expect, it } from 'vitest';
import {
  bookNumbersText,
  bookTypeChoices,
  parseBookNumbers,
  sameBookAction,
  type BookAction,
} from './bookSelection';

it('round trips every selected or forced identifier through the editable Book list', () => {
  const parts = ['A', 'A B', 'A,B', 'A"B', '"B"', 'ABC 1/2"', '跨', 'A  B', '01', '001'];
  for (const first of parts) {
    for (const second of parts) {
      const saved = [first, second, first];
      const result = parseBookNumbers(bookNumbersText(saved));
      expect(result.error).toBeNull();
      expect(result.numbers).toEqual(first === second ? [first] : [first, second]);
      expect(parseBookNumbers(bookNumbersText(result.numbers))).toEqual(result);
    }
  }
});

it('accepts complete pasted Book lists and never admits a partial or out-of-bounds list', () => {
  for (const separator of [',', ', ', ' ', '\t', '\r\n', ' ,\n, ']) {
    const pasted = ['  a', '01', 'A', '"b c"', '"a,b"', 'd"'].join(separator);
    expect(parseBookNumbers(pasted)).toEqual({
      numbers: ['A', '01', 'B C', 'A,B', 'D"'],
      error: null,
    });
  }
  for (const id of ['"', '"unfinished', '"B"C', '""', '"A\tB"', 'D\u0001', 'A'.repeat(257)]) {
    const result = parseBookNumbers('SO1, ' + id + ', SO2');
    expect(result.error).toBeTruthy();
    expect(result.numbers).toEqual([]);
  }
  const maximum = '𐐀'.repeat(256);
  for (const length of [1, 499, 500, 501]) {
    const ids = [maximum, ...Array.from({ length: length - 1 }, (_, i) => 'UNIT-' + i)];
    const result = parseBookNumbers([...ids, maximum].join(', '));
    expect(result.numbers).toEqual(length > 500 ? [] : ids);
    expect(!!result.error).toBe(length > 500);
  }
});

it('matches unconfirmed Book work only by its original scope and unordered identity set', () => {
  const names = ['SO1', 'SO10', 'SO 1'];
  const selections: { action: BookAction; group: string }[] = [];
  for (const scope of ['sales_order', 'aerials'] as const) {
    for (let mask = 1; mask < 1 << names.length; mask++) {
      const ids = names.filter((_, bit) => mask & (1 << bit));
      for (const values of [
        ids,
        [...ids].reverse(),
        ids.map((id) => ' ' + id.toLowerCase() + ' '),
      ]) {
        selections.push({ action: { kind: 'prepare', [scope]: values }, group: scope + mask });
      }
    }
  }
  for (const preparation_id of ['1'.repeat(32), '2'.repeat(32)]) {
    selections.push({ action: { kind: 'generate', preparation_id }, group: preparation_id });
  }
  for (const left of selections) {
    for (const right of selections) {
      expect(sameBookAction(left.action, right.action)).toBe(left.group === right.group);
    }
  }
});

it('applies saved Book exclusions only to eligible types in the current shared Settings', () => {
  for (let flags = 0; flags < 16; flags++) {
    const types = [
      { name: 'SUB ASSEMBLY', is_work_order: !!(flags & 1), show_in_shipout: !!(flags & 2) },
      { name: 'New', is_work_order: !!(flags & 4), show_in_shipout: !!(flags & 8) },
    ];
    for (const old of ['sub_assembly', 'Sub Assembly', 'SUB ASSEMBLY']) {
      for (const kept of [true, false]) {
        const saved = Object.freeze({ [old]: kept, Removed: true });
        for (const field of ['is_work_order', 'show_in_shipout'] as const) {
          expect(bookTypeChoices(types, field, saved)).toEqual({
            ...(types[0][field] && { 'SUB ASSEMBLY': kept }),
            ...(types[1][field] && { New: true }),
          });
        }
      }
    }
  }
});
