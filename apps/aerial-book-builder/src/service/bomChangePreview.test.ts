import { describe, expect, it } from 'vitest';
import {
  importRows,
  parseTable,
  previewImport,
  importedLines,
  replaceOccurrences,
} from './bomChangePreview';
import { mergeOccurrenceDetails, resolveChoices } from './bomMergeChoices';
import { componentRequests, editableLines, unitConfirmations } from './engineeringBomLines';
import { isNativeCommentSlots } from './nativeBomComments';
import type { BomLine } from './engineeringBomClient';

const line = (line_id: string, quantity: number, reference = ''): BomLine => ({
  line_id,
  part_number: 'OLD',
  item_number: '10',
  quantity,
  reference,
  effective_from: null,
  effective_to: null,
  unit: 'EA',
  has_children: false,
  description: 'old plate',
});

describe('staged BOM changes', () => {
  it('keeps the exact part and BOM requests when another engineer changes a different field', () => {
    const newPart = {
      ...line('one', 0.095),
      part_number: '00025-PLATE',
      unit: 'FT',
      description: 'Plate ECN',
      component_request: {
        kind: 'part' as const,
        proposal_id: '56b1870f-dfe7-44ce-b779-57035e57b783',
      },
      component_requirement: 'approval' as const,
    };
    const newBom = {
      ...line('two', 1),
      part_number: '00026-SUB',
      description: 'Assembly ECN',
      component_request: { kind: 'bom' as const },
      component_requirement: 'capture' as const,
    };
    const mine = editableLines([newPart, line('two', 1)]);
    mine[0].savedStockUnit = 'EA';
    mine[0].quantity = '+0.095';
    const remote = [line('one', 1, 'Add underside'), newBom];
    const result = mergeOccurrenceDetails(
      [
        {
          ...mine[0],
          reference: 'Add underside',
          component_request: undefined,
          component_requirement: undefined,
          quantity: '0.095',
        },
        { ...mine[1], part_number: newBom.part_number },
        {
          ...mine[0],
          part_number: 'OTHER',
          quantity: '3',
          line_id: 'unrelated',
          savedStockUnit: undefined,
          component_request: undefined,
          component_requirement: undefined,
        },
      ],
      mine,
      remote,
    );
    expect(componentRequests(result).component_requests).toEqual({
      '00025-PLATE': newPart.component_request,
      '00026-SUB': newBom.component_request,
    });
    expect(result[0]).toMatchObject({
      reference: 'Add underside',
      quantity: '+0.095',
      component_requirement: 'approval',
    });
    expect(result[1]).toMatchObject({
      description: 'Assembly ECN',
      component_requirement: 'capture',
    });
    expect(unitConfirmations(result)).toEqual({
      one: { from_unit: 'EA', to_unit: 'FT', quantity: 0.095 },
    });
  });
  it('resolves native BOM conflicts by slot, keeping blank positions and the Companion note separate', () => {
    const slots = Array<string>(20).fill('');
    if (!isNativeCommentSlots(slots)) throw new Error('Invalid test comment slots');
    slots[0] = 'From newer source';
    slots[5] = 'Local change';
    slots[19] = 'Prior last position';
    const merged = {
      action: 'merge' as const,
      lines: [line('one', 1)],
      source_fingerprint: 'a'.repeat(64),
      expected_revision: 3,
      header_comment: 'local note',
      routing_edit: { expected_fingerprint: 'b'.repeat(64), slots },
      conflicts: [
        {
          line_id: 'routing',
          field: 'COMMENT6',
          base: '"base"',
          mine: '"Local change"',
          theirs: '"Checked \\"LH\\""',
        },
        {
          line_id: 'routing',
          field: 'COMMENT20',
          base: '"old"',
          mine: '""',
          theirs: '"Prior last position"',
        },
        {
          line_id: '',
          field: 'header_comment',
          base: '""',
          mine: '"local note"',
          theirs: '"Crew note"',
        },
      ],
    };
    const result = resolveChoices(merged, { 0: 'theirs', 1: 'mine', 2: 'theirs' }, []);
    expect(result.comment).toBe('Crew note');
    expect(result.nativeComments).toEqual(
      slots.map((v, i) => (i === 5 ? 'Checked "LH"' : i === 19 ? '' : v)),
    );
    expect(slots[19]).toBe('Prior last position');
  });
  it('restores a deleted middle occurrence in its chosen revision position', () => {
    const first = line('first', 1),
      middle = line('middle', 3),
      last = line('last', 2);
    const recovered = resolveChoices(
      {
        action: 'merge',
        lines: [first, last],
        header_comment: '',
        source_fingerprint: 'a'.repeat(64),
        expected_revision: 3,
        conflicts: [
          {
            line_id: middle.line_id,
            field: 'occurrence',
            base: JSON.stringify(middle),
            mine: 'null',
            theirs: JSON.stringify(middle),
            theirs_after: first.line_id,
            theirs_index: 1,
          },
        ],
      },
      { 0: 'theirs' },
      [first, middle, last],
    );
    expect(recovered.rows.map((row) => row.line_id)).toEqual(['first', 'middle', 'last']);
  });
  it('keeps spreadsheet text identities, signed repeats, references and true dates', () => {
    const parsed = importRows(
      parseTable(
        '\uFEFFPart Number,Quantity,Reference,Effective From,Unit,Category\r\n001001,-2.5,"First,\r\nsecond",2028-02-29,FT,PLATE\r\n001001,0.75,"Double ""quote""",,EA,DECAL',
      ),
    );
    const checked = previewImport(
      parsed,
      new Map([['001001', { description: 'Plate', unit: 'EA', category: 'DECAL' }]]),
      'PARENT',
    );
    expect(checked[0].warnings).toHaveLength(2);
    expect(checked[1].warnings.join(' ')).toContain('Repeated');
    const rows = importedLines(checked);
    expect(rows[0]).toMatchObject({
      part_number: '001001',
      quantity: -2.5,
      reference: 'First,\r\nsecond',
      effective_from: '2028-02-29',
    });
    expect(rows[1]).toMatchObject({ quantity: 0.75, reference: 'Double "quote"' });
    expect(rows[0].line_id).not.toEqual(rows[1].line_id);
  });
  it('blocks unknown and recursive components, bad columns, quantities and invalid dates', () => {
    const parsed = importRows(parseTable('Part\tQty\nNEW\t1\nROOT\t3'));
    const checked = previewImport(
      parsed,
      new Map([['ROOT', { description: '', unit: 'EA', category: 'ASSEMBLY' }]]),
      'ROOT',
    );
    expect(checked.map((x) => x.error)).toEqual([
      'Unknown part number',
      'Parent cannot contain itself',
    ]);
    expect(() => importedLines(checked)).toThrow();
    for (const sheet of [
      'Part,Qty,Quantity\nA,0,1',
      'Part,Qty\nA,NAN',
      'Part,Qty,End Date\nA,2,2026-02-30',
    ])
      expect(() => importRows(parseTable(sheet))).toThrow();
  });
  it('applies the typed usage to each selected occurrence and retains its item, dates and notes', () => {
    const rows = [line('one', -2, 'retain'), line('two', 3, 'duplicate')];
    const next = replaceOccurrences(rows, new Map([['two', 0.095]]), 'OLD', 'PLATE');
    expect(next[0]).toMatchObject({ part_number: 'OLD', quantity: -2, reference: 'retain' });
    expect(next[1]).toMatchObject({
      part_number: 'PLATE',
      quantity: 0.095,
      reference: 'duplicate',
      item_number: '10',
    });
    expect(() => replaceOccurrences(rows, new Map([['missing', 2]]), 'OLD', 'PLATE')).toThrow(
      /disappeared/,
    );
  });
  it('keeps disjoint edits and explicitly resolves scalar, removed occurrence and comment conflicts', () => {
    const first = line('one', 1),
      second = line('two', 2);
    const merged = {
      action: 'merge' as const,
      lines: [first, second],
      header_comment: 'automatic',
      source_fingerprint: 'a'.repeat(64),
      expected_revision: 3,
      conflicts: [
        { line_id: 'one', field: 'quantity', base: '1', mine: '5', theirs: '7' },
        {
          line_id: 'two',
          field: 'occurrence',
          base: JSON.stringify(second),
          mine: 'null',
          theirs: JSON.stringify(second),
        },
        { line_id: '', field: 'header_comment', base: '""', mine: '"mine"', theirs: '"current"' },
      ],
    };
    expect(() => resolveChoices(merged, { 0: 'mine' }, [first, second])).toThrow(/each/);
    const resolved = resolveChoices(merged, { 0: 'mine', 1: 'mine', 2: 'theirs' }, [first, second]);
    expect(resolved.rows.map((row) => [row.line_id, row.quantity])).toEqual([['one', '5']]);
    expect(resolved.comment).toBe('current');
  });
});
