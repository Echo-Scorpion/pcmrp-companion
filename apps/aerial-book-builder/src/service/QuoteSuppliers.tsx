import { useState } from 'react';
import { X } from 'lucide-react';
import {
  maxQuoteSuppliers,
  supplierCoverage,
  supplierKey,
  type PartSuppliers,
} from './quoteGroups';
import { quoteSupplierLabel } from './supplierQuoteSeed';
import type { QuoteLine, QuoteSupplier } from './supplierQuoteClient';

export function QuoteSuppliers({
  lines,
  options,
  suppliers,
  change,
  excluded,
  toggle,
}: {
  lines: QuoteLine[];
  options: PartSuppliers;
  suppliers: QuoteSupplier[];
  change: (next: QuoteSupplier[]) => void;
  excluded: Record<string, string[]>;
  toggle: (id: string, part: string) => void;
}) {
  const [manual, setManual] = useState('');
  const [message, setMessage] = useState('');
  const alreadyAdded = (option: QuoteSupplier) =>
    suppliers.some((s) => supplierKey(s) === supplierKey(option));
  const choices = [
    ...new Map(
      Object.values(options)
        .flat()
        .map((s) => [supplierKey(s), s]),
    ).values(),
  ];
  const remaining = choices.filter((s) => !alreadyAdded(s));
  function addManual() {
    const name = manual.trim();
    if (!name) return;
    if (choices.some((s) => s.name.toUpperCase() === name.toUpperCase())) {
      setMessage('Choose the supplier by ID under Listed suppliers.');
      return;
    }
    const entry = { supplier_id: 'manual:' + name.toUpperCase(), name };
    if (alreadyAdded(entry)) {
      setMessage('That supplier is already on the request.');
      return;
    }
    change([...suppliers, entry]);
    setManual('');
    setMessage('');
  }
  return (
    <section className="quote-form-section" aria-label="Suppliers to ask">
      <h3>Suppliers to ask</h3>
      {!!suppliers.length && (
        <ul className="quote-chips">
          {suppliers.map((s) => {
            const label = quoteSupplierLabel(s, suppliers);
            const coverage = supplierCoverage(s, lines, options);
            const omitted = excluded[supplierKey(s)] ?? [];
            const coversAll =
              lines.length > 0 &&
              coverage.length === lines.length &&
              coverage.every((line) => !omitted.includes(line.part_number));
            return (
              <li key={s.supplier_id}>
                <div>
                  <strong>{label}</strong>
                  {(lines.length > 1 || !!omitted.length) && (
                    <div className="quote-coverage">
                      {coverage.map((line) => (
                        <label key={line.part_number}>
                          <input
                            type="checkbox"
                            checked={!omitted.includes(line.part_number)}
                            aria-label={`Ask ${label} about ${line.part_number}`}
                            onChange={() => toggle(supplierKey(s), line.part_number)}
                          />
                          {line.part_number}
                        </label>
                      ))}
                    </div>
                  )}
                </div>
                {suppliers.length > 1 && coversAll && (
                  <button
                    type="button"
                    className="quote-link"
                    aria-label={'Use only ' + label}
                    onClick={() => change([s])}
                  >
                    Use only
                  </button>
                )}
                <button
                  type="button"
                  aria-label={`Remove supplier ${label}`}
                  onClick={() => change(suppliers.filter((x) => x.supplier_id !== s.supplier_id))}
                >
                  <X size={14} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {remaining.length > 0 && suppliers.length >= maxQuoteSuppliers && (
        <p role="status">
          Only {maxQuoteSuppliers} suppliers fit on this request. Remove one to add another.
        </p>
      )}
      {remaining.length > 0 && suppliers.length < maxQuoteSuppliers && (
        <label>
          Listed suppliers
          <select
            value=""
            onChange={(e) => {
              const found = remaining.find((s) => s.supplier_id === e.target.value);
              if (found) change([...suppliers, found]);
            }}
          >
            <option value="">Choose a supplier…</option>
            {remaining.map((s) => (
              <option key={s.supplier_id} value={s.supplier_id}>
                {s.name} · {s.supplier_id}
              </option>
            ))}
          </select>
        </label>
      )}
      {suppliers.length < maxQuoteSuppliers && (
        <div className="quote-form-row">
          <label>
            Enter supplier name
            <input
              value={manual}
              maxLength={100}
              onChange={(e) => setManual(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addManual();
                }
              }}
            />
          </label>
          <button
            type="button"
            className="settings-button"
            disabled={!manual.trim()}
            onClick={addManual}
          >
            Add supplier
          </button>
        </div>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  );
}
