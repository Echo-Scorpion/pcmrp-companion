import { describe, expect, it } from 'vitest';
import {
  copyBomLines,
  renumberItems,
  branchChoices,
  retainedCopyOrigins,
  moveOccurrence,
  moveOccurrenceTo,
  insertOccurrences,
  replacementLine,
  unitConfirmations,
  editableLines,
  lineQuantity,
  visibleLines,
  componentMatches,
  componentRequests,
  componentRequirements,
  writableLine,
  type Branch,
} from './engineeringBomLines';
import type { BomLine } from './engineeringBomClient';

const line: BomLine = {
  line_id: 'original_1',
  part_number: 'SUB',
  quantity: -1.25,
  reference: 'R5\nCut to length',
  item_number: '0020',
  effective_from: '2027-01-01',
  effective_to: null,
  description: 'Assembly',
  unit: 'EA',
  has_children: true,
};
describe('editing direct BOM occurrences', () => {
  it('keeps a pending number tied to its own ECN across duplicate occurrences, edits and undo', () => {
    const initial = editableLines([line])[0];
    const part = { kind: 'part', proposal_id: '5ae790f3-f625-48fa-94b8-228709de0f80' } as const;
    const pending = {
      ...initial,
      component_request: part,
      component_requirement: 'approval' as const,
    };
    const alsoPending = { ...pending, line_id: 'second' };
    const child = {
      ...initial,
      part_number: 'NEW-BOM',
      component_request: { kind: 'bom' as const },
      component_requirement: 'capture' as const,
    };
    expect(componentRequests([pending, alsoPending, child])).toEqual({
      component_requests: { SUB: part, 'NEW-BOM': { kind: 'bom' } },
    });
    expect(componentRequirements([pending, alsoPending, child])).toEqual([
      { number: 'SUB', kind: 'part', requirement: 'approval', proposalId: part.proposal_id },
      { number: 'NEW-BOM', kind: 'bom', requirement: 'capture' },
    ]);
    const different = replacementLine(
      pending,
      { partno: 'OTHER', descript: 'replacement', parttype: 'FAB' },
      '1',
      'EA',
      'EA',
    );
    expect(componentRequirements([different])).toEqual([]);
    expect(componentRequests([different])).toEqual({});
    expect(componentRequests([different], true)).toEqual({ component_requests: {} });
    expect(componentRequests([pending])).toEqual({ component_requests: { SUB: part } });
    expect(() =>
      componentRequests([pending, { ...alsoPending, component_request: { kind: 'bom' } }]),
    ).toThrow(/SUB/);
  });
  it('records only surviving copied occurrences and keeps the selected source version after subsequent edits', () => {
    const copied = copyBomLines([line, { ...line, line_id: 'second' }]);
    const origin = {
      source_part_number: 'MODEL',
      source_revision: 'A',
      source_fingerprint: 'a'.repeat(64),
      preliminary_revision: 3,
      mode: 'append' as const,
      selected_line_ids: [line.line_id, 'second'],
      target_line_ids: copied.map((r) => r.line_id),
    };
    expect(retainedCopyOrigins([origin], [{ ...copied[1], quantity: '2' }])).toEqual([
      { ...origin, selected_line_ids: ['second'], target_line_ids: [copied[1].line_id] },
    ]);
    expect(retainedCopyOrigins([origin], [])).toEqual([]);
  });
  it('renumbers native item groups, gives blanks their own item and offers occurrence order explicitly', () => {
    const rows = editableLines(
      ['0020', '', '20', '15', ''].map((item_number, i) => ({
        ...line,
        item_number,
        line_id: String(i),
      })),
    );
    expect(renumberItems(rows, true)?.map((r) => [r.line_id, r.item_number])).toEqual([
      ['0', '10'],
      ['2', '10'],
      ['1', '20'],
      ['3', '30'],
      ['4', '40'],
    ]);
    expect(renumberItems(rows, false)?.map((r) => [r.line_id, r.item_number])).toEqual([
      ['0', '10'],
      ['1', '20'],
      ['2', '30'],
      ['3', '40'],
      ['4', '50'],
    ]);
    expect(rows.map((r) => r.item_number)).toEqual(['0020', '', '20', '15', '']);
    expect(
      renumberItems(rows, true)?.every(
        (r) => r.quantity === '-1.25' && r.reference === line.reference,
      ),
    ).toBe(true);
    const many = Array.from({ length: 10001 }, (_, i) => ({
      ...rows[0],
      line_id: String(i),
      item_number: '',
    }));
    expect(renumberItems(many.slice(0, 1000), true)?.at(-1)?.item_number).toBe('1000');
    expect(renumberItems(many.slice(0, 10000), true)?.at(-1)?.item_number).toBe('9999');
    expect(renumberItems(many, true)).toBeNull();
  });
  it('switches only the chosen occurrence to Preliminary children when a pc/MRP branch also exists', () => {
    const roots = editableLines([line, { ...line, line_id: 'other' }]);
    const official = editableLines([
      { ...line, line_id: 'child', part_number: 'BOLT', quantity: 4 },
    ]);
    const preliminary = editableLines([
      { ...line, line_id: 'child', part_number: 'BOLT', quantity: 6 },
    ]);
    const branches = new Map<string, Branch>([
      [
        'SUB',
        {
          status: 'ready',
          lines: official,
          alternative: {
            lines: preliminary,
            revision: 2,
            sourceRevision: 'A',
            stale: false,
          },
        },
      ],
    ]);
    const tree = visibleLines(
      'ROOT',
      roots,
      new Set(['/original_1', '/other']),
      branches,
      new Set(['/other']),
    );
    expect(
      tree.filter((row) => row.depth === 1).map((row) => [row.key, row.line.quantity]),
    ).toEqual([
      ['/original_1/child', '4'],
      ['/other/child', '6'],
    ]);
    expect(
      branchChoices(tree, new Set(['/original_1', '/other']), branches, new Set(['/other'])),
    ).toEqual([
      { occurrence_path: ['original_1'], part_number: 'SUB', revision: 0 },
      { occurrence_path: ['other'], part_number: 'SUB', revision: 2 },
    ]);
  });
  it('gives duplicate copied parts new and independent identities while retaining their source details', () => {
    const copied = copyBomLines([line, { ...line, line_id: 'original_2', quantity: 1.25 }]);
    expect(new Set(copied.map((row) => row.line_id)).size).toBe(2);
    expect(copied.map((row) => row.line_id)).not.toContain('original_1');
    expect(
      copied.map((row) => [row.part_number, row.quantity, row.reference, row.effective_from]),
    ).toEqual([
      ['SUB', '-1.25', line.reference, line.effective_from],
      ['SUB', '1.25', line.reference, line.effective_from],
    ]);
  });
  it('round trips a negative fractional line, leading zero, reference memo and future dates', () => {
    const row = editableLines([line])[0];
    expect(writableLine(row)).toEqual({
      line_id: 'original_1',
      part_number: 'SUB',
      item_number: '0020',
      quantity: -1.25,
      reference: 'R5\nCut to length',
      effective_from: '2027-01-01',
      effective_to: null,
    });
  });
  it('allocates native items for single, multi and copied inserts, including dense native numbering', () => {
    const seed = editableLines(
      ['10', '20', '30'].map((item_number, i) => ({ ...line, line_id: 'old' + i, item_number })),
    );
    const incoming = copyBomLines([line, { ...line, line_id: 'copy2' }]);
    const middle = insertOccurrences(seed, 1, incoming);
    expect(middle.map((r) => r.item_number)).toEqual(['10', '13', '16', '20', '30']);
    expect(insertOccurrences(seed, 3, incoming).map((r) => r.item_number)).toEqual([
      '10',
      '20',
      '30',
      '40',
      '50',
    ]);
    expect(insertOccurrences([], 0, incoming).map((r) => r.item_number)).toEqual(['10', '20']);
    const tight = [
      { ...seed[0], item_number: '1' },
      { ...seed[1], item_number: '2' },
      { ...seed[2], item_number: '2' },
    ];
    expect(insertOccurrences(tight, 1, incoming).map((r) => r.item_number)).toEqual([
      '1',
      '11',
      '21',
      '31',
      '41',
    ]);
    // Copied line IDs have no original native records. Native release rejects a new ITEMNO tie.
    expect(
      insertOccurrences(seed, 3, incoming)
        .slice(-2)
        .map((r) => r.item_number),
    ).toEqual(['40', '50']);
    const moved = moveOccurrenceTo(seed, 2, 0);
    expect(moved.map((r) => r.line_id)).toEqual(['old2', 'old0', 'old1']);
    expect(moved.map((r) => r.item_number)).toEqual(['10', '20', '30']);
    expect(seed.map((r) => r.line_id)).toEqual(['old0', 'old1', 'old2']);
  });
  it('reorders tied native records without depending on an update to their physical order', () => {
    const rows = editableLines(
      ['0010', '10', '20', '40', '40'].map((item_number, i) => ({
        ...line,
        line_id: String(i),
        item_number,
        reference: 'instruction ' + i,
      })),
    );
    // Independently read the proposed rows as the native writer does: ITEMNO then physical record.
    for (const [from, to] of [
      [1, 0],
      [0, 1],
      [2, 0],
      [2, 1],
      [0, 3],
      [1, 4],
    ]) {
      const result = moveOccurrenceTo(rows, from, to);
      const requested = rows.map((r) => r.line_id);
      requested.splice(to, 0, ...requested.splice(from, 1));
      const observed = [...result].sort(
        (a, b) =>
          Number(a.item_number) - Number(b.item_number) || Number(a.line_id) - Number(b.line_id),
      );
      expect(observed.map((r) => r.line_id)).toEqual(requested);
      for (const [index, row] of result.entries()) {
        const original = rows[Number(row.line_id)];
        expect(row).toEqual({ ...original, item_number: row.item_number });
        if (result.some((other, i) => i !== index && +other.item_number === +row.item_number))
          expect(+row.item_number).toBe(+original.item_number);
      }
    }
    const moved = moveOccurrenceTo(rows, 1, 0);
    expect(moved.slice(1)).toEqual([rows[0], ...rows.slice(2)]);
    expect(moved[1]).toBe(rows[0]);
    expect(moved[0].item_number).toBe('5');
  });
  it('re-spaces only the crowded interval and honors native 0 and 9999', () => {
    const rows = editableLines(
      ['0', '1', '40', '0050', '50'].map((item_number, i) => ({
        ...line,
        line_id: String(i),
        item_number,
      })),
    );
    const incoming = copyBomLines([line]);
    const result = insertOccurrences(rows, 1, incoming);
    expect(result.map((r) => r.item_number)).toEqual(['0', '10', '20', '40', '0050', '50']);
    expect(result[0]).toBe(rows[0]);
    expect(result[4]).toBe(rows[3]);
    const all = Array.from({ length: 10000 }, (_, i) => ({
      ...rows[0],
      line_id: String(i),
      item_number: String(i),
    }));
    expect(insertOccurrences(all.slice(1), 0, incoming)[0].item_number).toBe('0');
    expect(insertOccurrences(all.slice(0, -1), 9999, incoming).at(-1)?.item_number).toBe('9999');
    expect(() => insertOccurrences(all, 5000, incoming)).toThrow(/0–9999/);
    const mixed = all.filter((_, i) => i !== 4998 && i !== 5001);
    const filled = insertOccurrences(mixed, 4999, copyBomLines([line, line]));
    expect(filled.map((r) => r.item_number)).toEqual(all.map((r) => r.item_number));
    expect(filled[4997]).toBe(all[4997]);
    expect(filled[5002]).toBe(all[5002]);
  });
  it('repairs blank and out-of-order numbers in a legacy draft while keeping its valid suffix', () => {
    const rows = editableLines(
      ['0030', '', '22', '0090'].map((item_number, i) => ({
        ...line,
        line_id: String(i),
        item_number,
      })),
    );
    const next = insertOccurrences(rows, 1, copyBomLines([line]));
    expect(next.map((r) => r.item_number)).toEqual(['5', '10', '15', '22', '0090']);
    expect(next[3]).toBe(rows[2]);
    expect(next[4]).toBe(rows[3]);
  });
  it('keeps identity, notes and effectivity while substituting and moving one duplicate', () => {
    const rows = editableLines([line, { ...line, line_id: 'next' }]);
    const changed = replacementLine(
      rows[1],
      { partno: 'WIRE', descript: 'Wire', parttype: 'Stock wire' },
      '15',
      'FT',
    );
    const moved = moveOccurrence([rows[0], changed], 1, -1);
    expect(moved[0]).toMatchObject({
      line_id: 'next',
      part_number: 'WIRE',
      reference: line.reference,
      effective_from: line.effective_from,
      quantity: '15',
      unit: 'FT',
      part_category: 'Stock wire',
    });
    expect(moved[1]).toEqual(rows[0]);
    expect(unitConfirmations(moved)).toEqual({
      next: { from_unit: 'EA', to_unit: 'FT', quantity: 15 },
    });
  });
  it('keeps the saved unit across multiple picks and uses the last entered usage', () => {
    const [original] = editableLines([line]);
    const part = { partno: 'PLATE', parttype: 'Raw', descript: '' };
    const feet = replacementLine(original, part, '0.095', 'FT');
    const inches = replacementLine(feet, { ...part, partno: 'ANOTHER' }, '7.275', 'IN');
    expect(unitConfirmations([inches])).toEqual({
      original_1: { from_unit: 'EA', to_unit: 'IN', quantity: 7.275 },
    });
    const edited = { ...inches, quantity: '-0.25' };
    expect(unitConfirmations([edited]).original_1.quantity).toBe(-0.25);
    expect(unitConfirmations([replacementLine(edited, part, '0', 'ea')])).toEqual({});
    expect(() => replacementLine(feet, part, '', 'FT')).toThrow();
    expect(() => replacementLine(original, part, '.05', '')).toThrow();
    expect(replacementLine({ ...original, unit: '' }, part, '.05', '').quantity).toBe('.05');
  });
  it('keeps zero and rejects blank or non-finite quantities before a command is sent', () => {
    expect(lineQuantity('0')).toBe(0);
    expect(lineQuantity('+.5')).toBe(0.5);
    for (const value of ['', ' ', '0x10', '2oops', 'NaN', 'Infinity', '1e999'])
      expect(lineQuantity(value)).toBeNull();
  });
  it('expands a duplicate occurrence independently and stops cycles at their exact path', () => {
    const roots = editableLines([line, { ...line, line_id: 'other', quantity: 1.25 }]);
    const child = editableLines([{ ...line, line_id: 'ref_root', part_number: 'ROOT' }]);
    const cached = new Map<string, Branch>([['SUB', { status: 'ready', lines: child }]]);
    const visible = visibleLines('ROOT', roots, new Set(['/other', '/other/ref_root']), cached);
    expect(visible.map(({ key, depth, cyclic }) => [key, depth, cyclic])).toEqual([
      ['/original_1', 0, false],
      ['/other', 0, false],
      ['/other/ref_root', 1, true],
    ]);
  });
});

it('finds each open occurrence by item, description and instructions without hiding siblings', () => {
  const rows = editableLines([
    line,
    { ...line, line_id: 'b', item_number: '12', reference: 'Polish' },
    { ...line, line_id: 'c', part_number: 'BAR', description: 'Rail', reference: 'Deburr' },
  ]);
  const open = visibleLines(
    'TOP',
    rows,
    new Set(['/b']),
    new Map([
      [
        'SUB',
        {
          status: 'ready',
          lines: editableLines([
            { ...line, line_id: 'nested', part_number: 'BOLT', description: 'Hex head' },
          ]),
        },
      ],
    ]),
  );
  expect(componentMatches(open, '  sub ')).toEqual([0, 1]);
  expect(componentMatches(open, '0020 cut')).toEqual([0, 2]);
  expect(componentMatches(open, 'hEx')).toEqual([2]);
  expect(componentMatches(open, '  ')).toEqual([]);
  expect(componentMatches(open, 'missing')).toEqual([]);
  expect(open.map((row) => row.key)).toEqual(['/original_1', '/b', '/b/nested', '/c']);
});
