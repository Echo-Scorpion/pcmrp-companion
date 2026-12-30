import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BomUsageReview } from './BomUsageReview';
import { usageOverlaps } from './bomUsageOverlaps';

const original = {
  line_id: 'old-left',
  part_number: 'HINGE',
  reference: ' Left  mount ',
  unit: 'EA',
  quantity: '1',
  effective_from: null,
  effective_to: '2026-12-25',
};
const replacement = {
  line_id: 'new-left',
  part_number: 'HINGE-B',
  reference: 'LEFT MOUNT',
  unit: 'FT',
  quantity: '0.125',
  effective_from: '2026-12-25',
  effective_to: null,
};

describe('BOM usage at an explicit reference', () => {
  it('accepts compact calendar days from retained source snapshots', () => {
    const check = usageOverlaps([{ ...original, effective_to: '20261225' }, replacement]);
    expect(check.unresolved).toHaveLength(0);
    expect(check.conflicts[0]).toMatchObject({ days: 1, start: '2026-12-25' });
  });
  it('renders the one-day warning with both signed quantities and a way to record intent', () => {
    const details = { has_children: false, description: 'Hinge', item_number: '4' };
    const html = renderToStaticMarkup(
      createElement(BomUsageReview, {
        parent: 'FRAME',
        rows: [
          { ...original, ...details },
          { ...replacement, ...details, quantity: '-0.125' },
        ],
        onInspect: () => {},
        onExplain: () => {},
      }),
    );
    expect(html).toContain('1 day · 2026-12-25');
    expect(html).toContain('Includes signed offset');
    expect(html).toContain('-0.125 FT');
    expect(html).toContain('Explain in Save description');
    expect(html).toContain('Inspect line 2, HINGE-B');
  });
  it('finds a one-day inclusive overlap across different parts and units at the same reference', () => {
    const { conflicts, unresolved } = usageOverlaps([
      original,
      { ...replacement, reference: 'RIGHT MOUNT' },
      replacement,
    ]);
    expect(conflicts).toMatchObject([
      {
        start: '2026-12-25',
        end: '2026-12-25',
        days: 1,
        offset: false,
        first: { position: 1, line: original },
        second: { position: 3, line: replacement },
      },
    ]);
    expect(unresolved).toEqual([]);
  });
  it('leaves separate positions, blank references, adjacent dates, and zero usage alone', () => {
    const pairs = [
      [original, { ...replacement, reference: 'Right mount' }],
      [
        { ...original, reference: '' },
        { ...replacement, reference: ' ' },
      ],
      [original, { ...replacement, effective_from: '2026-12-26' }],
      [original, { ...replacement, quantity: '0' }],
    ];
    for (const rows of pairs) expect(usageOverlaps(rows).conflicts).toEqual([]);
  });
  it('preserves signed offsets without cancelling them, handles legacy boundaries and open dates', () => {
    const credit = { ...replacement, quantity: '-0.125', effective_from: '12/23/2026' };
    const { conflicts } = usageOverlaps([
      credit,
      original,
      { ...replacement, line_id: 'third', effective_from: '2026-12-29' },
    ]);
    expect(conflicts).toMatchObject([
      { start: '2026-12-23', end: '2026-12-25', days: 3, offset: true },
      { start: '2026-12-29', end: null, days: null, offset: true },
    ]);
    expect(credit.quantity).toBe('-0.125');
  });
  it('leaves unknown or reversed calendar intervals unresolved', () => {
    const rows = [
      original,
      { ...replacement, effective_from: '2025-02-29' },
      {
        ...replacement,
        line_id: 'reversed',
        effective_from: '2026-12-02',
        effective_to: '2026-12-01',
      },
    ];
    const { conflicts, unresolved } = usageOverlaps(rows);
    expect(conflicts).toEqual([]);
    expect(unresolved.map((row) => row.position)).toEqual([2, 3]);
  });
  it('bounds dense matches without mistaking a partial list for all placements', () => {
    const rows = Array.from({ length: 5000 }, (_, i) => ({ ...original, line_id: String(i) }));
    const { conflicts, truncated } = usageOverlaps(rows);
    expect(truncated).toBe(true);
    expect(conflicts).toHaveLength(100);
  });
});
