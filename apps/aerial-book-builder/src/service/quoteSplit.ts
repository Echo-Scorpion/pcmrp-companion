import Big from 'big.js';
import type { QuoteLine, QuoteReply } from './generated/types.gen';
import type { DraftInput } from './purchaseClient';
import { currentReply, lineDelivery, offerUnits, prices } from './purchaseProjection';
import type { compareQuoteLine } from './quoteComparison';
import { specText } from './quoteReview';
import { supplierKey } from './quoteGroups';
import { charge } from './quoteTerms';
import { quoteDecimal } from './supplierQuoteSeed';

type Bid = ReturnType<typeof compareQuoteLine>['bids'][number];
export type SplitBid = Bid & { reply: QuoteReply };
export type Share = { bid: SplitBid; quantity: string; freight: string };

export function splitBids(bids: Bid[]): SplitBid[] {
  return bids.filter(
    (bid): bid is SplitBid =>
      !!bid.reply && !bid.reply.award_block && bid.comparable && currentReply(bid.reply),
  );
}

export function bidKey(bid: SplitBid) {
  return JSON.stringify([bid.requestId, bid.supplier.supplier_id, bid.reply.revision]);
}

function reprice(share: Share) {
  const offer = share.bid.reply;
  const quantity = quoteDecimal(share.quantity, true);
  if (!quantity) return null;
  const units = offerUnits(offer, quantity);
  const price = prices({ offer, units_per_purchase: offer.units_per_pack }, units);
  if (!price) return null;
  const freight = charge(share.freight);
  const shipment = lineDelivery({ ...offer, quoted_total: price.amount, freight }, 1);
  return {
    quantity,
    units,
    stock: price.stock,
    excess: Big(price.stock).minus(quantity).toFixed(),
    amount: price.amount,
    freight,
    delivered: shipment.total?.toFixed() ?? null,
  };
}

export function splitPreview(line: QuoteLine, a: Share, b: Share) {
  const first = reprice(a),
    second = reprice(b);
  const remainder = Big(line.quantity)
    .minus(first?.quantity ?? '0')
    .minus(second?.quantity ?? '0')
    .toFixed();
  const left = a.bid,
    right = b.bid;
  const distinct = supplierKey(left.supplier) !== supplierKey(right.supplier);
  const matches = specText(left.reply.specification) === specText(right.reply.specification);
  let input: DraftInput | undefined;
  if (
    first &&
    second &&
    first.freight != null &&
    second.freight != null &&
    remainder === '0' &&
    distinct &&
    matches &&
    [left, right].every(
      (bid) =>
        bid.comparable &&
        currentReply(bid.reply) &&
        bid.line.part_number === line.part_number &&
        bid.line.stock_unit === line.stock_unit &&
        Big(bid.line.quantity).eq(line.quantity),
    )
  ) {
    input = {
      supplier_id: left.supplier.supplier_id,
      freight_override: first.freight,
      lines: [
        {
          request_id: left.requestId,
          part_number: line.part_number,
          reply_revision: left.reply.revision,
        },
      ],
      split_award: {
        first_quantity: first.quantity,
        second_quantity: second.quantity,
        second_request_id: right.requestId,
        second_supplier_id: right.supplier.supplier_id,
        second_reply_revision: right.reply.revision,
        second_freight: second.freight,
      },
    };
  }
  return { first, second, remainder, distinct, matches, input };
}
