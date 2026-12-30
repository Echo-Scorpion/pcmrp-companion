import type { CatalogReference } from './generated/types.gen';

type Props = {
  catalog?: CatalogReference | null;
  stockUnit: string;
  agreement?: boolean;
  changed?: boolean;
};

/** Internal comparison only. The supplier copy uses the issued RFQ price. */
export function CatalogPrice({ catalog, stockUnit, agreement, changed }: Props) {
  const tier = catalog?.price_tier;
  if (!tier || !catalog?.purchase_unit) return null;
  if (changed && !agreement) return <small>Save to check the catalog price break</small>;
  const currency = catalog.currency || 'pc/MRP base currency';
  const source = agreement ? 'Agreement catalog' : 'Catalog';
  const min = tier.minimum_purchase;
  const unit = catalog.purchase_unit === 'pack' && min !== '1' ? 'packs' : catalog.purchase_unit;
  const from = /[1-9]/u.test(min) ? 'From ' + min + ' ' + unit : 'Base price';
  return (
    <small className="po-catalog-price">
      <span>
        {source} · {tier.price_per_stock_unit} / {stockUnit}
      </span>
      <span>
        {from} · {currency}
      </span>
      {catalog.price_date && <span>Price dated {catalog.price_date}</span>}
    </small>
  );
}
