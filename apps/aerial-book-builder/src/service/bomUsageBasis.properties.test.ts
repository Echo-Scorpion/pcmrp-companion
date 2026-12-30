import { expect, test, vi } from 'vitest';
import { analysisBasis } from './bomOccurrenceScope';
import { mergeOccurrenceDetails } from './bomMergeChoices';
import { structureWorkbook, type BomExcelSource } from './bomStructureExcel';
import { readBomAnalysis } from './engineeringBomAnalysisClient';
import {
  editableLines,
  replacementLine,
  unitConfirmations,
  writableLine,
} from './engineeringBomLines';
import type { EngineeringBom, EngineeringBomDisplayLine } from './generated/types.gen';

vi.mock('./engineeringBomAnalysisClient', () => ({ readBomAnalysis: vi.fn() }));

const leftId = 's-' + '1'.repeat(64);
const rightId = 's-' + '2'.repeat(64);

// A refreshed capture and the saved Preliminary have identical writable values.
// Only the saved stock units differ. Part, item and reference repeat.
function assembly(): EngineeringBom {
  const lines: EngineeringBomDisplayLine[] = [leftId, rightId].map((line_id, i) => ({
    line_id,
    part_number: 'PANEL',
    description: 'Panel',
    item_number: '10',
    quantity: i ? 3 : -2,
    reference: 'Attach panel',
    effective_from: null,
    effective_to: null,
    has_children: true,
    unit: 'EA',
  }));
  return {
    parent_part_number: 'FRAME',
    description: 'Frame',
    unit: 'EA',
    source_fingerprint: 'a'.repeat(64),
    source_revision: 'C',
    source_lines: lines,
    draft: {
      revision: 7,
      actor_sid: 'fixture',
      saved_at: '2026-12-01',
      source_fingerprint: 'b'.repeat(64),
      lines: lines.map((line) => ({ ...line, unit: 'FT' })),
    },
  };
}

const bases = [
  { restart: null, unit: 'FT', revision: 7 },
  { restart: 'merged', unit: 'FT', revision: 7 },
  { restart: 'captured', unit: 'EA', revision: undefined },
] as const;

test('a merged substitution retains the saved usage unit on just the selected repeat', () => {
  const bom = assembly();
  const original = structuredClone(bom);
  for (const { restart, unit, revision } of bases) {
    const basis = analysisBasis(bom, restart);
    expect(basis.draft?.revision).toBe(revision);
    const opened = editableLines(basis.draft?.lines ?? basis.source_lines);
    for (const index of [0, 1]) {
      for (const next of ['EA', 'FT', 'KG']) {
        for (const quantity of ['-0.125', '+3.25']) {
          const chosen = index ? rightId : leftId;
          const part = { partno: 'ALT-' + next, descript: 'Alternate', parttype: 'P' };
          const local = [...opened];
          local[index] = replacementLine(opened[index], part, quantity, next);
          // Resolve the rows in the opposite order, with only the editable fields returned.
          const reversed = [...local].reverse();
          const resolved = reversed.map((row) => ({
            ...writableLine(row),
            quantity: String(Number(row.quantity)),
            description: '',
            unit: '',
            has_children: false,
          }));
          const preview =
            restart === 'merged'
              ? mergeOccurrenceDetails(resolved, local, bom.draft!.lines)
              : reversed;
          expect(preview[1 - index]).toMatchObject({
            line_id: chosen,
            part_number: part.partno,
            unit: next,
            quantity,
          });
          expect(preview[index]).toMatchObject({
            line_id: index ? leftId : rightId,
            part_number: 'PANEL',
            unit,
            quantity: index ? '-2' : '3',
          });
          expect(unitConfirmations(preview)).toEqual(
            unit === next
              ? {}
              : { [chosen]: { from_unit: unit, to_unit: next, quantity: Number(quantity) } },
          );
          expect(bom).toEqual(original);
        }
      }
    }
  }
});

test('working previews preserve the unit basis even when unchanged capture lines are omitted', async () => {
  const read = vi.mocked(readBomAnalysis);
  const bom = assembly();
  const original = structuredClone(bom);
  const choice = { occurrence_path: [rightId], part_number: 'PANEL', revision: 4 };
  for (const { restart, revision } of bases) {
    for (const edit of ['unchanged', 'quantity', 'substitute', 'right only']) {
      const basis = analysisBasis(bom, restart);
      const rows = editableLines(basis.draft?.lines ?? basis.source_lines);
      if (edit === 'quantity') rows[0].quantity = '-1.25';
      if (edit === 'substitute') {
        rows[0] = replacementLine(
          rows[0],
          { partno: 'ALT-KG', descript: 'Alternate', parttype: 'P' },
          '0.5',
          'KG',
        );
      }
      if (edit === 'right only') rows.shift();
      const source: BomExcelSource = {
        authority: {
          context: { instance_id: 'fixture', actor_sid: 'fixture' },
          onAccessLost: vi.fn(),
        },
        doc: { bom, rows, restarted: restart, dirty: true, comment: '', routing: null },
        types: new Map(),
        choices: [structuredClone(choice)],
      };
      // Stop at the transport boundary. A unit warning must not trigger a second,
      // capture-only request or silently substitute a report with a different basis.
      read.mockClear();
      read.mockRejectedValueOnce(new Error('Review the saved stock unit'));
      await expect(
        structureWorkbook(
          source,
          {
            level: 'through',
            depth: '2',
            quantity: '1',
            dated: true,
            asOf: '2026-12-24',
            drafts: false,
          },
          new AbortController().signal,
        ),
      ).rejects.toThrow('Review the saved stock unit');
      expect(read).toHaveBeenCalledTimes(1);
      const [, request] = read.mock.calls[0];
      expect(request.parent_part_number).toBe('FRAME');
      expect(request.source_fingerprint).toBe(original.source_fingerprint);
      expect(request.editor_revision).toBe(revision);
      expect(request.branch_choices).toEqual([choice]);
      // A replacement keeps its line ID. The service needs both identity fields
      // and the selected revision to distinguish it from a retained use.
      const selection = request.lines?.map((row) => {
        expect(row).not.toHaveProperty('unit');
        expect(row).not.toHaveProperty('savedStockUnit');
        return [row.line_id, row.part_number, row.quantity];
      });
      const right = [rightId, 'PANEL', 3];
      if (edit === 'unchanged') expect(selection).toBeUndefined();
      if (edit === 'quantity') expect(selection).toEqual([[leftId, 'PANEL', -1.25], right]);
      if (edit === 'substitute') expect(selection).toEqual([[leftId, 'ALT-KG', 0.5], right]);
      if (edit === 'right only') expect(selection).toEqual([right]);
      expect(bom).toEqual(original);
    }
  }
});
