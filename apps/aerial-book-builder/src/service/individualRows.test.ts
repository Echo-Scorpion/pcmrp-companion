import { expect, it } from 'vitest';
import {
  assemblyResults,
  addManualItem,
  componentQuantity,
  manualQuantity,
  parseManualQuantity,
  manualComponentRequirement,
} from './individualRows';

const rows = [
  { partno: 'ASM-1200', descript: 'Weld Frame', parttype: 'FAB' },
  { partno: 'ASM-1300', descript: 'Motor Frame', parttype: 'CNC Plasma' },
  { partno: 'ASM-1400', descript: 'F_R_A_M_E', parttype: 'FAB' },
];

it('matches all requested terms across part and description, including the type filter', () => {
  expect(assemblyResults(rows, ' *frame* & 1200 ', '').items).toEqual([rows[0]]);
  expect(assemblyResults(rows, 'frame', '').items).toEqual(rows.slice(0, 2));
  expect(assemblyResults(rows, 'wlfram & 1200', '').items).toEqual([]);
  expect(assemblyResults(rows, 'wlfram 1201', '').items).toEqual([]);
  expect(assemblyResults(rows, '', 'cnc plasma').items).toEqual([rows[1]]);
});

it('retains manual order and merges normalized quantities without mutating earlier selections', () => {
  const first = addManualItem([], ' asm-1200 ', 'Weld Frame', 3);
  const second = addManualItem(first, 'ASM-1300', 'Motor Frame', 2);
  const third = addManualItem(second, 'asm-1200', 'Changed live description', 4);
  expect(third).toEqual([
    { part_number: 'ASM-1200', description: 'Weld Frame', qty: 7 },
    { part_number: 'ASM-1300', description: 'Motor Frame', qty: 2 },
  ]);
  expect(first[0].qty).toBe(3);
  expect(second[0].qty).toBe(3);
});

it('rounds positive component requirements up and leaves cancelled requirements at zero', () => {
  expect(componentQuantity({ qty_required: 10 }, 3)).toBe(30);
  expect(componentQuantity({ qty_required: 0.3333 }, 3)).toBe(1);
  expect(componentQuantity({ qty_required: 0 }, 3)).toBe(0);
  expect(componentQuantity({ qty_required: -1 }, 3)).toBe(0);
  expect(componentQuantity({ qty_required: Infinity }, 3)).toBe(0);
});

it('uses the displayed exact requirement to suggest a whole manual quantity', () => {
  expect(manualComponentRequirement({ qty_required: 0.14 }, 50).toFixed()).toBe('7');
  expect(componentQuantity({ qty_required: 0.14 }, 50)).toBe(7);
  expect(componentQuantity({ qty_required: 0.140001 }, 50)).toBe(8);
});

it('rejects quantities that cannot be represented exactly in a desktop request', () => {
  for (const value of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() => manualQuantity(value)).toThrow();
  }
  expect(manualQuantity(3)).toBe(3);
  expect(() =>
    addManualItem(
      [{ part_number: 'COMP', description: '', qty: Number.MAX_SAFE_INTEGER }],
      'COMP',
      '',
      1,
    ),
  ).toThrow();
});

it('uses service character bounds for supplementary part identifiers', () => {
  for (const count of [129, 256]) {
    const part = '\u{10400}'.repeat(count);
    expect(addManualItem([], part, 'Unicode assembly', 3)[0]).toEqual({
      part_number: part,
      description: 'Unicode assembly',
      qty: 3,
    });
  }
  expect(() => addManualItem([], '\u{10400}'.repeat(257), '', 1)).toThrow();
});

it('accepts entered Work Order quantities only when the decimal itself is an exact whole unit', () => {
  for (const base of [0n, 1n, 2n, 99n, 10n ** 15n, 2n ** 53n - 1n, 2n ** 53n]) {
    for (const places of [1, 2, 6, 16, 17, 50]) {
      const denominator = 10n ** BigInt(places);
      for (const tail of [0n, 1n, denominator / 2n, denominator - 1n]) {
        const raw = base * denominator + tail;
        const expected =
          raw % denominator === 0n && base > 0n && base < 2n ** 53n ? Number(base) : null;
        expect(parseManualQuantity(base + '.' + String(tail).padStart(places, '0'))).toBe(expected);
        expect(parseManualQuantity(raw + 'e-' + places)).toBe(expected);
      }
    }
  }
  for (const text of ['', ' ', '-1', 'NaN', 'Infinity', '1e9999', '1e-9999', '0x20', '2,5']) {
    expect(parseManualQuantity(text)).toBeNull();
  }
  expect(parseManualQuantity('1.0000000000000001')).toBeNull();
  expect(parseManualQuantity('01.0')).toBe(1);
});

it('suggests the smallest whole component quantity covering the exact manual requirement', () => {
  for (const parent of [1, 3, 7, 10, 50, 1001, 1_000_000]) {
    for (let hundredths = -10; hundredths <= 200; hundredths++) {
      const node = { qty_required: hundredths / 100 };
      const hundredthsRequired = parent * hundredths;
      const suggested = componentQuantity(node, parent);
      expect(manualComponentRequirement(node, parent).times(100).toFixed()).toBe(
        String(hundredthsRequired),
      );
      if (hundredthsRequired <= 0) expect(suggested).toBe(0);
      else {
        expect((suggested - 1) * 100).toBeLessThan(hundredthsRequired);
        expect(suggested * 100).toBeGreaterThanOrEqual(hundredthsRequired);
      }
    }
  }
});
