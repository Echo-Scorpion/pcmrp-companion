import type { PurchaseOrder, QuoteDetail, QuoteReply } from '../../src/service/generated/types.gen';

export function splitReplyFixture() {
  const offer: QuoteReply = {
    supplier_id: 'B',
    part_number: '007',
    revision: '1',
    recorded_at: '2026-12-16T09:00:00Z',
    price: '12',
    price_basis: 'unit',
    units_per_pack: '1',
    currency: 'USD',
    order_units: '10',
    quoted_total: '120',
    payment_terms: 'Net 30',
    tax_percent: '0',
    discount_percent: '0',
    lot_charge: '0',
    freight: '17',
  };
  const line = {
    request_id: '24',
    line_id: '01234567-1111-4222-8333-111111111111',
    description: 'Bracket',
    part_number: '007',
    stock_unit: 'EA',
    purchase_unit: 'EA',
    units_per_purchase: '1',
    requested_quantity: '10',
    purchase_quantity: '4',
    stock_quantity: '4',
    expected_date: '2031-05-14',
    split_award: { allocation_id: '11111111-1111-4111-8111-111111111111', stock_share: '4' },
    amount: '48',
    offer,
  };
  const order: PurchaseOrder = {
    order_id: '201',
    revision: '1',
    status: 'draft',
    po_number: null,
    issued_revision: null,
    pending_operation: null,
    receipts: [],
    history: [],
    balances: [],
    document: {
      supplier_id: 'B',
      supplier_name: 'Second Supply',
      currency: 'USD',
      terms: 'Net 30',
      total: '48',
      freight_override: '5',
      freight: '5',
      copy_of: null,
      lines: [line],
    },
  };
  const revised: QuoteReply = {
    ...offer,
    revision: '2',
    price: '10',
    quoted_total: '90',
    payment_terms: 'Net 15',
    tax_percent: '5',
    discount_percent: '10',
    reference: 'B-02',
    lead_days: 2,
  };
  const request: QuoteDetail = {
    request_id: '24',
    created_at: offer.recorded_at,
    lines: [{ part_number: '007', description: 'Bracket', stock_unit: 'EA', quantity: '10' }],
    suppliers: [
      { supplier_id: 'A', name: 'First Supply' },
      { supplier_id: 'B', name: 'Second Supply' },
    ],
    replies: [{ ...offer, supplier_id: 'A', reference: 'PRIVATE-A' }, revised],
    supplier_totals: [],
  };
  return { offer, line, order, revised, request };
}
