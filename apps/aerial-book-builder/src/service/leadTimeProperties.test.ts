import { expect, it } from 'vitest';
import { deliveryRate } from './supplierDelivery';
import { validPromises, type PromiseLine, type PromiseReport, type Score } from './promiseScore';

function scoredLine(
  id: number,
  supplier_id: string,
  firstDay: number,
  latestDay: number,
  receipt: number,
): PromiseLine {
  const iso = (d: number) => '2028-02-' + String(d).padStart(2, '0');
  const first = {
    revision: '9999999999999999',
    reference: 'Initial',
    acknowledged: iso(1),
    promised: iso(firstDay),
    split: false,
  };
  return {
    order_id: String(id),
    issued_revision: '9',
    po_number: '00' + id,
    line_id: 'L-' + id,
    supplier_id,
    part_number: 'PIN',
    stock_unit: 'EA',
    stock_quantity: '2',
    first,
    latest: {
      ...first,
      revision: '10000000000000000',
      reference: 'Revised',
      promised: iso(latestDay),
    },
    completed: iso(receipt),
    status: 'scored',
  };
}

const met: Score = { lines: 1, eligible: 1, first_on_time: 1, latest_on_time: 1, changed: 0 };

function oneOrder(count: number): PromiseReport {
  const total = {
    ...met,
    lines: count,
    eligible: count,
    first_on_time: count,
    latest_on_time: count,
  };
  return {
    as_of: '2028-02-29',
    order_count: 1,
    limited: false,
    overall: total,
    suppliers: [{ ...total, supplier_id: '007', supplier_name: '' }],
    items: Array.from({ length: count }, (_, i) => ({
      ...scoredLine(1, '007', 20, 20, 20),
      line_id: 'L-' + i,
    })),
  };
}

it('rejects a scored cohort that invents orders or binds a line to the wrong issue', () => {
  for (const count of [1, 2, 20]) {
    const report = oneOrder(count);
    expect(validPromises(report)).toBe(true);
    for (const order_count of [0, 2, -1, 1.5, 101]) {
      expect(validPromises({ ...report, order_count })).toBe(false);
    }
    expect(validPromises({ ...report, limited: true })).toBe(false);
    const [row, ...rest] = report.items;
    for (const change of [
      { issued_revision: row.latest!.revision },
      { first: { ...row.first!, revision: '8' } },
      { first: { ...row.first!, revision: '10000000000000001' } },
      { first: { ...row.first!, revision: row.latest!.revision } },
      { latest: { ...row.latest!, revision: '1e20' } },
      ...(count > 1
        ? [
            { issued_revision: '8' },
            { po_number: 'another' },
            { line_id: rest[0].line_id },
            { order_id: '2' },
          ]
        : []),
    ]) {
      expect(validPromises({ ...report, items: [{ ...row, ...change }, ...rest] })).toBe(false);
    }
  }
});

it('rounds supplier rates from the exact line ratio and reserves zero and perfect for actual endpoints', () => {
  // Integer quotient and remainder at one decimal place in percent. The first
  // binary division tie that used to round down is 201 of 400 (50.25%).
  for (const eligible of [...Array.from({ length: 400 }, (_, i) => i + 1), 2000, 2001, 2500]) {
    for (let on_time = 0; on_time <= eligible; on_time++) {
      const scaled = 1000 * on_time;
      const remainder = scaled % eligible;
      const tenths = (scaled - remainder) / eligible + Number(2 * remainder >= eligible);
      const expected =
        tenths === 0 && on_time !== 0
          ? '<0.1%'
          : tenths === 1000 && on_time < eligible
            ? '>99.9%'
            : tenths / 10 + '%';
      const actual = deliveryRate({
        eligible,
        on_time,
        late: eligible - on_time,
        open: 5,
        excluded: 2,
        closed_short: 1,
        open_overdue: 2,
        missing: 1,
        total: eligible + 11,
      });
      if (actual !== expected)
        throw new Error(on_time + '/' + eligible + ' gave ' + actual + ', expected ' + expected);
    }
  }
  expect(
    deliveryRate({
      eligible: 0,
      on_time: 0,
      late: 0,
      open: 1,
      excluded: 0,
      closed_short: 0,
      open_overdue: 0,
      missing: 0,
      total: 1,
    }),
  ).toBe('—');
});
