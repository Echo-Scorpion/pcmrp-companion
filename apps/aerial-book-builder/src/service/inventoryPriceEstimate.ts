import Big from 'big.js';
import type { SupplierOption, SupplierTerms } from './purchasingSupplierLookup';
import { quoteDecimal } from './supplierQuoteSeed';

type Units = Pick<
  SupplierTerms,
  'stock_unit' | 'purchase_unit' | 'stock_per_purchase_unit' | 'pack_size_stock' | 'stale'
>;
type Vendor = Pick<SupplierOption, 'selectable' | 'review_reason' | 'price_breaks'>;

function decimal(value: string | null): value is string {
  return typeof value === 'string' && /^\d{1,24}(?:\.\d{1,12})?$/.test(value);
}

/** Compare one catalog in its recorded currency. The result never seeds a quote or changes Planning. */
export function estimateCatalogPrice(input: string, units: Units, option: Vendor) {
  const quantity = quoteDecimal(input, true);
  if (
    !quantity ||
    !units.stock_unit?.trim() ||
    !units.purchase_unit?.trim() ||
    units.stale ||
    !option.selectable ||
    option.review_reason ||
    !option.price_breaks.length ||
    !decimal(units.stock_per_purchase_unit)
  )
    return null;
  const requested = Big(quantity);
  const ratio = Big(units.stock_per_purchase_unit);
  if (
    !ratio.gt(0) ||
    (units.pack_size_stock !== null &&
      (!decimal(units.pack_size_stock) || !ratio.eq(units.pack_size_stock)))
  )
    return null;
  let previous = Big(-1);
  for (const tier of option.price_breaks) {
    if (
      !decimal(tier.minimum_purchase) ||
      !decimal(tier.minimum_stock) ||
      !decimal(tier.price_per_stock_unit) ||
      !Big(tier.price_per_stock_unit).gt(0) ||
      !Big(tier.minimum_purchase).times(ratio).eq(tier.minimum_stock) ||
      !previous.lt(tier.minimum_stock)
    )
      return null;
    previous = Big(tier.minimum_stock);
  }
  // A feet-to-yards conversion alone is not a pack. Use only the explicit package projection.
  const remainder = requested.mod(ratio);
  const packs = units.pack_size_stock
    ? requested
        .minus(remainder)
        .div(ratio)
        .plus(remainder.eq(0) ? 0 : 1)
    : null;
  const ordered = packs ? packs.times(ratio) : requested;
  const index = option.price_breaks.findIndex(
    (tier) => tier.minimum_stock && ordered.lt(tier.minimum_stock),
  );
  const next = option.price_breaks[index];
  const current = option.price_breaks[(index < 0 ? option.price_breaks.length : index) - 1];
  return {
    ordered: ordered.toFixed(),
    packs: packs?.toFixed() ?? null,
    surplus: ordered.minus(requested).toFixed(),
    price: current?.price_per_stock_unit ?? null,
    subtotal: current ? ordered.times(current.price_per_stock_unit).toFixed() : null,
    threshold: current?.minimum_purchase ?? null,
    next: next?.minimum_purchase ?? null,
    nextStock: next?.minimum_stock ?? null,
  };
}
