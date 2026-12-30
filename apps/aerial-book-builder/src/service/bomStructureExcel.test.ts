import { describe, expect, it, vi } from 'vitest';
import { readBomAnalysis } from './engineeringBomAnalysisClient';
import {
  structureWorkbook,
  structureProblem,
  defaultStructure,
  type BomExcelSource,
} from './bomStructureExcel';
import { workingBomWorkbook } from './engineeringExcel';
import { selectWorkbook } from './excelSelection';
import { editableLines } from './engineeringBomLines';
import type { EngineeringBomDisplayLine, StructuralLine } from './generated/types.gen';

vi.mock('./engineeringBomAnalysisClient', () => ({ readBomAnalysis: vi.fn() }));
const read = vi.mocked(readBomAnalysis);
const controller = new AbortController();
const line = (line_id: string, part: string, quantity: number): EngineeringBomDisplayLine => ({
  line_id,
  part_number: part,
  item_number: '01',
  description: '=2+2',
  reference: 'Cut',
  effective_from: null,
  effective_to: null,
  quantity,
  has_children: true,
  unit: 'EA',
});
const lines = [line('a', '0002', 3), line('b', '0002', -2)];
const source: BomExcelSource = {
  authority: { context: { instance_id: 'sample', actor_sid: 'sid' }, onAccessLost: vi.fn() },
  doc: {
    bom: {
      parent_part_number: 'ROOT',
      source_fingerprint: 'a'.repeat(64),
      source_revision: 'B',
      description: 'Bracket kit',
      source_lines: lines,
      draft: null,
    },
    rows: editableLines(lines),
    dirty: true,
    restarted: null,
    comment: '=note',
    routing: null,
  },
  types: new Map([['0002', 'Frame']]),
  choices: [{ occurrence_path: ['b'], part_number: '0002', revision: 3 }],
};
const options = { ...defaultStructure(), asOf: '2026-12-24', quantity: '2' };
const rows = lines.flatMap((line, i): StructuralLine[] => {
  const base = {
    ...line,
    category: 'FAB',
    revision: 'Working copy',
    path: ['ROOT', line.part_number],
    position: i + 1,
    position_path: [i + 1],
    occurrence_path: [line.line_id],
    extended: line.quantity * 2,
    extended_text: String(line.quantity * 2),
  };
  return [
    base,
    {
      ...base,
      part_number: 'RIVET',
      unit: 'LB',
      quantity: 0.25,
      extended: 0.5 * line.quantity,
      extended_text: String(0.5 * line.quantity),
      path: [...base.path, 'RIVET'],
      occurrence_path: [...base.occurrence_path, 'c'],
      position: 1,
      position_path: [base.position, 1],
      revision: i ? 'Preliminary 1.2' : 'D',
    } as StructuralLine,
  ];
});
const response = {
  mode: 'structure' as const,
  as_of: options.asOf,
  build_quantity: 2,
  parent_part_number: 'ROOT',
  rows,
  structure_levels: 2 as const,
  structure_count: 4,
};

describe('BOM workbook contents', () => {
  it('starts with all edited first-level occurrences, retaining precision and notes without a service call', async () => {
    const edited = {
      ...source,
      doc: {
        ...source.doc,
        rows: [{ ...source.doc.rows[0], quantity: '-0.1234567890123456789' }, source.doc.rows[1]],
      },
    };
    const book = await structureWorkbook(edited, options, controller.signal);
    const [tree, details] = book.sheets;
    expect(read).not.toHaveBeenCalled();
    expect(tree.rows).toHaveLength(2);
    expect(tree.rows[0][tree.columns.indexOf('Extended')]).toBe('-0.2469135780246913578');
    expect(tree.rows[0][tree.columns.indexOf('Part type')]).toBe('Frame');
    expect(details.rows).toContainEqual(['Version', 'Unsaved changes']);
    expect(details.rows).toContainEqual(['Companion revision note', '=note']);
  });
  it('requests the displayed branch versions and keeps the original item, parent, paths, units and signed totals', async () => {
    read.mockResolvedValueOnce(response);
    const [tree] = (
      await structureWorkbook(
        source,
        { ...options, level: 'through', depth: '2' },
        controller.signal,
      )
    ).sheets;
    expect(read).toHaveBeenLastCalledWith(
      source.authority,
      expect.objectContaining({
        mode: 'structure',
        structure_levels: 2,
        branch_choices: source.choices,
        build_quantity: 2,
        as_of: '2026-12-24',
        source_fingerprint: source.doc.bom.source_fingerprint,
      }),
      controller.signal,
    );
    const values = (name: string) => tree.rows.map((row) => row[tree.columns.indexOf(name)]);
    expect(values('Tree')).toEqual(['0002', '   RIVET', '0002', '   RIVET']);
    expect(values('Level')).toEqual([1, 2, 1, 2]);
    expect(values('Path')).toEqual([
      '1 · ROOT › 0002',
      '1.1 · ROOT › 0002 › RIVET',
      '2 · ROOT › 0002',
      '2.1 · ROOT › 0002 › RIVET',
    ]);
    expect(values('Extended')).toEqual([6, 1.5, -4, -1]);
    expect(values('Usage per parent')).toEqual([3, 0.25, -2, 0.25]);
    expect(values('Parent')).toEqual(['ROOT', '0002', 'ROOT', '0002']);
    expect(values('Unit')).toEqual(['EA', 'LB', 'EA', 'LB']);
    expect(values('Item')).toEqual(['01', '01', '01', '01']);
    expect(values('Parent revision')[3]).toBe('Preliminary 1.2');
  });
  it('keeps unusual units visible and flags changes before adding any totals', async () => {
    const edited = {
      ...source,
      doc: {
        ...source.doc,
        rows: [
          { ...source.doc.rows[0], unit: '—' },
          { ...source.doc.rows[1], savedStockUnit: 'BOX' },
        ],
      },
    };
    const [tree] = (await structureWorkbook(edited, options, controller.signal)).sheets;
    expect(tree.rows.map((row) => row.at(-1))).toEqual([
      'Missing stock unit',
      'Check the change from BOX to EA',
    ]);
  });
  it('sends and checks an exact signed occurrence even when its numeric form rounds', async () => {
    const text = '-0.1234567890123456789';
    const edited = {
      ...source,
      doc: { ...source.doc, rows: [{ ...source.doc.rows[0], quantity: text }] },
    };
    const first = {
      ...rows[0],
      quantity: Number(text),
      extended: Number(text) * 2,
      extended_text: '-0.2469135780246913578',
    };
    const reply = { ...response, structure_levels: 1 as const, structure_count: 1, rows: [first] };
    read.mockResolvedValueOnce(reply);
    const [tree] = (await structureWorkbook(edited, { ...options, dated: true }, controller.signal))
      .sheets;
    expect(read).toHaveBeenLastCalledWith(
      source.authority,
      expect.objectContaining({
        structure_usage: { a: text },
        structure_levels: 1,
        branch_choices: [],
      }),
      controller.signal,
    );
    expect(tree.rows[0][6]).toBe('-0.2469135780246913578');
    edited.doc.rows[0].quantity = '1e-999999999';
    await expect(structureWorkbook(edited, options, controller.signal)).rejects.toThrow(/usage/);
  });
  it('rejects invalid levels or build quantities, missing rows, reordered paths and stale levels', async () => {
    for (const depth of ['0', '2.5', '129', '']) {
      await expect(
        structureWorkbook(source, { ...options, level: 'through', depth }, controller.signal),
      ).rejects.toThrow(/level/i);
    }
    for (const quantity of ['0', '-1', '1e400', '1000001']) {
      await expect(
        structureWorkbook(source, { ...options, quantity }, controller.signal),
      ).rejects.toThrow(/quantity/i);
    }
    for (const bad of [
      { ...response, rows: rows.slice(1) },
      { ...response, rows: [...rows].reverse() },
      { ...response, rows: [rows[0], rows[1], rows[0], rows[1]] },
      { ...response, structure_levels: 'all' as const },
      { ...response, as_of: '2025-12-25' },
      { ...response, rows: rows.map((row) => ({ ...row, extended: NaN })) },
      { ...response, rows: rows.map((row) => ({ ...row, extended: 17, extended_text: '17' })) },
    ]) {
      read.mockResolvedValueOnce(bad);
      await expect(
        structureWorkbook(source, { ...options, level: 'through', depth: '2' }, controller.signal),
      ).rejects.toThrow();
    }
  });
});

describe('Workbook structure invariants', () => {
  it('accepts exactly the available level counts and calendar dates in dated mode', () => {
    const dated = { ...options, level: 'through' as const };
    for (let n = -1; n <= 130; n++) {
      expect(structureProblem({ ...dated, depth: String(n) }) === null).toBe(n >= 1 && n <= 128);
    }
    for (const depth of ['', 'NaN', '1.5', '1e2', '+2']) {
      expect(structureProblem({ ...dated, depth })).toBeTruthy();
    }
    for (const [year, february] of [
      [1900, 28],
      [2000, 29],
      [2026, 28],
      [2028, 29],
      [2100, 28],
    ]) {
      const days = [0, 31, february, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31, 0];
      for (let month = 0; month < days.length; month++) {
        for (const day of [0, 1, days[month], days[month] + 1]) {
          const asOf = [year, String(month).padStart(2, '0'), String(day).padStart(2, '0')].join(
            '-',
          );
          expect(structureProblem({ ...dated, asOf }) === null, asOf).toBe(
            day >= 1 && day <= days[month],
          );
        }
      }
    }
    for (const asOf of ['0000-01-01', '2026-02-29', '2026-06-31', 'not a date']) {
      expect(structureProblem({ ...dated, asOf })).toBeTruthy();
      expect(structureProblem({ ...options, asOf })).toBeNull();
    }
  });

  it('preserves the active revision and exact signed usage in both direct export paths', async () => {
    const draft = {
      actor_sid: 'sid',
      lines,
      revision: 4,
      revision_label: '3.2',
      saved_at: '2026-12-20',
      source_fingerprint: source.doc.bom.source_fingerprint,
    };
    for (const restarted of [null, 'merged', 'captured'] as const) {
      for (const dirty of [true, false]) {
        for (const digits of ['123456789012345', '1234567890123456', '1234567890123456789']) {
          for (const sign of ['', '-']) {
            const quantity = sign + '0.' + digits;
            const doc = {
              ...source.doc,
              restarted,
              dirty,
              bom: { ...source.doc.bom, draft },
              rows: [{ ...source.doc.rows[0], quantity }],
            };
            const before = JSON.stringify(doc);
            const direct = workingBomWorkbook(doc);
            const basis = restarted === 'captured' ? 'pc/MRP source' : 'Preliminary 3.2';
            const usage = digits.length > 15 ? quantity : Number(quantity);
            expect(direct.sheets[0].rows[0][5]).toBe(usage);
            for (const build of [1, 3, 7]) {
              // All products here are under one and keep the same scale.
              const product = sign + '0.' + String(BigInt(digits) * BigInt(build));
              const [tree, assembly] = (
                await structureWorkbook(
                  { ...source, doc },
                  { ...options, quantity: String(build) },
                  controller.signal,
                )
              ).sheets;
              expect(tree.rows[0][4]).toBe(usage);
              expect(tree.rows[0][6]).toBe(digits.length > 15 ? product : Number(product));
              for (const sheet of [direct.sheets[1], assembly]) {
                expect(sheet.rows).toContainEqual(['Based on', basis]);
                expect(sheet.rows).toContainEqual(['Version', dirty ? 'Unsaved changes' : basis]);
              }
              expect(tree.rows[0][11]).toBe(dirty ? 'Unsaved changes' : basis);
              expect(JSON.stringify(doc)).toBe(before);
            }
          }
        }
      }
    }
  });

  it('rejects path and exact amount mutations at every occurrence before export', async () => {
    const through = { ...options, level: 'through' as const };
    for (const [i, row] of rows.entries()) {
      const changes = [
        { occurrence_path: [...row.occurrence_path.slice(0, -1), ''] },
        { occurrence_path: ['stale', ...row.occurrence_path.slice(1)] },
        { position_path: [0, ...row.position_path.slice(1)] },
        { path: ['other', ...row.path.slice(1)] },
        {
          extended_text:
            String(row.extended) +
            (Number.isInteger(row.extended) ? '.' : '') +
            '0000000000000000001',
        },
      ];
      for (const change of changes) {
        const mutated = [...rows];
        mutated[i] = { ...row, ...change };
        read.mockResolvedValueOnce({ ...response, rows: mutated });
        await expect(
          structureWorkbook(source, through, controller.signal),
          'occurrence ' + i + ' ' + JSON.stringify(change),
        ).rejects.toThrow(/incomplete or changed/);
      }
    }
  });

  it('rejects impossible descendants beyond a cycle even when every amount agrees', async () => {
    const cycle = { ...rows[0], part_number: 'ROOT', path: ['ROOT', 'ROOT'] };
    const edited = {
      ...source,
      doc: { ...source.doc, rows: [{ ...source.doc.rows[0], part_number: 'ROOT' }] },
    };
    const child = { ...rows[1], path: ['ROOT', 'ROOT', 'RIVET'] };
    const through = { ...options, level: 'through' as const };
    read.mockResolvedValueOnce({ ...response, structure_count: 1, rows: [cycle] });
    const [tree] = (await structureWorkbook(edited, through, controller.signal)).sheets;
    expect(tree.rows[0].at(-1)).toMatch(/Cycle/);
    read.mockResolvedValueOnce({ ...response, structure_count: 2, rows: [cycle, child] });
    await expect(structureWorkbook(edited, through, controller.signal)).rejects.toThrow(
      /incomplete or changed/,
    );
  });

  it('keeps unverifiable parent usage out of child totals on just that branch', async () => {
    for (const index of [0, 2]) {
      for (const change of [
        { unit: 'unknown' },
        { review: 'Check saved unit against the current stock unit' },
      ]) {
        const adjusted = [...rows];
        adjusted[index] = { ...rows[index], ...change };
        read.mockResolvedValueOnce({ ...response, rows: adjusted });
        const book = await structureWorkbook(
          source,
          { ...options, level: 'through' },
          controller.signal,
        );
        const result = selectWorkbook(book, {}, true);
        expect(result.skipped).toBe(2);
        expect(result.sheet.rows).toEqual([
          ['0002', 'EA', 1, index === 0 ? -4 : 6],
          ['RIVET', 'LB', 1, index === 0 ? -1 : 1.5],
        ]);
      }
    }
  });
});
