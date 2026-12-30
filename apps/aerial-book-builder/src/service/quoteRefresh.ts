import Big from 'big.js';
import type { PurchaseDocument, QuoteDetail } from './generated/types.gen';
import {
  currentReply,
  lineDelivery,
  offerUnits,
  prices,
  type EditableLine,
} from './purchaseProjection';
import { specText } from './quoteReview';

export type ReviewedSplitReply = {
  line: EditableLine;
  terms: string;
  amount: string;
  freight: string;
  delivered: string | null;
};

/** A split draft can replace its quote evidence, never its supplier, RFQ or awarded quantities. */
export function reviewSplitReply(
  document: PurchaseDocument,
  line: EditableLine,
  terms: string,
  freight: string | null | undefined,
  request: QuoteDetail,
): ReviewedSplitReply | { problem: string } {
  const original = document.lines[0];
  const share = original.split_award;
  const part = request.lines.find((item) => item.part_number === original.part_number);
  const supplier = request.suppliers.find((item) => item.supplier_id === document.supplier_id);
  if (
    !share ||
    line.request_id !== original.request_id ||
    line.part_number !== original.part_number ||
    line.offer.supplier_id !== document.supplier_id ||
    request.request_id !== original.request_id ||
    supplier?.name !== document.supplier_name ||
    !part ||
    part.stock_unit !== original.stock_unit ||
    !Big(part.quantity).eq(original.requested_quantity)
  )
    return { problem: 'The supplier or requirement changed. Review the original RFQ.' };
  const offer = request.replies.find(
    (item) => item.supplier_id === document.supplier_id && item.part_number === part.part_number,
  );
  if (!offer)
    return { problem: 'No current price is available. Record a supplier reply on this RFQ.' };
  if (offer.award_block || specText(offer.specification) !== specText(original.offer.specification))
    return {
      problem: 'Request a reply to the same specification and revision as the split award.',
    };
  if (!currentReply(offer))
    return { problem: 'This price has expired. Request a current reply from this supplier.' };
  if (BigInt(offer.revision) <= BigInt(line.offer.revision))
    return { problem: 'There is no newer reply for this supplier and part.' };
  if (offer.currency !== document.currency)
    return { problem: 'Request a price in the original currency, ' + document.currency + '.' };

  // order_units and quoted_total describe the full RFQ, including the other supplier’s share.
  const units = offerUnits(offer, share.stock_share);
  const price = prices({ offer, units_per_purchase: offer.units_per_pack }, units);
  if (
    !price ||
    line.purchase_unit !== original.purchase_unit ||
    offer.price_basis !== original.offer.price_basis ||
    !Big(offer.units_per_pack).eq(original.units_per_purchase) ||
    !Big(units).eq(original.purchase_quantity) ||
    !Big(price.stock).eq(original.stock_quantity)
  )
    return {
      problem:
        'The pack size or minimum changes this order. Request a price for the existing quantity and units.',
    };
  if (freight == null)
    return {
      problem: 'Confirm freight for this shipment on the draft, then check the reply again.',
    };
  const delivery = lineDelivery({ ...offer, quoted_total: price.amount, freight }, 1);
  const withdrawn =
    terms.trim() === original.offer.payment_terms || terms.trim() === line.offer.payment_terms;
  return {
    line: { ...line, offer, catalog: undefined },
    terms: offer.payment_terms ?? (withdrawn ? '' : terms),
    amount: price.amount,
    freight,
    delivered: delivery.total?.toFixed() ?? null,
  };
}
