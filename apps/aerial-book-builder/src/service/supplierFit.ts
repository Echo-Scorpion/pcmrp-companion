import Big from 'big.js';
import { day } from './deliveryEvidence';
import type {
  InventoryRow,
  QuoteReply,
  QuoteSupplier,
  RequestedQuoteLine,
} from './generated/types.gen';
import type { SupplierOption, SupplierTerms } from './purchasingSupplierLookup';

type Fit = { match: false; reason: string } | { match: true; threshold: string };

// Older services omit these fields. The quote service returns only active
// events and already supersedes a decline when a supplier sends a new reply.
type Offer = QuoteReply & { award_block?: string | null };
type OfferActivity = {
  part_number: string;
  supplier_id: string;
  kind: 'decline' | 'counter';
  reply_revision: string | null;
};

export function activeOffer(
  request: { suppliers: QuoteSupplier[]; replies: Offer[]; activities?: OfferActivity[] },
  part: string,
  id: string,
): { reply?: Offer; message?: string } {
  const matches = (row: { part_number: string; supplier_id: string }) =>
    row.part_number === part && row.supplier_id === id;
  const invited = request.suppliers.filter((s) => s.supplier_id === id);
  const replies = request.replies.filter(matches);
  const events = (request.activities ?? []).filter(matches);
  if (!invited.length && !replies.length && !events.length)
    return { message: 'Outside this request' };
  if (invited.length !== 1 || events.length > 1 || replies.length > 1)
    return { message: 'Check the supplier and reply.' };
  const [event] = events;
  if (event?.kind === 'decline') return { message: 'Supplier declined' };
  const [reply] = replies;
  if (event) {
    if (event.kind !== 'counter' || !reply || event.reply_revision !== reply.revision)
      return { message: 'Check the supplier and reply.' };
    if (!reply.award_block)
      return { reply, message: 'Counteroffer pending · confirm revised terms.' };
  }
  return reply ? { reply } : { message: 'Awaiting reply' };
}

function amount(value: string | null) {
  return value && /^\d{1,30}(?:\.\d{1,30})?$/.test(value) ? new Big(value) : null;
}

function review(reason: string) {
  return { match: false as const, reason };
}

function plannedPack(
  row: InventoryRow | undefined,
  terms: SupplierTerms,
  option: SupplierOption,
  changed = false,
) {
  if (!option.selectable || option.review_reason)
    return review(option.review_reason || 'Supplier record needs review.');
  if (terms.stale || terms.status !== 'available') return review('Refresh the supplier catalog.');
  if (changed) return review('Saved terms changed. Check the new terms before choosing again.');
  const sizing = row?.purchase_sizing;
  if (
    !row ||
    row.partno.trim().toUpperCase() !== terms.partno ||
    !row.to_make ||
    sizing?.status !== 'sized'
  )
    return review('No sized purchase to compare with these terms.');
  const ratio = amount(terms.stock_per_purchase_unit);
  const qty = sizing.purchase_quantity;
  if (
    !ratio?.gt(0) ||
    !qty ||
    !Number.isFinite(qty) ||
    qty <= 0 ||
    !sizing.stock_unit ||
    sizing.stock_unit !== terms.stock_unit ||
    !sizing.purchase_unit ||
    sizing.purchase_unit !== terms.purchase_unit ||
    !sizing.stock_per_purchase_unit ||
    !ratio.eq(sizing.stock_per_purchase_unit) ||
    (terms.pack_size_stock !== null && !amount(terms.pack_size_stock)?.eq(ratio)) ||
    !sizing.rounded_stock_quantity ||
    !ratio.times(qty).eq(sizing.rounded_stock_quantity) ||
    ratio.times(qty).lt(row.to_make)
  )
    return review('Check the purchase unit and pack conversion against the plan.');
  return { match: true as const, qty, ratio, stock: sizing.rounded_stock_quantity };
}

// Use the reply's own order units. A price threshold in PARTVEND cannot
// establish a minimum order quantity, and a different pack needs checking.
export function quotedMinimum(
  row: InventoryRow,
  terms: SupplierTerms,
  option: SupplierOption,
  line: RequestedQuoteLine,
  reply: Offer,
  planDay: string,
  changed = false,
): string {
  if (
    line.part_number !== terms.partno ||
    reply.part_number !== terms.partno ||
    line.stock_unit !== terms.stock_unit ||
    reply.supplier_id !== option.supplier_id
  )
    return 'Check the part, stock unit and supplier identity.';
  if (reply.award_block === 'specification') return 'Specification changed · award blocked.';
  if (reply.award_block) return 'Award blocked · check the reply.';
  if (reply.valid_until != null) {
    if (!day(reply.valid_until) || !day(planDay)) return 'Check the expiry date.';
    if (reply.valid_until < planDay) return 'Expired before this plan.';
  }
  const planned = plannedPack(row, terms, option, changed);
  if (!planned.match) return planned.reason;
  const pack = reply.price_basis === 'pack';
  const quantity = pack ? planned.qty : planned.stock;
  if (
    (!pack && reply.price_basis !== 'unit') ||
    !amount(reply.units_per_pack)?.eq(pack ? planned.ratio : 1) ||
    (pack && !Number.isInteger(quantity))
  )
    return 'Check the quoted pack conversion.';
  if (reply.minimum_units == null) return 'No minimum recorded.';
  const minimum = amount(reply.minimum_units);
  if (!minimum?.gt(0)) return 'Check the quoted minimum.';
  return minimum.gt(quantity) ? 'Below minimum' : 'Meets minimum';
}

// Compare against the already sized purchase, without qualifying a supplier
// for an order or changing the inventory requirement.
export function supplierFit(
  row: InventoryRow | undefined,
  terms: SupplierTerms,
  option: SupplierOption,
  changed = false,
): Fit {
  const planned = plannedPack(row, terms, option, changed);
  if (!planned.match) return planned;
  const { ratio, qty } = planned;
  if (!option.price_breaks.length) return review('No verified price for this quantity.');
  let previous = new Big(-1);
  let threshold: string | undefined;
  for (const price of option.price_breaks) {
    const minimum = amount(price.minimum_purchase);
    if (
      !minimum?.gt(previous) ||
      !amount(price.minimum_stock)?.eq(minimum.times(ratio)) ||
      !amount(price.price_per_stock_unit)?.gt(0)
    )
      return review('Check the price breaks and stock conversion.');
    previous = minimum;
    if (minimum.lte(qty)) threshold = price.minimum_purchase;
  }
  return threshold === undefined
    ? review(
        `Catalog pricing starts at ${option.price_breaks[0].minimum_purchase} ${terms.purchase_unit}.`,
      )
    : { match: true, threshold };
}
