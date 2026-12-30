import { expect, test } from 'vitest';
import {
  componentRequests,
  lineQuantity,
  replacementLine,
  unitConfirmations,
  writableLine,
  type EditableLine,
} from './engineeringBomLines';

function saved(unit: string, id = 'r1'): EditableLine {
  return Object.freeze({
    line_id: id,
    part_number: 'BRACKET',
    description: 'Original',
    item_number: '0001',
    unit,
    quantity: '0.125',
    reference: 'Keep this instruction',
    effective_from: '2026-01-02',
    effective_to: '2027-01-01',
    has_children: false,
    component_request: { kind: 'part' as const, proposal_id: 'PR1' },
    component_requirement: 'approval' as const,
  });
}
const units = ['', 'EA', 'ea', 'FT', 'M'];
const quantities = ['-.5', '0', '+1e2'];

test('chained replacements preserve occurrence data and confirm usage against the last saved unit', () => {
  let accepted = 0;
  let refused = 0;
  function tryNext(original: EditableLine, previous: EditableLine, depth: number) {
    const other = saved(original.unit, 'r2');
    for (const unit of units) {
      const part = { partno: 'NEW' + depth, descript: 'New', parttype: 'P' };
      const value = quantities[depth];
      if (!unit !== !original.unit) {
        expect(() => replacementLine(previous, part, value, unit)).toThrow(
          /missing its stock unit/,
        );
        refused++;
        continue;
      }
      const changed = replacementLine(previous, part, value, unit);
      accepted++;
      const expected = {
        ...writableLine(original),
        quantity: Number(value),
        part_number: part.partno,
      };
      expect(writableLine(changed)).toEqual(expected);
      expect(changed.component_requirement).toBeUndefined();
      expect(componentRequests([changed, other], true)).toEqual({
        component_requests: { BRACKET: other.component_request },
      });
      expect(componentRequests([changed], true)).toEqual({ component_requests: {} });
      const confirmations = unitConfirmations([changed, other]);
      // The save endpoint compares unit codes case-insensitively. A same-unit
      // replacement may use the master's current spelling, but never a third unit.
      const expectedSource = previous.savedStockUnit ?? previous.unit;
      expect(expectedSource.toUpperCase()).toBe(original.unit.toUpperCase());
      expect(confirmations).toEqual(
        original.unit.toUpperCase() === unit.toUpperCase()
          ? {}
          : { r1: { from_unit: expectedSource, to_unit: unit, quantity: Number(value) } },
      );
      if (depth < 2) tryNext(original, Object.freeze(changed), depth + 1);
    }
  }
  for (const unit of units) {
    const original = saved(unit);
    tryNext(original, original, 0);
  }
  expect([accepted, refused]).toEqual([339, 96]);
});

test('repeated occurrences keep one matching component request and expose conflicting proposals in either order', () => {
  const variants = [
    undefined,
    { kind: 'part' as const, proposal_id: 'PR1' },
    { kind: 'part' as const, proposal_id: 'PR2' },
    { kind: 'bom' as const },
  ];
  for (const a of variants)
    for (const b of variants)
      for (const c of variants) {
        const rows = [a, b, c].map((component_request, i) => ({
          ...saved('EA', String(i)),
          component_request,
        }));
        const requests = [a, b, c].filter((r) => r !== undefined);
        if (new Set(requests).size > 1) {
          expect(() => componentRequests(rows, true)).toThrow(/different ECNs for BRACKET/);
          continue;
        }
        expect(componentRequests(rows, true)).toEqual({
          component_requests: requests.length ? { BRACKET: requests[0] } : {},
        });
      }
});

test('a nonzero typed usage cannot be silently written as zero at the floating point boundary', () => {
  for (const sign of ['', '+', '-']) {
    for (const exponent of [324, 325, 400, 9999]) {
      for (const base of ['1', '.1', '02.0']) {
        const usage = sign + base + 'e-' + exponent;
        expect(lineQuantity(usage), usage).toBeNull();
        expect(() => writableLine({ ...saved('EA'), quantity: usage })).toThrow();
        expect(() =>
          replacementLine(saved('EA'), { partno: 'R', parttype: 'P', descript: null }, usage, 'EA'),
        ).toThrow();
      }
      for (const zero of ['0', '.0', '00.000'])
        expect(lineQuantity(sign + zero + 'e-' + exponent)).toBe(sign === '-' ? -0 : 0);
    }
    expect(Math.abs(lineQuantity(sign + '5e-324')!)).toBe(Number.MIN_VALUE);
  }
  expect(lineQuantity('.' + '0'.repeat(323) + '1')).toBeNull();
  for (const bad of [
    '',
    ' ',
    '1.2.3',
    '1e',
    '1e-',
    '-',
    '0x10',
    '1e309',
    'Infinity',
    '1 2',
    '1,000',
    '1/2',
  ])
    expect(lineQuantity(bad), bad).toBeNull();
});
