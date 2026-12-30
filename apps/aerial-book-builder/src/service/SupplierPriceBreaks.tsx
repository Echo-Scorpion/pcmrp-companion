import type { SupplierOption, SupplierTerms } from './purchasingSupplierLookup';

export function SupplierPriceBreaks({
  option,
  terms,
}: {
  option: SupplierOption;
  terms: SupplierTerms;
}) {
  const { stock_unit: unit, purchase_unit: purchase } = terms;
  const originalBreaks = option.price_breaks.some((price) => price.minimum_stock == null);
  return option.price_breaks.length ? (
    <>
      <table aria-label="Supplier price breaks">
        <thead>
          <tr>
            <th scope="col">{originalBreaks ? 'From purchase quantity' : 'From stock quantity'}</th>
            <th scope="col">Price per {unit ?? 'stock unit'}</th>
          </tr>
        </thead>
        <tbody>
          {option.price_breaks.map((price) => (
            <tr key={price.minimum_purchase}>
              <th scope="row">
                {originalBreaks
                  ? `${price.minimum_purchase} ${purchase ?? 'purchase units'}`
                  : `${price.minimum_stock} ${unit ?? 'stock units'}`}
              </th>
              <td>
                {option.currency ? `${option.currency} ` : ''}
                {price.price_per_stock_unit}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="supplier-price-source">
        {option.currency || 'pc/MRP base currency'}
        {option.price_date ? ` · Price dated ${option.price_date}` : ' · Price date not recorded'}
      </p>
    </>
  ) : (
    <p>No verified price is available for this supplier.</p>
  );
}
