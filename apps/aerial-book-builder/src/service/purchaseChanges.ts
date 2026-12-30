import type { PurchaseDocument, PurchaseOrderLine } from './generated/types.gen';
import { displayDate, money } from './purchaseProjection';
import { specText } from './quoteReview';

type Change = { field: string; previous: string; proposed: string };

function labels(line: PurchaseOrderLine) {
  const { offer } = line;
  const quotedCharge = (value?: string | null) =>
    value == null ? 'Unconfirmed' : money(value, offer.currency);
  return {
    Part: line.part_number,
    Description: line.description,
    'Supplier item': line.catalog?.vendor_part_number,
    'Supplier reply':
      'RFQ ' +
      line.request_id +
      ' · ' +
      line.offer.revision +
      (line.offer.reference ? ' · ' + line.offer.reference : ''),
    Specification: specText(offer.specification),
    'Quoted terms': offer.payment_terms,
    'Quoted minimum': offer.minimum_units ? offer.minimum_units + ' ' + line.purchase_unit : null,
    'Price valid through': displayDate(offer.valid_until),
    'Quoted arrival': displayDate(offer.arrival_date),
    'Quoted lead time': offer.lead_days == null ? null : offer.lead_days + ' days',
    'Quoted freight': quotedCharge(offer.freight),
    'Quoted setup': quotedCharge(offer.lot_charge),
    Order: line.purchase_quantity + ' ' + line.purchase_unit,
    Pack: line.units_per_purchase + ' ' + line.stock_unit,
    Stock: line.stock_quantity + ' ' + line.stock_unit,
    'Price basis': offer.price_basis === 'pack' ? 'Per pack' : 'Per stock unit',
    Price: money(line.offer.price, line.offer.currency),
    Discount: percent(line.offer.discount_percent),
    Tax: percent(line.offer.tax_percent),
    Requested: displayDate(line.expected_date),
    Merchandise: money(line.amount, line.offer.currency),
  };
}
function percent(value?: string | null) {
  return value == null ? 'Unconfirmed' : value + '%';
}
function header(doc: PurchaseDocument) {
  const amount = (value?: string | null) =>
    value == null ? 'Unconfirmed' : money(value, doc.currency);
  return {
    Supplier: doc.supplier_name + ' · ' + doc.supplier_id,
    'Payment terms': doc.terms,
    'Ship to': doc.ship_to,
    'Requested delivery': displayDate(doc.delivery_date),
    Reference: doc.reference,
    'Related document': doc.related_document,
    'Supplier instructions': doc.notes,
    Merchandise: amount(doc.total),
    Freight: amount(doc.freight),
    Setup: amount(doc.lot_charge),
    Tax: amount(doc.tax),
    'Delivered total': amount(doc.delivered_total),
  };
}
function summary(line: PurchaseOrderLine) {
  return (
    line.purchase_quantity +
    ' ' +
    line.purchase_unit +
    ' · ' +
    money(line.amount, line.offer.currency) +
    ' · ' +
    displayDate(line.expected_date)
  );
}
export function proposalChanges(before: PurchaseDocument, after: PurchaseDocument) {
  const changes: Change[] = [];
  function compare<T extends Record<string, string | null | undefined>>(a: T, b: T, prefix = '') {
    for (const key of Object.keys(a)) {
      const previous = a[key] || '—';
      const proposed = b[key] || '—';
      if (previous !== proposed) changes.push({ field: prefix + key, previous, proposed });
    }
  }
  compare(header(before), header(after));
  const unmatched = new Map(after.lines.map((line) => [line.line_id, line]));
  for (const line of before.lines) {
    const next = unmatched.get(line.line_id);
    if (!next) {
      changes.push({
        field: line.part_number + ' · Removed',
        previous: summary(line),
        proposed: '—',
      });
    } else {
      compare(labels(line), labels(next), line.part_number + ' · ');
      unmatched.delete(line.line_id);
    }
  }
  for (const line of unmatched.values()) {
    changes.push({ field: line.part_number + ' · Added', previous: '—', proposed: summary(line) });
  }
  return changes;
}
