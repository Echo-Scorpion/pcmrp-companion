import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { inspectionOrder, recordedOrder } from '../../tests/fixtures/receiverEvidence';
import { ReceiverLabelSheet } from './ReceiverLabelSheet';
import { receiverPacket, receiverWorkbook } from './receiverEvidence';
import { labelLookup, labelSet, recountNeeded } from './receiverLabelLookup';
import { receiverLabelSource } from './receiverLabels';

function saved() {
  const order = inspectionOrder();
  order.revision = '7';
  order.receipt_reviews = [
    {
      revision: '7',
      recorded_at: '2026-12-15T14:00:00Z',
      actor: 'Receiving',
      review: {
        kind: 'labels',
        posted_revision: '6',
        receiver_number: '000117',
        recounted: false,
        boxes: [
          { area: 'Hold', quantity: '4' },
          { area: 'Hold', quantity: '6' },
        ],
      },
    },
  ];
  return order;
}

it('prints a readable reference and looks up the exact box from the authorized order journal', () => {
  const order = saved();
  const set = labelSet(order, '000117')!;
  expect(set.boxes[1].reference).toBe('B93-7-2');
  expect(labelLookup(order, 'b93-7-2')).toMatchObject({
    receiver: '000117',
    quantity: '6',
    area: 'Hold',
    current: true,
  });
  const source = receiverLabelSource(order, '000117');
  const sheet = renderToStaticMarkup(
    createElement(ReceiverLabelSheet, { source, boxes: set.boxes }),
  );
  expect(sheet).toContain('B93-7-2');
  const archive = receiverWorkbook(receiverPacket(order, '000117')).sheets;
  expect(archive.find((tab) => tab.name === 'Saved box labels')?.rows[1]).toContain('B93-7-2');
  expect(sheet).not.toContain('Receiving');
  for (const bad of ['B94-7-2', 'B93-7-0', 'B93-7-3', 'B93-8-1', 'B93-7-2 extra']) {
    expect(() => labelLookup(order, bad)).toThrow();
  }
});

it('keeps the old Hold label identifiable after an inspection, transfer or superseding set', () => {
  const order = saved();
  const initial = order.receipt_reviews![0];
  const code = 'B93-7-1';
  order.revision = '8';
  order.receipt_reviews!.push({
    ...initial,
    revision: '8',
    review: {
      kind: 'inspection',
      posted_revision: '6',
      receiver_number: '000117',
      lot: 'LOT-1',
      plan: 'QC-1',
      result: 'Checked',
      sample_quantity: '2',
      lot_quantity: '10',
      release_quantity: '5',
      return_quantity: '0',
      undecided_quantity: '5',
      authorized: true,
    },
  });
  expect(labelLookup(order, code)).toMatchObject({ current: false, quantity: '4', area: 'Hold' });
  expect(recountNeeded(order, '000117')).toBe(true);
  order.receipt_reviews!.pop();
  order.receipts.push(recordedOrder().receipts[1]);
  order.balances[0].holds[0].quantity = '5';
  order.balances[0].held_quantity = '5';
  order.balances[0].usable_quantity = '5';
  expect(labelLookup(order, code).current).toBe(false);
  expect(labelSet(order, '000117')).toBeUndefined();
  order.revision = '9';
  order.receipt_reviews!.push({
    ...initial,
    revision: '9',
    review: {
      kind: 'labels',
      posted_revision: '6',
      receiver_number: '000117',
      recounted: true,
      boxes: [
        { area: 'Stores', quantity: '5' },
        { area: 'Hold', quantity: '5' },
      ],
    },
  });
  expect(labelLookup(order, code).current).toBe(false);
  expect(labelLookup(order, 'B93-9-1')).toMatchObject({
    current: true,
    area: 'Stores',
    quantity: '5',
  });
  order.pending_operation = 'accept_receipt';
  expect(labelLookup(order, 'B93-9-1').current).toBe(false);
});

it('rejects mismatched original movement and current box totals', () => {
  const order = saved();
  const record = order.receipt_reviews![0];
  if (record.review.kind !== 'labels') throw new Error('Expected labels');
  record.review.boxes[0].quantity = '3';
  expect(labelSet(order, '000117')).toBeUndefined();
  record.review.posted_revision = '4';
  expect(() => labelLookup(order, 'B93-7-2')).toThrow();
});
