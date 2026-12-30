import { describe, expect, it } from 'vitest';
import type { InventoryRow, PurchaseSizing } from './generated/types.gen';
import {
  reconcileBoardFilters,
  shortageDestination,
  shortageDestinationLabels,
  visibleOnBoard,
} from './shortageRouting';

function row(status: PurchaseSizing['status']) {
  return { purchase_sizing: { status } } as InventoryRow;
}

describe('shortage screen settings', () => {
  it('releases a local filter only when the published policy hides its type on this board', () => {
    const fab = { name: 'FAB' };
    const weld = { name: 'WELD' };
    const hidden = [{ name: 'FAB', show_in_mrp: false }];
    expect(reconcileBoardFilters([fab], [{ name: 'FAB' }], 'mrp')).toEqual([fab]);
    expect(reconcileBoardFilters([fab], hidden, 'mrp')).toEqual([]);
    expect(reconcileBoardFilters([fab, weld], hidden, 'mrp')).toEqual([weld]);
    expect(reconcileBoardFilters([fab], hidden, 'shortages')).toEqual([fab]);
    const saved = { name: 'FAB', fromShortcut: true };
    expect(reconcileBoardFilters([saved], hidden, 'mrp')).toEqual([saved]);
  });

  it('keeps shortcut scope and drops only hidden local choices across both boards', () => {
    // Each palette entry may be hidden on neither, either, or both boards.
    const names = [' weld ', 'FAB', 'CNC PLASMA'];
    for (let rules = 0; rules < 64; rules++) {
      const palette = names.map((name, i) => ({
        name: name.trim().toLowerCase(),
        show_in_mrp: (rules & (1 << (2 * i))) === 0,
        show_in_shortages: (rules & (2 << (2 * i))) === 0,
      }));
      for (let shortcuts = 0; shortcuts < 8; shortcuts++) {
        const selected = names.map((name, i) => ({
          name,
          fromShortcut: (shortcuts & (1 << i)) !== 0,
        }));
        for (const screen of ['mrp', 'shortages'] as const) {
          const before = selected.map((entry) => ({ ...entry }));
          const expected = before.filter(({ fromShortcut }, i) => {
            const policy = Math.floor(rules / 4 ** i) % 4;
            return fromShortcut || (screen === 'mrp' ? [0, 2] : [0, 1]).includes(policy);
          });
          const result = reconcileBoardFilters(selected, palette.slice().reverse(), screen);
          expect(selected).toEqual(before);
          expect(result).toEqual(expected);
          expect(reconcileBoardFilters(result, palette, screen)).toBe(result);
        }
      }
    }
  });

  it('preserves both lists by default and lets each be hidden independently', () => {
    for (const screen of ['mrp', 'shortages'] as const)
      expect(visibleOnBoard(undefined, screen)).toBe(true);
    for (const enabled of [true, false]) {
      const type = { show_in_mrp: enabled, show_in_shortages: !enabled };
      expect(visibleOnBoard(type, 'mrp')).toBe(enabled);
      expect(visibleOnBoard(type, 'shortages')).toBe(!enabled);
    }
  });

  it('bases the automatic action on the planning recommendation', () => {
    for (const status of ['sized', 'unknown_pack', 'review_units'] as const)
      expect(shortageDestination(undefined, row(status))).toBe('mrp');
    for (const status of ['review_sourcing', 'review_supply'] as const)
      expect(shortageDestination({}, row(status))).toBe('inventory');
    expect(shortageDestination({ shortage_destination: 'auto' }, row('make_in_house'))).toBe(
      'work-orders',
    );
  });

  it('honors an explicit destination on every screen, regardless of sourcing', () => {
    for (const destination of Object.keys(
      shortageDestinationLabels,
    ) as (keyof typeof shortageDestinationLabels)[])
      expect(shortageDestination({ shortage_destination: destination }, row('make_in_house'))).toBe(
        destination,
      );
  });
});
