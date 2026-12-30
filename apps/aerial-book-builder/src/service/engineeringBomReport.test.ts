import { describe, expect, it } from 'vitest';
import type { BomAnalysis, EngineeringBom, StructuralLine } from './generated/types.gen';
import { buildEngineeringReport, reportCsv } from './engineeringBomReport';
import { workingBomWorkbook, reportWorkbook } from './engineeringExcel';

const bom: EngineeringBom = {
  parent_part_number: 'A1',
  source_fingerprint: 'a'.repeat(64),
  source_revision: 'B',
  description: 'Test',
  source_lines: [],
  draft: null,
  source_comment: 'Standard',
};
const bracket: StructuralLine = {
  part_number: 'B',
  path: ['A1', 'PED', 'B'],
  position: 1,
  position_path: [1, 1],
  occurrence_path: ['ped1', 'bracket'],
  description: '=1+1',
  category: 'Custom',
  unit: 'EA',
  quantity: -2,
  extended: -4,
  revision: 'C',
  reference: 'use "paired", long\r\nnote',
  effective_from: null,
  effective_to: null,
  item_number: '10',
};
const other: StructuralLine = {
  ...bracket,
  position_path: [2, 1],
  occurrence_path: ['ped2', 'bracket'],
};
const data: BomAnalysis = {
  parent_part_number: 'A1',
  as_of: '2026-12-07',
  build_quantity: 2,
  mode: 'structure',
  rows: [bracket, other],
  changes: [
    {
      before: bracket,
      after: { ...bracket, quantity: 3, extended: 6 },
      change: 'edited',
      fields: ['quantity', 'extended'],
    },
  ],
  totals: [{ part_number: 'B', unit: 'EA', before: -8, after: 2 }],
  review_status: 'approved',
  effective_date: '2026-12-07',
};

describe('Engineering BOM report', () => {
  it.each(['single', 'exploded', 'consolidated', 'comparison'] as const)(
    'keeps the %s report and all of its metadata intact in Excel',
    (form) => {
      const source = buildEngineeringReport(form, data, bom, 'Preliminary 2.3');
      const [sheet, info] = reportWorkbook('A1', form, source).sheets;
      expect(sheet.columns).toEqual(source.headers);
      expect(sheet.rows).toEqual(source.rows);
      expect(info.rows).toHaveLength(source.metadata.length);
      expect(info.rows).toContainEqual(['Part', 'A1', 'Test']);
      expect(info.rows).toContainEqual(['Reviewing', 'Preliminary 2.3', null]);
      for (const row of sheet.rows) expect(row).toHaveLength(sheet.columns.length);
    },
  );

  it('exports the open level as edited including unsaved text and typed decimal usage', () => {
    const line = {
      ...bracket,
      line_id: 'line',
      has_children: false,
      quantity: '0.095',
      part_number: '056150',
      item_number: '01',
      part_kind: 'P',
      part_category: 'PLATE',
    };
    const doc = {
      bom,
      rows: [line],
      dirty: true,
      restarted: null,
      comment: 'A revision note',
      commentText: 'First line\nSecond line',
      routing: null,
    };
    const [sheet, info] = workingBomWorkbook(doc).sheets;
    expect(sheet.rows[0]).toEqual([
      '01',
      '056150',
      '=1+1',
      'PLATE',
      'Part',
      0.095,
      'EA',
      'use "paired", long\r\nnote',
      null,
      null,
    ]);
    expect(info.rows).toContainEqual(['Version', 'Unsaved changes']);
    const edited = { ...bom, draft: { revision_label: '2.3' } as EngineeringBom['draft'] };
    for (const restarted of [null, 'merged', 'captured'] as const) {
      const basis = workingBomWorkbook({ ...doc, bom: edited, restarted }).sheets[1].rows;
      expect(basis).toContainEqual([
        'Based on',
        restarted === 'captured' ? 'pc/MRP source' : 'Preliminary 2.3',
      ]);
      expect(basis).toContainEqual(['Version', 'Unsaved changes']);
    }
    expect(info.rows).toContainEqual(['Companion revision note', doc.comment]);
    expect(info.rows).toContainEqual(['pc/MRP BOM comments', doc.commentText]);
    const exact = workingBomWorkbook({
      ...doc,
      rows: ['+0.095', '-0.123456789012345678', '10000000000000001'].map((quantity) => ({
        ...line,
        quantity,
      })),
    });
    expect(exact.sheets[0].rows.map((row) => row[5])).toEqual([
      0.095,
      '-0.123456789012345678',
      '10000000000000001',
    ]);
    const pending = workingBomWorkbook({
      ...doc,
      rows: [{ ...line, component_request: { kind: 'bom' }, component_requirement: 'approval' }],
    });
    expect(pending.sheets[1].rows).toContainEqual(['BOM 056150', 'Awaiting ECN approval']);
    expect(() => workingBomWorkbook({ ...doc, rows: [{ ...line, quantity: '0.09x' }] })).toThrow(
      /usage/i,
    );
  });
  it('distinguishes identical paths through repeated occurrences and retains the exact signed amount', () => {
    const doc = buildEngineeringReport('exploded', data, bom, 'Preliminary 4');
    expect(doc.rows.map((r) => r[1])).toEqual(['1.1 · A1 › PED › B', '2.1 · A1 › PED › B']);
    expect(doc.rows[0]).toContain(-4);
    const csv = reportCsv(doc);
    expect(csv).toContain('"\'=1+1"');
    expect(csv).toContain('"use ""paired"", long\r\nnote"');
    expect(csv).toContain(',-4,');
    expect(csv.startsWith('\ufeff"Engineering BOM",')).toBe(true);
  });
  it('includes comment changes, revision status, effective date and field-level differences', () => {
    const report = buildEngineeringReport(
      'comparison',
      data,
      bom,
      'Unsaved on Preliminary 4',
      'Left-hand bracket',
    );
    expect(report.metadata).toContainEqual([
      'Saved parent release status',
      'approved',
      '2026-12-07',
    ]);
    expect(report.rows).toContainEqual([
      'edited',
      'A1',
      '',
      'Companion revision note',
      'Standard',
      'Left-hand bracket',
    ]);
    expect(report.rows).toContainEqual([
      'edited',
      '1.1 · A1 › PED › B',
      '10',
      'Qty per parent',
      -2,
      3,
    ]);
    expect(report.rows).toContainEqual(['edited', '1.1 · A1 › PED › B', '10', 'Extended', -4, 6]);
  });
  it('keeps the native comment positions and shows cleared lines in comparisons', () => {
    const before = Array<string>(20).fill('');
    before[1] = 'Drill the plate';
    before[9] = 'Align arrows';
    const after = before.slice();
    after[1] = '';
    after[19] = 'Finish edges';
    const current: EngineeringBom = {
      ...bom,
      source_routing: { state: 'available', fingerprint: 'c'.repeat(64), records: [before] },
    };
    const report = buildEngineeringReport(
      'comparison',
      data,
      current,
      'Working copy',
      'Drawing review',
      after,
    );
    expect(report.metadata).toContainEqual(['Companion revision note', 'Drawing review']);
    expect(report.metadata).toContainEqual(['Proposed pc/MRP BOM comment 20', 'Finish edges']);
    expect(report.rows).toContainEqual([
      'edited',
      'A1',
      '',
      'pc/MRP BOM comment 2',
      'Drill the plate',
      '',
    ]);
    expect(report.rows).toContainEqual([
      'edited',
      'A1',
      '',
      'pc/MRP BOM comment 20',
      '',
      'Finish edges',
    ]);
    expect(reportCsv(report)).toContain('"pc/MRP BOM comment 2","Drill the plate",""');
    expect(report.rows.some((row) => row[3] === 'pc/MRP BOM comment 10')).toBe(false);
  });
  it('exports only first-level entries in single-level reports and counts parts in consolidated output', () => {
    expect(buildEngineeringReport('single', data, bom, 'Source').rows).toEqual([]);
    expect(buildEngineeringReport('consolidated', data, bom, 'Current').rows).toEqual([
      ['B', 'EA', -8, 2, 10],
    ]);
  });
});
