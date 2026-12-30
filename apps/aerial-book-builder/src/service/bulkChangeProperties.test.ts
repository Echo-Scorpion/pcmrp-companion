import { describe, expect, it } from 'vitest';
import { importRows, importedLines, parseTable, replaceOccurrences } from './bomChangePreview';
import { checkedBulkReceipt, replacementLabels } from './bulkChangeReview';
import type { BomLine } from './engineeringBomClient';
import type { BomCommandReceipt } from './generated/types.gen';

const lines: BomLine[] = ['left', 'middle', 'right'].map((line_id, index) => ({
  line_id,
  part_number: 'OLD',
  item_number: '10',
  quantity: index + 1,
  unit: 'EA',
  reference: 'Port ' + line_id,
  effective_from: '2026-03-01',
  effective_to: null,
  has_children: false,
  description: 'Plate',
}));

describe('Engineering bulk change properties', () => {
  it('applies each selected replacement usage to its exact occurrence without disturbing siblings', () => {
    for (let mask = 0; mask < 8; mask++) {
      for (const quantity of [0, 0.125, -0.25, 12]) {
        const selected = new Map<string, number>();
        lines.forEach((line, index) => {
          if (mask & (1 << index)) selected.set(line.line_id, quantity * (index + 1));
        });
        const before = structuredClone(lines);
        if (!mask) {
          expect(() => replaceOccurrences(lines, selected, 'OLD', 'NEW')).toThrow();
          continue;
        }
        const result = replaceOccurrences(lines, selected, 'OLD', 'NEW');
        expect(result).toHaveLength(lines.length);
        for (const [index, line] of result.entries()) {
          const source = lines[index];
          expect(line).toEqual({
            line_id: source.line_id,
            item_number: '10',
            reference: source.reference,
            effective_from: source.effective_from,
            effective_to: null,
            part_number: selected.has(source.line_id) ? 'NEW' : 'OLD',
            quantity: selected.get(source.line_id) ?? source.quantity,
          });
        }
        expect(lines).toEqual(before);
        const [id] = selected.keys();
        for (const changed of [
          lines.filter((line) => line.line_id !== id),
          lines.map((line) => (line.line_id === id ? { ...line, part_number: 'DIFFERENT' } : line)),
          [...lines, lines.find((line) => line.line_id === id)!],
        ]) {
          expect(() => replaceOccurrences(changed, selected, 'OLD', 'NEW')).toThrow();
        }
      }
    }
  });

  it('distinguishes repeated and unnumbered usages while preserving unique item shortcuts', () => {
    const rows = [
      { part_number: 'A', item_number: '10', reference: 'Left' },
      { part_number: 'A', item_number: '10', reference: 'Right' },
      { part_number: 'A', item_number: '', reference: '' },
      { part_number: 'A', item_number: '', reference: '' },
      { part_number: 'B', item_number: '10', reference: 'Right' },
    ];
    for (let mask = 1; mask < 32; mask++) {
      const selected = rows.filter((_, index) => mask & (1 << index));
      const labels = replacementLabels(selected);
      expect(new Set(labels).size).toBe(selected.length);
      expect(labels).toHaveLength(selected.length);
      for (const [i, row] of selected.entries()) {
        expect(labels[i]).toContain(row.part_number);
        if (row.part_number === 'B') expect(labels[i]).toBe('B item 10');
      }
    }
  });

  it('preserves signed usage, dates and quoted references through worksheet normalization', () => {
    const headers = [
      'Part Number',
      'Quantity',
      'Item',
      'Reference',
      'Effective From',
      'Effective To',
      'UOM',
    ];
    for (const separator of [',', '\t']) {
      for (const newline of ['\r\n', '\n']) {
        for (const reference of ['Left, right', 'M6 "long"', 'Q\t2', 'Both\nfaces']) {
          for (const usage of ['0', '-1.25', '1.5e-2']) {
            const input = ['seal', usage, '007', reference, '2024-02-29', '2024-02-29', 'EA'];
            const quote = (value: string) => '"' + value.replaceAll('"', '""') + '"';
            const sheet =
              '\uFEFF' +
              headers.join(separator) +
              newline +
              input.map(quote).join(separator) +
              newline;
            const rows = importRows(parseTable(sheet));
            const [imported] = importedLines(rows.map((row) => ({ row, warnings: [] })));
            expect(imported).toMatchObject({
              part_number: 'SEAL',
              quantity: Number(usage),
              item_number: '007',
              reference,
              effective_from: '2024-02-29',
              effective_to: '2024-02-29',
            });
          }
        }
      }
    }
  });

  it('does not silently discard an extra populated cell from a shifted spreadsheet row', () => {
    for (const separator of [',', '\t']) {
      const header = ['Part', 'Quantity', 'Reference'].join(separator);
      const valid = ['SEAL', '1', 'Door'].join(separator);
      for (const excess of ['5', '0', 'Door']) {
        const row = ['SEAL', '1', '5', excess].join(separator);
        expect(() => importRows(parseTable(header + '\n' + row))).toThrow(/row 2/i);
      }
      expect(importRows(parseTable(header + '\n' + valid + separator))[0]).toMatchObject({
        qty: 1,
        reference: 'Door',
      });
    }
  });

  it('a bulk receipt must confirm this transition for all and only the selected parents', () => {
    for (const [action, status] of [
      ['stage', 'staged'],
      ['apply', 'applied'],
      ['reverse', 'reversed'],
    ] as const) {
      const receipt: BomCommandReceipt = {
        action,
        status,
        parents: ['A', 'B'],
        proposal_id: 'set-1',
      };
      const expected = action === 'stage' ? undefined : { action, id: 'set-1' };
      for (const parents of [
        [],
        ['A'],
        ['A', 'A'],
        ['A', 'C'],
        ['B', 'A', 'A'],
        ['B', 'A'],
        ['A', 'B'],
      ]) {
        const candidate = { ...receipt, parents };
        const check = () => checkedBulkReceipt(candidate, ['A', 'B'], expected);
        if (parents.length === 2 && parents.includes('A') && parents.includes('B'))
          expect(check()).toEqual(receipt.proposal_id);
        else expect(check).toThrow();
      }
      for (const invalid of [
        { action: 'submit' },
        { status: 'approved' },
        { proposal_id: null },
        { proposal_id: '   ' },
      ]) {
        expect(() =>
          checkedBulkReceipt({ ...receipt, ...invalid }, ['A', 'B'], expected),
        ).toThrow();
      }
      if (expected)
        expect(() =>
          checkedBulkReceipt({ ...receipt, proposal_id: 'set-2' }, ['A', 'B'], expected),
        ).toThrow();
    }
  });
});
