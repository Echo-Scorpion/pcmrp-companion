import type {
  BuyerReportPage,
  PurchaseActivity,
  PurchaseOrder,
  ReceiptEntry,
} from '../../src/service/generated/types.gen';

const recordedAt = '2026-12-14T14:03:00Z';
const lineId = '4a811111-1111-4222-8333-111111111111';
const stock = { stock_unit: 'EA', purchase_unit: 'box', units_per_purchase: '5' };
const revisedTerms = {
  total: '87.00',
  freight: '12.00',
  freight_review: false,
  lot_charge: '0',
  tax: '4.35',
  delivered_total: '103.35',
  related_document: '002199',
};
const original = {
  ...stock,
  issued_revision: '4',
  supplier_id: '002',
  supplier_name: 'North Supply',
  part_number: '000071',
  description: 'Zinc plate',
  price: '18.25',
  currency: 'USD',
  price_basis: 'pack' as const,
  reference: '00054',
  expected_date: '2026-12-12',
  discount_percent: '0',
  tax_percent: '5',
  order_at_receipt: {
    ...revisedTerms,
    total: '73.00',
    freight: '10.50',
    tax: '3.65',
    delivered_total: '87.15',
  },
};
const common = {
  line_id: lineId,
  packing_slip: '00081',
  receiver_number: '000117',
  recorded_at: recordedAt,
  received_date: '2026-12-12',
  actor: 'A. Receiver',
  reason: '',
};

export function recordedOrder(): PurchaseOrder {
  const receipts: ReceiptEntry[] = [
    {
      ...common,
      posted_revision: '6',
      operation: 'receive_po',
      area: 'Hold',
      stock_quantity: '10',
      terms: original,
    },
    {
      ...common,
      posted_revision: '8',
      operation: 'accept_receipt',
      transfer_number: 'T00054',
      area: 'Stores',
      stock_quantity: '5',
      actor: 'A. Inspector',
    },
    {
      ...common,
      posted_revision: '10',
      operation: 'reject_receipt',
      area: 'Return',
      stock_quantity: '2',
      debit_number: '000984',
      reason: 'Coating damage',
      credit: { resolution: 'credit_received', reference: 'CN-005' },
      replacement_order_id: '00044',
    },
    {
      ...common,
      posted_revision: '12',
      operation: 'correct_receipt',
      area: 'Hold',
      stock_quantity: '1',
      reason: 'Count adjustment',
    },
    {
      ...common,
      posted_revision: '16',
      operation: 'receive_po',
      area: 'Stores',
      stock_quantity: '5',
      receiver_number: '000119',
      packing_slip: 'S-091',
      terms: {
        ...original,
        issued_revision: '14',
        price: '21.75',
        reference: '00057',
        order_at_receipt: revisedTerms,
      },
    },
  ];
  return {
    order_id: '93',
    po_number: '002071',
    issued_revision: '14',
    revision: '16',
    status: 'partial',
    pending_operation: null,
    document: {
      supplier_id: original.supplier_id,
      supplier_name: original.supplier_name,
      terms: 'Net 30',
      currency: 'USD',
      ...revisedTerms,
      copy_of: null,
      lines: [
        {
          ...stock,
          line_id: lineId,
          part_number: original.part_number,
          description: original.description,
          request_id: '00002',
          expected_date: original.expected_date,
          purchase_quantity: '4',
          stock_quantity: '20',
          requested_quantity: '19',
          amount: '87.00',
          offer: {
            revision: '2',
            part_number: original.part_number,
            supplier_id: original.supplier_id,
            price: '21.75',
            currency: 'USD',
            price_basis: 'pack',
            units_per_pack: '5',
            reference: '00057',
            order_units: '4',
            recorded_at: recordedAt,
            quoted_total: '87.00',
            discount_percent: '0',
            tax_percent: '5',
            freight: '12.00',
            lot_charge: '0',
          },
        },
      ],
    },
    balances: [
      {
        line_id: lineId,
        usable_quantity: '10',
        held_quantity: '2',
        rejected_quantity: '2',
        open_quantity: '6',
        holds: [
          {
            packing_slip: common.packing_slip,
            received_date: common.received_date,
            receiver_number: common.receiver_number,
            quantity: '2',
          },
        ],
      },
    ],
    receipts,
    history: [
      {
        actor: common.actor,
        status: 'partial',
        action: 'receive_po',
        reason: '',
        revision: '16',
        recorded_at: recordedAt,
      },
    ],
  };
}

/** Two boxes of five. The entire delivery is still in inspection. */
export function inspectionOrder(): PurchaseOrder {
  const order = recordedOrder();
  const [arrival] = order.receipts;
  const [line] = order.document.lines;
  const amount = '36.50';
  const charges = { total: amount, freight: '0', tax: '0', delivered_total: amount };
  order.document = {
    ...order.document,
    ...charges,
    lines: [
      {
        ...line,
        amount,
        requested_quantity: '10',
        purchase_quantity: '2',
        stock_quantity: '10',
        offer: {
          ...line.offer,
          price: original.price,
          reference: original.reference,
          order_units: '2',
          quoted_total: amount,
          tax_percent: '0',
          freight: '0',
        },
      },
    ],
  };
  order.issued_revision = '4';
  order.revision = '6';
  order.history = [{ ...order.history[0], revision: '6' }];
  order.receipts = [
    { ...arrival, terms: { ...original, tax_percent: '0', order_at_receipt: charges } },
  ];
  order.balances = [
    {
      line_id: lineId,
      usable_quantity: '0',
      held_quantity: '10',
      rejected_quantity: '0',
      open_quantity: '0',
      holds: [{ ...order.balances[0].holds[0], quantity: '10' }],
    },
  ];
  return order;
}

export function activityLine(index: number): PurchaseActivity {
  const num = String(index).padStart(6, '0');
  const partial = index % 2 === 0;
  return {
    po_number: num,
    item_number: '01',
    supplier_id: '002',
    supplier_name: 'North Supply',
    part_number: 'PL-' + num,
    order_date: '2026-12-01',
    last_receipt: partial ? '2026-12-11' : null,
    due_date: partial ? '2026-12-12' : null,
    late: partial,
    status: partial ? 'partial' : 'open',
    ordered: '3',
    received: partial ? '2' : '0',
    unit: 'box',
    stock_open: partial ? '5' : '15',
    stock_unit: 'EA',
    cost: '18.25',
    currency: null,
    alternate_currency: 'CAD',
    terms: 'Net 30',
  };
}

export function activityPage(count: number, offset = 0, limit = 100): BuyerReportPage {
  const half = Math.floor(count / 2);
  return {
    captured: true,
    items: Array.from({ length: Math.max(0, Math.min(limit, count - offset)) }, (_, i) =>
      activityLine(offset + i + 1),
    ),
    total: count,
    open_count: count,
    history_count: count,
    partial_count: half,
    late_count: half,
    undated_count: count - half,
    excluded_count: 0,
  };
}
