import { describe, expect, it } from 'vitest';
import type { InventoryRow } from './generated/types.gen';
import { latestStart, scheduleShortages } from './planStarts';

function row(partno: string, need: string | null, lead: number) {
  return {
    partno,
    to_make: 3,
    lead_source: 'pcmrp',
    lead_days: lead,
    replenishment_basis: { first_order_need: need, has_undated_order: need === null },
  } as InventoryRow;
}

describe('Latest start for the first uncovered need', () => {
  const seals = row('SEAL', '2026-12-30', 10);
  const bolts = { ...row('BOLT', '2027-01-13', 2), to_make: 200 };
  const unknown = row('UNDATED', null, 4);
  const rows = [bolts, unknown, seals];

  it('ranks by actual calendar days and never drops mixed or unscheduled work at a cutoff', () => {
    // Consecutive civil days are an independent calendar oracle, including a
    // century leap exception and both changes of daylight saving time.
    const weeks = [
      ['1999-12-29', '1999-12-30', '1999-12-31', '2000-01-01', '2000-01-02'],
      ['2000-02-27', '2000-02-28', '2000-02-29', '2000-03-01', '2000-03-02'],
      ['2100-02-26', '2100-02-27', '2100-02-28', '2100-03-01', '2100-03-02'],
      ['2026-03-06', '2026-03-07', '2026-03-08', '2026-03-09', '2026-03-10'],
      ['2026-10-30', '2026-10-31', '2026-11-01', '2026-11-02', '2026-11-03'],
    ];
    for (const days of weeks) {
      const schedule: { part: InventoryRow; start: number | null; mixed: boolean }[] = [];
      for (const [lead, start] of [
        [-1, null],
        [0, null],
        [0.01, 3],
        [1, 3],
        [1.01, 2],
        [2, 2],
        [2.5, 1],
        [4, 0],
      ] as const) {
        for (const mixed of [false, true]) {
          const part = row(`P-${schedule.length}`, days[4], lead);
          part.replenishment_basis!.has_undated_order = mixed;
          expect(latestStart(part)).toBe(start === null ? null : days[start]);
          schedule.push({ part, start, mixed });
        }
      }
      schedule.push({ part: unknown, start: null, mixed: true });
      const inputs = schedule.map((x) => x.part);
      const saved = structuredClone(inputs);
      expect(scheduleShortages(inputs, null)).toBe(inputs);
      for (const cutoff of ['', ...days]) {
        const ordered = [0, 1, 2, 3, null].flatMap((index) =>
          schedule.filter(
            (x) =>
              x.start === index &&
              (index === null || x.mixed || !cutoff || index <= days.indexOf(cutoff)),
          ),
        );
        expect(scheduleShortages(inputs, cutoff)).toEqual(ordered.map((x) => x.part));
      }
      expect(inputs).toEqual(saved);
    }
  });

  it('puts the smaller late start first, preserves the source plan and keeps unknown dates explicit', () => {
    expect(scheduleShortages(rows, '')).toEqual([seals, bolts, unknown]);
    expect(scheduleShortages(rows, '2026-12-20')).toEqual([seals, unknown]);
    expect(scheduleShortages(rows, null)).toBe(rows);
    expect(rows.map((item) => item.to_make)).toEqual([200, 3, 3]);
  });

  it('rounds fractional calendar days up and remains stable across DST, leap days and year boundaries', () => {
    expect(latestStart(row('A', '2028-03-01', 0.25))).toBe('2028-02-29');
    expect(latestStart(row('B', '2026-03-09', 1.5))).toBe('2026-03-07');
    expect(latestStart(row('C', '2027-01-01', 1))).toBe('2026-12-31');
  });

  it('retains undated work even when a different order for the part starts later', () => {
    const mixed = {
      ...bolts,
      replenishment_basis: { ...bolts.replenishment_basis!, has_undated_order: true },
    };
    expect(latestStart(mixed)).toBe('2027-01-11');
    expect(scheduleShortages([mixed, seals, unknown], '2026-12-20')).toEqual([
      seals,
      mixed,
      unknown,
    ]);
  });

  it('never invents a date for stock, malformed evidence or covered risks', () => {
    for (const item of [
      unknown,
      { ...seals, to_make: 0 },
      { ...seals, replenishment_basis: undefined },
      row('X', '2026-02-29', 1),
      row('Y', '2026-02-28', 0),
      row('Z', '2026-02-28', Number.MAX_VALUE),
    ])
      expect(latestStart(item)).toBeNull();
  });
});
