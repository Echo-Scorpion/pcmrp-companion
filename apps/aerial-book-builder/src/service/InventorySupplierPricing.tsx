import { useEffect, useId, useState } from 'react';
import type { InventoryResponse } from './generated/types.gen';
import {
  readPurchasingSuppliers,
  type SupplierTerms,
  type SupplierOption,
} from './purchasingSupplierLookup';
import { SupplierPriceBreaks } from './SupplierPriceBreaks';
import { estimateCatalogPrice } from './inventoryPriceEstimate';
import { quoteDecimal } from './supplierQuoteSeed';
import './inventorySupplierPricing.css';

export function InventorySupplierPricing({
  part,
  view,
  onAccessLost,
}: {
  part: string;
  view: InventoryResponse;
  onAccessLost: () => void;
}) {
  const [terms, setTerms] = useState<SupplierTerms | null>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [quantity, setQuantity] = useState('');
  const heading = useId();
  const { instance_id, actor_sid } = view.context;
  const { role } = view;

  useEffect(() => {
    const request = new AbortController();
    const owner = { context: { instance_id, actor_sid }, role };
    readPurchasingSuppliers(part, owner, request.signal, onAccessLost)
      .then((result) => {
        if (!request.signal.aborted) setTerms(result);
      })
      .catch((problem: unknown) => {
        if (!request.signal.aborted)
          setError(
            problem instanceof Error ? problem.message : 'Supplier prices could not be loaded.',
          );
      });
    return () => request.abort();
  }, [part, instance_id, actor_sid, role, onAccessLost, attempt]);

  if (error)
    return (
      <div role="alert" className="inventory-price-error">
        <p>{error}</p>
        <button
          type="button"
          onClick={() => {
            setError('');
            setAttempt((previous) => previous + 1);
          }}
        >
          Retry
        </button>
      </div>
    );
  if (terms === undefined) return <p role="status">Loading vendor prices…</p>;
  if (!terms) return <p role="status">No inventory part matches {part}.</p>;
  const input = quoteDecimal(quantity, true);

  return (
    <section className="inventory-prices" aria-labelledby={heading}>
      <h3 id={heading}>Saved vendor prices</h3>
      <p className="inventory-price-asof">
        Supplier data as of {new Date(terms.captured_at).toLocaleString()}.
      </p>
      {terms.stale && (
        <p className="inventory-price-warning" role="status">
          The supplier catalog is out of date.
        </p>
      )}
      {terms.options.length === 0 && <p role="status">No supplier is listed for this part.</p>}
      {terms.options.length > 0 && !terms.stale && (
        <div className="inventory-price-probe">
          <label>
            Test quantity in {terms.stock_unit || 'stock units'}
            <input
              inputMode="decimal"
              maxLength={26}
              placeholder="Enter a quantity"
              value={quantity}
              onChange={(event) => setQuantity(event.target.value)}
            />
          </label>
          <small>Catalog estimate only. Your quote and order stay unchanged.</small>
          {quantity && !input && (
            <p role="alert" className="inventory-price-warning">
              Enter a positive quantity with up to six decimal places.
            </p>
          )}
        </div>
      )}
      {terms.options.map((supplier, index) => (
        <section
          className="inventory-price-vendor"
          key={supplier.supplier_id}
          aria-labelledby={`${heading}-${index}`}
        >
          <header>
            <h4 id={`${heading}-${index}`}>{supplier.name}</h4>
            {supplier.supplier_id && <span>{supplier.supplier_id}</span>}
          </header>
          {(supplier.review_reason || !supplier.selectable) && (
            <p className="inventory-price-warning">
              {supplier.review_reason || 'This supplier record needs review.'}
            </p>
          )}
          <SupplierPriceBreaks option={supplier} terms={terms} />
          {input && !terms.stale && (
            <CatalogEstimate input={input} terms={terms} option={supplier} />
          )}
        </section>
      ))}
    </section>
  );
}

function CatalogEstimate({
  input,
  terms,
  option,
}: {
  input: string;
  terms: SupplierTerms;
  option: SupplierOption;
}) {
  const estimate = estimateCatalogPrice(input, terms, option);
  if (!estimate)
    return (
      <p className="inventory-price-warning">
        Check the supplier, conversion and price breaks before estimating.
      </p>
    );
  const currency = option.currency || 'pc/MRP base currency';
  const unit = terms.stock_unit;
  return (
    <div className="inventory-price-estimate" aria-live="polite">
      <strong>
        {estimate.packs !== null
          ? `${estimate.packs} ${terms.purchase_unit} · ${estimate.ordered} ${unit} · ${estimate.surplus} ${unit} excess`
          : `${estimate.ordered} ${unit} · No pack rounding`}
      </strong>
      {estimate.price ? (
        <>
          <p>
            From {estimate.threshold} {terms.purchase_unit} · {currency} {estimate.price} per {unit}
          </p>
          <p>
            Material subtotal {currency} {estimate.subtotal}
          </p>
        </>
      ) : (
        <p>No price at this quantity.</p>
      )}
      <p>
        {estimate.next
          ? `Next break at ${estimate.next} ${terms.purchase_unit} · ${estimate.nextStock} ${unit}`
          : 'No higher break listed.'}
      </p>
      <small>Freight unknown · Confirm current terms with the supplier.</small>
    </div>
  );
}
