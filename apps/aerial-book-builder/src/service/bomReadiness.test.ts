import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { confirmReadiness } from './bomReadiness';
import { BomBuildDateResults, BomBlockerResults } from './BomReadinessView';
import type { BomBuildDate, BomComponentTrace, DatedBomVersion } from './generated/types.gen';

const parent = { parent_part_number: 'FRAME', source_revision: 'A' };
const query = { ...parent, action: 'build_date' as const, as_of: '2026-12-25' };
const captured: DatedBomVersion = {
  revision: 0,
  revision_label: 'A',
  effective_date: null,
  status: 'source',
  serial_scope: '',
  source_changed: false,
  lines: [
    {
      line_id: 'left',
      item_number: '12',
      part_number: 'SUB',
      description: 'Panel',
      quantity: -0.125,
      unit: 'FT',
      reference: 'Left',
      effective_from: null,
      effective_to: '2026-12-25',
      effect: 'included',
    },
  ],
};
const report: BomBuildDate = {
  ...query,
  effective: 'captured',
  captured,
  approval: null,
  pending: {
    ...captured,
    revision: 1,
    revision_label: '0.1',
    status: 'submitted',
    effective_date: '2026-12-24',
  },
  warnings: ['pending_due'],
};
const traceQuery = {
  ...parent,
  action: 'component_blockers' as const,
  expected_revision: 4,
  source_fingerprint: 'a'.repeat(64),
};
const roots = [
  { part_number: 'SUB', line_id: 'left' },
  { part_number: 'SUB', line_id: 'right' },
];
const blockers: BomComponentTrace = {
  ...traceQuery,
  complete: true,
  rows: [
    {
      part_number: 'HINGE',
      stage: 'submitted',
      next_step: 'review',
      request: { kind: 'part', proposal_id: '11111111-1111-4111-8111-111111111111' },
      paths: roots.map((row, index) => ({
        line_ids: [row.line_id, 'pin'],
        positions: [index + 1, 3],
        numbers: ['FRAME', 'SUB', 'HINGE'],
      })),
    },
  ],
};

describe('BOM build date and approval paths', () => {
  it('separates proposals from the captured build and shows the due date', () => {
    confirmReadiness(query, report);
    const html = renderToStaticMarkup(createElement(BomBuildDateResults, { report }));
    expect(html).toContain('Captured pc/MRP');
    expect(html).toContain('2026-12-24');
    expect(html).toContain('still needs approval');
    expect(html).toContain('Preliminary 0.1');
    expect(html).toContain('1 of 1');
  });
  it('rejects a different date, revision, or an unapproved effective structure', () => {
    for (const difference of [
      { as_of: '2026-12-26' },
      { source_revision: 'B' },
      { parent_part_number: 'OTHER' },
      { effective: 'approval' as const, approval: report.pending },
      {
        effective: 'approval' as const,
        approval: { ...captured, status: 'approved' as const, serial_scope: 'U1' },
      },
      { approval: captured },
    ]) {
      expect(() => confirmReadiness(query, { ...report, ...difference })).toThrow(/current/);
    }
  });
  it('groups one pending hinge under both exact paths and hides review actions on incomplete traces', () => {
    confirmReadiness(traceQuery, blockers, roots);
    const html = renderToStaticMarkup(createElement(BomBlockerResults, { report: blockers }));
    expect(html).toContain('Ready for review');
    expect(html).toContain('2 placements');
    expect(html).toContain('1.3');
    expect(html).toContain('2.3');
    const partial = renderToStaticMarkup(
      createElement(BomBlockerResults, {
        report: { ...blockers, complete: false },
        action: () => 'OPEN_LEAF',
      }),
    );
    expect(partial).toContain('Incomplete');
    expect(partial).not.toContain('OPEN_LEAF');
    expect(partial).not.toContain('Ready for review');
  });
  it('refuses a stale revision, swapped placement, unreachable part or malformed path', () => {
    const wrongStage = { ...blockers.rows[0], stage: 'capture' as const };
    expect(() => confirmReadiness(traceQuery, { ...blockers, rows: [wrongStage] }, roots)).toThrow(
      /current/,
    );
    for (const difference of [{ expected_revision: 3 }, { source_fingerprint: 'b'.repeat(64) }]) {
      expect(() => confirmReadiness(traceQuery, { ...blockers, ...difference }, roots)).toThrow(
        /current/,
      );
    }
    const row = blockers.rows[0];
    for (const difference of [
      { positions: [2, 3] },
      { line_ids: ['right', 'pin'] },
      { numbers: ['OTHER', 'SUB', 'HINGE'] },
      { numbers: ['FRAME', 'SUB', 'OTHER'] },
      { positions: [1] },
    ]) {
      const changed = { ...row, paths: [{ ...row.paths[0], ...difference }] };
      expect(() => confirmReadiness(traceQuery, { ...blockers, rows: [changed] }, roots)).toThrow(
        /current/,
      );
    }
  });
});
