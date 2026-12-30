import Big from 'big.js';
import type { QuoteDetail, QuoteLine, QuoteReply } from './generated/types.gen';
import { bestReply, currentReply, lineDelivery } from './purchaseProjection';
import { coverage, specText } from './quoteReview';
import { quoteSupplierLabel } from './supplierQuoteSeed';

function sameSchedule(left: QuoteLine, right: QuoteLine) {
  const dates = new Map((left.needs ?? []).map((n) => [n.need_by, n.quantity]));
  return (
    dates.size === (right.needs?.length ?? 0) &&
    (right.needs ?? []).every((need) => {
      const quantity = dates.get(need.need_by);
      return quantity !== undefined && Big(quantity).eq(need.quantity);
    })
  );
}

function bidAmounts(line: QuoteLine, reply: QuoteReply, lineCount: number) {
  // The saved purchase count already includes whole packs and supplier minimums.
  const stock = Big(reply.order_units).times(reply.units_per_pack);
  const delivery = lineDelivery(reply, lineCount);
  return {
    stock: stock.toFixed(),
    excess: stock.minus(line.quantity).toFixed(),
    delivered: delivery.total?.toFixed() ?? null,
    review: delivery.review,
  };
}

export function bidsFor(request: QuoteDetail, part: QuoteLine, asOf?: string) {
  return [request, ...(request.comparisons ?? [])].flatMap((source) => {
    const line = source.lines.find((entry) => entry.part_number === part.part_number);
    if (!line) return [];
    const lineCount = 'line_count' in source ? source.line_count : source.lines.length;
    const comparable =
      line.stock_unit === part.stock_unit &&
      Big(line.quantity).eq(part.quantity) &&
      sameSchedule(line, part) &&
      specText(line.specification) === specText(part.specification);
    return source.suppliers.map((supplier) => {
      const reply = source.replies.find(
        (r) => r.part_number === part.part_number && r.supplier_id === supplier.supplier_id,
      );
      return {
        supplier,
        requestId: source.request_id,
        lineCount,
        line,
        comparable,
        local: source === request,
        reply,
        activity: source.activities?.find(
          (a) => a.part_number === part.part_number && a.supplier_id === supplier.supplier_id,
        ),
        coverage: reply && comparable ? coverage(part, reply, asOf) : null,
        amounts: reply && !reply.award_block ? bidAmounts(line, reply, lineCount) : null,
      };
    });
  });
}

export function compareQuoteLine(request: QuoteDetail, part: QuoteLine, asOf?: string) {
  const rows = bidsFor(request, part, asOf);
  const vendors = rows.map((row) => row.supplier);
  const bids = rows.map((row) => ({ ...row, label: quoteSupplierLabel(row.supplier, vendors) }));
  const sizes = new Map<QuoteReply, number>();
  const eligible = rows.filter(({ reply }) => reply && currentReply(reply, asOf));
  const prices = eligible.flatMap(({ reply, lineCount }) => {
    if (!reply) return [];
    sizes.set(reply, lineCount);
    return [reply];
  });
  // Freight and setup belong to the RFQ they came from, including lines that
  // are private to that vendor. Never rank different quantities or currencies.
  const lowest = eligible.every(
    (row) =>
      row.comparable &&
      row.reply?.currency === prices[0]?.currency &&
      specText(row.reply?.specification) === specText(prices[0]?.specification),
  )
    ? prices.find((reply) => bestReply(reply, prices, asOf, (item) => sizes.get(item)!))
    : undefined;
  return { bids, lowest };
}
