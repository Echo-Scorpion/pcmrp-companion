import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { DeliveryDialog, ReceiptFlag } from './DeliveryRiskReview';
import { deliveryPage, matchingDeliveryRisks } from './deliveryRiskList';
import type { InventoryRow } from './generated/types.gen';

function part(index: number, flags: number, date: string | null = '2028-02-29'): InventoryRow {
  const after_need = flags & 1 ? 1 : 0;
  const overdue = flags & 2 ? 2 : 0;
  const unknown_date = flags & 4 ? 3 : 0;
  const held = flags & 8 ? 4 : 0;
  const applied = after_need + overdue + unknown_date;
  const root = `demand:00${index}:FRAME:1`;
  const partno = `Seal-${index}`;
  return {
    partno,
    descript: 'Wide seal',
    parttype: 'PUR',
    locate: null,
    ltime: null,
    lead_days: 0,
    lead_source: 'global_default',
    onhand: 0,
    area2qty: 0,
    avail: 0,
    onorder: applied + held,
    system_demand: applied + held,
    open_purchase_supply: applied + held,
    allocated_supply: applied,
    to_make: held,
    delivery_risk: {
      after_need,
      overdue,
      unknown_date,
      held,
      allocated_purchase_supply: applied,
      first_demand: applied
        ? {
            demand_id: root + '/7:' + partno.toUpperCase(),
            planning_demand_id: root,
            need_by_date: date,
            kind: null,
          }
        : null,
      ...((after_need || unknown_date) && index % 2 ? { mrp_date_locked: true } : {}),
    },
  };
}

it('keeps overlapping delivery filters independent and names every warning on mixed flags', () => {
  const rows = Array.from({ length: 15 }, (_, i) => part(i + 1, i + 1));
  const before = structuredClone(rows);
  const filters = [
    ['after_need', 1, 'Late', '1 after need'],
    ['overdue', 2, 'Overdue', '2 overdue'],
    ['unknown_date', 4, 'No date', '3 date unknown'],
    ['held', 8, 'Held', 'Held supply excluded'],
  ] as const;
  for (const [filter, bit, label, text] of filters) {
    const matches = matchingDeliveryRisks(rows, filter, '');
    expect(new Set(matches)).toEqual(new Set(rows.filter((_, i) => (i + 1) & bit)));
    rows.forEach((row, i) => {
      const flag = renderToStaticMarkup(createElement(ReceiptFlag, { risk: row.delivery_risk }));
      const visibleOrSpoken = flag.replace(/<[^>]+>/g, '');
      expect(visibleOrSpoken.includes(label)).toBe(Boolean((i + 1) & bit));
      const dialog = renderToStaticMarkup(
        createElement(DeliveryDialog, {
          rows: [row],
          onClose: () => {},
          onInspect: () => {},
        }),
      );
      if (filter === 'held') expect(dialog.includes(text)).toBe(i + 1 === bit);
      else expect(dialog.includes(text)).toBe(Boolean((i + 1) & bit));
    });
  }
  expect(matchingDeliveryRisks(rows, 'mrp_date_locked', '')).toEqual(
    rows.filter((row) => row.delivery_risk?.mrp_date_locked),
  );
  expect(rows).toEqual(before);
});

it('searches only the displayed need, retains expert terms and keeps unknown dates last', () => {
  const undated = part(7, 4, null);
  const next = part(71, 1, '2028-03-01');
  const earlier = part(3, 1);
  const tied = part(5, 1);
  const held = part(4, 8);
  const rows = [undated, next, earlier, tied, held];
  const search = (query: string) => matchingDeliveryRisks(rows, 'all', query);
  expect(search('')).toEqual([earlier, tied, next, undated, held]);
  expect(search('SO 007 & SEAL-7 & frame & PUR')).toEqual([next, undated]);
  expect(search('SO 007 & 2028-03-01')).toEqual([next]);
  expect(search('SO 004')).toEqual([]);
  expect(search('wide & *-3')).toEqual([earlier]);
  expect(matchingDeliveryRisks(rows, 'unknown_date', 'FRAME')).toEqual([undated]);
  expect(matchingDeliveryRisks(rows, 'held', 'SO 007')).toEqual([]);
  expect(rows).toEqual([undated, next, earlier, tied, held]);
});

it('keeps every affected part reachable as filtered pages shrink or grow at forty-row boundaries', () => {
  for (let total = 0; total <= 122; total++) {
    const rows = Array.from({ length: total }, (_, i) => part(i + 1, 1));
    const visited = [];
    for (let start = 0; start < total; start += 40) {
      const page = deliveryPage(rows, start);
      expect(page.offset).toBe(start);
      expect(page.items).toHaveLength(Math.min(40, total - start));
      visited.push(...page.items);
    }
    expect(visited).toEqual(rows);
    const last = deliveryPage(rows, 160);
    expect(last.items.at(-1)).toBe(rows.at(-1));
    expect(last.offset + last.items.length).toBe(total);
    expect(last.offset % 40).toBe(0);
  }
});

it('shows a keyboard-named path to each part and keeps the lock off the first order label', () => {
  const rows = [part(3, 1), part(4, 4), part(6, 8)];
  const dialog = renderToStaticMarkup(
    createElement(DeliveryDialog, {
      rows,
      onClose: () => {},
      onInspect: () => {},
    }),
  );
  expect(dialog).toContain('aria-label="Find a delivery risk"');
  expect(dialog).toContain('Filter by risk');
  expect(dialog).toContain('Net short');
  expect(dialog).toContain('scope="col"');
  expect(dialog).toContain('dateTime="2028-02-29"');
  expect(dialog).toContain('SO 003 · FRAME → SEAL-3');
  expect(dialog.match(/Check MRP Date Lock/g)).toHaveLength(1);
  expect(dialog).toMatch(/<th scope="row">[^]*?Seal-3[^]*?Check MRP Date Lock<\/small><\/th>/);
  for (const row of rows)
    expect(dialog).toContain(`aria-label="Why this quantity for ${row.partno}?"`);
});
