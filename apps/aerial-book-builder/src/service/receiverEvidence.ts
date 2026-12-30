import Big from 'big.js';
import type { PurchaseOrder, ReceiptEntry, ReceiptOrderAmounts } from './generated/types.gen';
import { ExcelExportProblem, type ExcelWorkbook } from './excelWorkbook';
import { eventLabel, postedEventLabel, statusLabel } from './purchaseProjection';
import { excelDecimal, orderAmountCells, orderAmountColumns } from './purchaseDecimal';
import { movementConfidence, reviewsOf, reviewSummary } from './receiptReviews';

type Movement = {
  entry: ReceiptEntry;
  original: ReceiptEntry;
  part: string;
  unit: string;
  description: string;
};

export function slipComparison(count: string, stated: string, unit: string) {
  const delta = Big(count).minus(stated);
  const result = delta.eq(0)
    ? 'Count matches'
    : delta.abs().toFixed() +
      ' ' +
      unit +
      (delta.lt(0) ? ' short' : ' over') +
      ' · Review with buyer';
  return 'Slip says ' + stated + ' ' + unit + ' · ' + result;
}
function missing(): never {
  throw new ExcelExportProblem(
    'The receipt history is incomplete. Refresh this order before printing or exporting.',
  );
}

export function receiverPacket(order: PurchaseOrder, number = '') {
  const lines = new Map(order.document.lines.map((l) => [l.line_id, l]));
  const balances = new Map(order.balances.map((b) => [b.line_id, b]));
  const originals = new Map<string, ReceiptEntry>();
  const selected = new Set<string>();
  const movements: Movement[] = [];
  for (const entry of order.receipts) {
    if (number && entry.receiver_number !== number) continue;
    const line = lines.get(entry.line_id);
    const key = JSON.stringify([entry.line_id, entry.receiver_number]);
    if (!line || !entry.receiver_number || !entry.packing_slip) missing();
    if (entry.operation === 'receive_po') {
      if (originals.has(key)) missing();
      originals.set(key, entry);
    }
    const original = originals.get(key);
    if (!original || entry.packing_slip !== original.packing_slip) missing();
    const terms = original.terms;
    if (terms && (terms.part_number !== line.part_number || terms.stock_unit !== line.stock_unit))
      missing();
    selected.add(entry.line_id);
    movements.push({
      entry,
      original,
      part: line.part_number,
      unit: line.stock_unit,
      description: terms?.description ?? line.description,
    });
  }
  if (!movements.length || !order.po_number)
    throw new ExcelExportProblem('Select a saved receiver on a numbered PO.');
  const byReceipt = new Map<ReceiptEntry, Movement[]>();
  for (const row of movements) {
    const events = byReceipt.get(row.original);
    if (events) events.push(row);
    else byReceipt.set(row.original, [row]);
  }
  const receivers = Array.from(byReceipt.values(), (history) => {
    const receipt = history[0];
    const balance = balances.get(receipt.entry.line_id);
    if (!balance) missing();
    const held =
      balance.holds.find((hold) => hold.receiver_number === receipt.entry.receiver_number)
        ?.quantity ?? '0';
    return { ...receipt, history, held };
  });
  const linesWithReceipts = Array.from(selected, (id) => {
    const line = lines.get(id)!;
    const balance = balances.get(id);
    if (!balance) missing();
    return { line, balance };
  });
  return { order, number, receivers, movements, lines: linesWithReceipts };
}

export type ReceiverPacket = ReturnType<typeof receiverPacket>;

export function inspectionTransfer(entry: ReceiptEntry) {
  if (entry.operation !== 'accept_receipt') return null;
  const number = entry.transfer_number;
  if (!number || !/^[A-Z][0-9]{5}$/.test(number))
    return { label: 'Transfer number unavailable', cell: 'Unavailable' };
  return { label: 'Transfer ' + number, cell: number };
}

export function debitStatus(entry: ReceiptEntry) {
  if (!entry.debit_number) return '';
  if (entry.responses?.length) {
    if (entry.unanswered_quantity == null) return 'Check supplier responses';
    return Big(entry.unanswered_quantity).gt(0)
      ? entry.unanswered_quantity + ' awaiting reply'
      : 'Responses recorded';
  }
  if (entry.credit?.resolution === 'credit_received') return 'Credit received';
  if (entry.replacement_open_quantity === '0') return 'Replacement complete';
  if (entry.credit?.resolution === 'replacement_agreement') return 'Replacement agreed';
  return 'Awaiting supplier response';
}

export function receiverArchive(packet: ReceiverPacket): ExcelWorkbook['sheets'] {
  const { order, receivers, movements } = packet;
  const boxes = receivers.flatMap(({ entry, unit }) =>
    reviewsOf(order, entry).flatMap(({ review, revision, actor, recorded_at }) =>
      review.kind === 'labels'
        ? review.boxes.map((box, index) => [
            order.po_number,
            entry.receiver_number,
            entry.packing_slip,
            revision,
            'B' + order.order_id + '-' + revision + '-' + (index + 1),
            box.area,
            excelDecimal(box.quantity),
            unit,
            review.recounted ? 'Yes' : 'No',
            actor,
            recorded_at,
          ])
        : [],
    ),
  );
  const responses = movements.flatMap(({ entry, unit }) =>
    (entry.responses ?? []).map((reply) => [
      order.po_number,
      entry.receiver_number,
      entry.debit_number ?? null,
      reply.revision,
      reply.resolution === 'replacement_agreement' ? 'No-charge replacement' : 'Credit received',
      reply.reference,
      excelDecimal(reply.stock_quantity),
      unit,
      reply.actor,
      reply.recorded_at,
    ]),
  );
  const portions = movements.flatMap(({ entry, unit }) =>
    (entry.replacement_deliveries ?? []).flatMap((link) =>
      (link.allocations ?? []).map((part) => [
        link.po_number,
        link.receiver_number,
        part.po_number,
        part.debit_number,
        part.reference,
        excelDecimal(part.stock_quantity),
        unit,
        part.allocation_revision ?? null,
      ]),
    ),
  );
  const reviews = movements.flatMap(({ entry, unit }) =>
    reviewsOf(order, entry).map((record) => [
      order.po_number,
      entry.receiver_number,
      entry.packing_slip,
      entry.posted_revision ?? null,
      entry.debit_number ?? null,
      record.revision,
      reviewSummary(record, unit),
      unit,
      record.related_revisions?.join(', ') ?? null,
      record.actor,
      record.recorded_at,
    ]),
  );
  const otherMovements = receivers.flatMap(({ entry, part }) =>
    reviewsOf(order, entry).flatMap((record) =>
      record.review.kind === 'count_review'
        ? (record.other_orders?.movements ?? []).map((item) => [
            order.po_number,
            entry.receiver_number,
            record.revision,
            part,
            item.po_number,
            item.receiver_number,
            item.posted_revision,
            item.debit_number ?? null,
            postedEventLabel(item.operation),
            item.area,
            item.received_date,
            excelDecimal(item.stock_quantity),
            item.stock_unit,
            movementConfidence(item),
          ])
        : [],
    ),
  );
  const replacements = movements.flatMap(({ entry, part, unit }) =>
    (entry.replacement_deliveries ?? []).map((link) => [
      order.po_number,
      entry.receiver_number,
      entry.debit_number ?? null,
      link.agreement_reference ?? entry.credit?.reference ?? null,
      part,
      unit,
      link.po_number,
      link.receiver_number,
      link.packing_slip,
      link.received_date,
      excelDecimal(link.stock_quantity),
      link.posted_revision,
      link.linked_by,
      link.linked_at,
      link.allocation_revision ?? null,
    ]),
  );
  const issued = new Map<string, { currency: string; amounts: ReceiptOrderAmounts }>();
  for (const { entry } of receivers) {
    if (entry.terms?.order_at_receipt) {
      issued.set(entry.terms.issued_revision, {
        currency: entry.terms.currency,
        amounts: entry.terms.order_at_receipt,
      });
    }
  }
  return [
    {
      name: 'Receivers',
      columns: [
        'PO',
        'Receiver',
        'Packing slip',
        'Received',
        'Received by',
        'Supplier ID',
        'Supplier',
        'Part',
        'Description',
        'Received qty',
        'Stock unit',
        'Destination',
        'Still in inspection',
        'Original unit cost',
        'Currency',
        'Order unit',
        'Stock per order unit',
        'Price basis',
        'Supplier reference',
        'Expected at receipt',
        'Issued PO revision',
        'Receipt revision',
        'Recorded at',
        'Evidence',
        'Discount %',
        'Tax %',
        'Receiver freight',
        'Approved extra',
        'Slip qty',
        'Count minus slip',
      ],
      rows: receivers.map(({ entry, part, unit, description, held }) => {
        const terms = entry.terms;
        return [
          order.po_number,
          entry.receiver_number,
          entry.packing_slip,
          entry.received_date,
          entry.actor,
          terms?.supplier_id ?? order.document.supplier_id,
          terms?.supplier_name ?? order.document.supplier_name,
          part,
          description,
          excelDecimal(entry.stock_quantity),
          unit,
          entry.area ?? 'Stores',
          excelDecimal(held),
          excelDecimal(terms?.price),
          terms?.currency ?? null,
          terms?.purchase_unit ?? null,
          excelDecimal(terms?.units_per_purchase),
          terms?.price_basis ?? null,
          terms?.reference ?? null,
          terms?.expected_date ?? null,
          terms?.issued_revision ?? null,
          entry.posted_revision ?? null,
          entry.recorded_at,
          terms ? 'Original PO terms' : 'Original terms unavailable',
          excelDecimal(terms?.discount_percent),
          excelDecimal(terms?.tax_percent),
          excelDecimal(entry.freight_charged),
          excelDecimal(entry.extra_freight),
          excelDecimal(entry.slip_quantity),
          entry.slip_quantity == null
            ? null
            : excelDecimal(Big(entry.stock_quantity).minus(entry.slip_quantity).toFixed()),
        ];
      }),
    },
    {
      name: 'Movements',
      columns: [
        'PO',
        'Receiver',
        'Packing slip',
        'Part',
        'Date',
        'Event',
        'Qty',
        'Stock unit',
        'Area',
        'Reason',
        'By',
        'Recorded at',
        'Revision',
        'Debit',
        'Supplier response',
        'Response reference',
        'Replacement order',
        'Replacement still due',
        'Inspection decision revision',
        'Cancelled drafts',
        'Stock transfer',
      ],
      rows: movements.map(({ entry, part, unit }) => [
        order.po_number,
        entry.receiver_number,
        entry.packing_slip,
        part,
        entry.received_date,
        eventLabel[entry.operation] ?? entry.operation,
        excelDecimal(entry.stock_quantity),
        unit,
        entry.area ?? 'Stores',
        entry.reason,
        entry.actor,
        entry.recorded_at,
        entry.posted_revision ?? null,
        entry.debit_number ?? null,
        debitStatus(entry),
        entry.credit?.reference ?? null,
        entry.replacement_order_id ?? null,
        excelDecimal(entry.replacement_open_quantity),
        entry.inspection_revision ?? null,
        [
          ...(entry.prior_replacement_order_ids ?? []),
          ...(entry.replacement_draft_cancelled && entry.replacement_order_id
            ? [entry.replacement_order_id]
            : []),
        ].join(', ') || null,
        inspectionTransfer(entry)?.cell ?? null,
      ]),
    },
    {
      name: 'PO at receipt',
      columns: ['PO', 'Issued PO revision', 'Currency', ...orderAmountColumns],
      rows: Array.from(issued, ([revision, { currency, amounts }]) => [
        order.po_number,
        revision,
        currency,
        ...orderAmountCells(amounts),
      ]),
    },
    ...(boxes.length
      ? [
          {
            name: 'Saved box labels',
            columns: [
              'PO',
              'Receiver',
              'Packing slip',
              'Saved revision',
              'Label reference',
              'Destination',
              'Qty',
              'Stock unit',
              'Recounted',
              'Saved by',
              'Saved at',
            ],
            rows: boxes,
          },
        ]
      : []),
    ...(responses.length
      ? [
          {
            name: 'Supplier responses',
            columns: [
              'PO',
              'Receiver',
              'Debit',
              'Revision',
              'Response',
              'Reference',
              'Qty',
              'Stock unit',
              'Recorded by',
              'Recorded at',
            ],
            rows: responses,
          },
        ]
      : []),
    ...(portions.length
      ? [
          {
            name: 'Delivery allocations',
            columns: [
              'Delivery PO',
              'Receiver',
              'Original PO',
              'Debit',
              'Agreement',
              'Assigned qty',
              'Stock unit',
              'Allocation revision',
            ],
            rows: Array.from(
              new Map(portions.map((part) => [JSON.stringify(part), part])).values(),
            ),
          },
        ]
      : []),
    ...(reviews.length
      ? [
          {
            name: 'Receiver reviews',
            columns: [
              'PO',
              'Receiver',
              'Packing slip',
              'Posted revision',
              'Debit',
              'Review revision',
              'Evidence',
              'Stock unit',
              'Intervening revisions',
              'Reviewed by',
              'Reviewed at',
            ],
            rows: reviews,
          },
        ]
      : []),
    ...(otherMovements.length
      ? [
          {
            name: 'Other PO movements',
            columns: [
              'Original PO',
              'Original Receiver',
              'Count review revision',
              'Part',
              'Other PO',
              'Other Receiver',
              'Posted revision',
              'Debit',
              'Movement',
              'Area',
              'Movement date',
              'Qty',
              'Stock unit',
              'Evidence',
            ],
            rows: otherMovements,
          },
        ]
      : []),
    ...(replacements.length
      ? [
          {
            name: 'Replacement deliveries',
            columns: [
              'Original PO',
              'Original Receiver',
              'Debit',
              'Agreement reference',
              'Part',
              'Stock unit',
              'Replacement PO',
              'Receiver',
              'Packing slip',
              'Received',
              'Accepted qty',
              'Receipt revision',
              'Linked by',
              'Linked at',
              'Allocation revision',
            ],
            rows: replacements,
          },
        ]
      : []),
  ];
}

export function receiverWorkbook(packet: ReceiverPacket): ExcelWorkbook {
  const { order, number, lines } = packet;
  const cancelled = order.status === 'cancelled';
  const [receivers, movements, amounts, ...replacements] = receiverArchive(packet);
  return {
    name: 'Receiver ' + (number || 'history') + ' - PO ' + order.po_number,
    sheets: [
      receivers,
      movements,
      {
        name: 'PO balances',
        columns: [
          'PO',
          'Part',
          'Ordered',
          'Usable',
          'In inspection',
          'Returned',
          'Open',
          'Cancelled',
          'Stock unit',
          'Expected',
          'Balance scope',
        ],
        rows: lines.map(({ line, balance }) => [
          order.po_number,
          line.part_number,
          excelDecimal(line.stock_quantity),
          excelDecimal(balance.usable_quantity),
          excelDecimal(balance.held_quantity),
          excelDecimal(balance.rejected_quantity),
          cancelled ? null : excelDecimal(balance.open_quantity),
          cancelled ? excelDecimal(balance.open_quantity) : null,
          line.stock_unit,
          line.expected_date,
          'All receivers on this PO line',
        ]),
      },
      {
        name: 'Selection',
        columns: ['Field', 'Value'],
        rows: [
          ['PO', order.po_number],
          ['Saved revision', order.revision],
          ['Status', statusLabel[order.status]],
          ['Receiver', number || 'All receivers'],
          ['Source', 'pc/MRP practice copy'],
          ['Received quantities', 'The Receivers sheet records physical arrivals only.'],
          [
            'Movements',
            'Inspection releases and returns are movements of previously received stock. Corrections reverse a count.',
          ],
          ['PO balances', 'Saved order balances include all receivers for each displayed part.'],
          [
            'PO at receipt',
            'Whole order amounts at each issued revision. Never sum revisions or allocate these amounts to individual receipts.',
          ],
        ],
      },
      amounts,
      ...replacements,
    ],
  };
}
