import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { recordedOrder } from '../../tests/fixtures/receiverEvidence';
import { confirmLabels, planBoxes, receiverLabelSource } from './receiverLabels';
import { ReceiverLabelSheet } from './ReceiverLabelSheet';

it('separates the released and held stock for one Receiver, excluding corrections and returns', () => {
  const order = structuredClone(recordedOrder());
  const selected = receiverLabelSource(order, '000117');
  expect(selected).toMatchObject({
    po: '002071',
    receiver: '000117',
    part: '000071',
    slip: '00081',
    received: '2026-12-12',
    unit: 'EA',
    destinations: [
      { area: 'Stores', quantity: '5' },
      { area: 'Hold', quantity: '2' },
    ],
  });
  expect(JSON.stringify(selected)).not.toMatch(
    /Supply|Inspector|box|18\.25|Coating damage|CN-005/i,
  );
  expect(receiverLabelSource(order, '000119').destinations).toEqual([
    { area: 'Stores', quantity: '5' },
  ]);
});

it('prints the selected stock-unit boxes with their full identifiers and no private receipt details', () => {
  const order = structuredClone(recordedOrder());
  const longPart = '00000-LONG-IDENTIFIER-123456789';
  order.document.lines[0].part_number = longPart;
  order.receipts[0].terms!.part_number = longPart;
  const source = receiverLabelSource(order, '000117');
  const boxes = [
    ...planBoxes(source.destinations[0], ['2', '3']).boxes,
    ...planBoxes(source.destinations[1], ['1.5', '0.5']).boxes,
  ];
  const sheet = renderToStaticMarkup(createElement(ReceiverLabelSheet, { source, boxes }));
  const text = sheet.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
  for (const id of [longPart, '00081', '002071', '000117', '2026-12-12'])
    expect(text.split(id)).toHaveLength(5);
  for (const label of [
    'STORES',
    'INSPECTION HOLD',
    'DO NOT USE',
    '2 EA',
    '3 EA',
    '1.5 EA',
    '0.5 EA',
    'Box 2 of 2',
    'Receipt record',
  ])
    expect(text).toContain(label);
  expect(text).not.toMatch(
    /North Supply|A\. Receiver|18\.25|USD|Coating damage|CN-005|S-091|000119|10 EA/,
  );
});

it('detects a changed PO or changed receipt behind the same selection before printing', () => {
  const source = receiverLabelSource(recordedOrder(), '000119');
  expect(() => confirmLabels(source, structuredClone(recordedOrder()))).not.toThrow();
  for (const patch of [{ revision: '17' }, { order_id: '94' }, { po_number: '002072' }])
    expect(() => confirmLabels(source, { ...recordedOrder(), ...patch })).toThrow(/refresh/i);
  const changed = structuredClone(recordedOrder());
  changed.receipts[4].packing_slip = 'S-092';
  expect(() => confirmLabels(source, changed)).toThrow(/refresh/i);
});

it('does not create a box for a fully returned delivery', () => {
  const order = structuredClone(recordedOrder());
  const [arrival, , returned, , direct] = order.receipts;
  order.receipts = [arrival, { ...returned, stock_quantity: '10' }, direct];
  Object.assign(order.balances[0], {
    usable_quantity: '5',
    rejected_quantity: '10',
    held_quantity: '0',
    open_quantity: '5',
    holds: [],
  });
  expect(() => receiverLabelSource(order, '000117')).toThrow(/nothing|no quantity/i);
  expect(receiverLabelSource(order, '000119').destinations).toEqual([
    { area: 'Stores', quantity: '5' },
  ]);
});

it('reconciles the line even if one direct Stores receipt fits within the line balance', () => {
  const order = structuredClone(recordedOrder());
  order.receipts[4].stock_quantity = '4';
  expect(() => receiverLabelSource(order, '000119')).toThrow(/refresh/i);
});

it('numbers each box once and permits only exact positive stock-unit splits per destination', () => {
  const target = { area: 'Hold' as const, quantity: '0.3' };
  const valid = planBoxes(target, ['0.1', '0.200']);
  expect(valid.problem).toBeNull();
  expect(valid.boxes).toEqual([
    { area: 'Hold', quantity: '0.1', position: 1, total: 2 },
    { area: 'Hold', quantity: '0.2', position: 2, total: 2 },
  ]);
  for (const values of [
    [],
    [''],
    ['0', '0.3'],
    ['.2999', '.0001'],
    ['.1', '.201'],
    ['.1', '.199'],
    ['0.3', '0.3'],
    ['3e-1'],
  ]) {
    const proposed = planBoxes(target, values);
    expect(proposed.problem).toBeTruthy();
    expect(proposed.boxes).toHaveLength(0);
  }
  expect(planBoxes(target, ['.101']).remaining).toBe('0.199');
});

it('requires one verified Receiver with matching posted movements, units and destination evidence', () => {
  for (const change of [
    (o: ReturnType<typeof recordedOrder>) => {
      o.status = 'cancelled';
    },
    (o: ReturnType<typeof recordedOrder>) => {
      o.pending_operation = 'receive_po';
    },
    (o: ReturnType<typeof recordedOrder>) => {
      o.status = 'uncertain';
    },
    (o: ReturnType<typeof recordedOrder>) => {
      o.issued_revision = null;
    },
    (o: ReturnType<typeof recordedOrder>) => {
      o.issued_revision = '3';
    },
    (o: ReturnType<typeof recordedOrder>) => {
      o.receipts[0].posted_revision = null;
    },
    (o: ReturnType<typeof recordedOrder>) => {
      o.receipts[1].posted_revision = '6';
    },
    (o: ReturnType<typeof recordedOrder>) => {
      o.receipts[1].area = 'Return';
    },
    (o: ReturnType<typeof recordedOrder>) => {
      o.receipts[1].stock_quantity = '7.001';
    },
    (o: ReturnType<typeof recordedOrder>) => {
      o.receipts[2].stock_quantity = 'NaN';
    },
    (o: ReturnType<typeof recordedOrder>) => {
      o.receipts[0].terms = null;
    },
    (o: ReturnType<typeof recordedOrder>) => {
      o.receipts[0].terms!.stock_unit = 'BOX';
    },
    (o: ReturnType<typeof recordedOrder>) => {
      o.balances[0].holds[0].quantity = '4';
    },
    (o: ReturnType<typeof recordedOrder>) => {
      o.balances[0].holds[0].packing_slip = 'OLD';
    },
    (o: ReturnType<typeof recordedOrder>) => {
      o.balances[0].usable_quantity = '1';
    },
  ]) {
    const order = structuredClone(recordedOrder());
    change(order);
    expect(() => receiverLabelSource(order, '000117')).toThrow(/receiver|receipt|refresh/i);
  }
  expect(() => receiverLabelSource(recordedOrder(), '')).toThrow(/one receiver/i);
});
