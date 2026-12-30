import type { InventoryRow } from './generated/types.gen';
import { formatPurchasingQuantity as count } from './purchasingEvidence';
import type { SupplierChoice } from './purchasingSupplierChoice';
import type { SupplierOption, SupplierTerms } from './purchasingSupplierLookup';
import { supplierFit } from './supplierFit';
import './supplierComparison.css';

export function SupplierComparison({
  row,
  terms,
  saved,
  selected,
  fingerprints,
}: {
  row?: InventoryRow;
  terms: SupplierTerms;
  saved: SupplierChoice | null;
  selected: SupplierOption;
  fingerprints: Map<string, string>;
}) {
  const sizing = row?.purchase_sizing;
  if (!row || !row.to_make || !sizing) return null;
  const compare = (option: SupplierOption) => {
    const remembered = saved?.id === option.supplier_id;
    const result = supplierFit(
      row,
      terms,
      option,
      remembered && saved.fingerprint !== fingerprints.get(saved.id),
    );
    return (
      <li key={option.supplier_id}>
        <strong>
          {option.name} · {option.supplier_id}
          {remembered ? ' · Saved here' : ''}
        </strong>
        <span className={result.match ? undefined : 'mrp-check'}>
          {result.match
            ? `Pack matches · price applies from ${result.threshold} ${terms.purchase_unit}`
            : result.reason}
        </span>
      </li>
    );
  };
  return (
    <section className="mrp-catalog-fit" aria-label="Supplier comparison">
      <h3>For this shortage · {count(row.to_make, sizing.stock_unit)}</h3>
      {sizing.status === 'sized' &&
        sizing.purchase_quantity != null &&
        sizing.rounded_stock_quantity != null && (
          <p>
            Plan to buy {count(sizing.purchase_quantity, sizing.purchase_unit)} for{' '}
            {count(sizing.rounded_stock_quantity, sizing.stock_unit)}
            {sizing.standard_order_stock != null &&
              ` · Standard order ${count(sizing.standard_order_stock, sizing.stock_unit)}`}
          </p>
        )}
      <ul>{compare(selected)}</ul>
      {terms.options.length > 1 && (
        <details>
          <summary>Compare other suppliers ({terms.options.length - 1})</summary>
          <ul>{terms.options.filter((option) => option !== selected).map(compare)}</ul>
        </details>
      )}
      <p>
        Price breaks show when a price applies. Confirm supplier minimums and agreements separately.
        A saved choice is local to this computer.
      </p>
    </section>
  );
}
