import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { SupplierPriceBreaks } from './SupplierPriceBreaks';
import { SupplierComparison } from './SupplierComparison';
import { QuotedMinimums } from './QuotedMinimums';
import type { InventoryResponse, InventoryRow } from './generated/types.gen';
import { quoteSeedFromRow, SupplierQuoteNavigation } from './supplierQuoteSeed';
import {
  readPurchasingSuppliers,
  type SupplierOption,
  type SupplierTerms,
} from './purchasingSupplierLookup';
import {
  readSupplierChoice,
  supplierChoiceKey,
  supplierFingerprint,
  type SupplierChoice,
} from './purchasingSupplierChoice';

function SupplierPricing({ option, terms }: { option: SupplierOption; terms: SupplierTerms }) {
  const { stock_unit: unit, purchase_unit: purchase, stock_per_purchase_unit: ratio } = terms;
  return (
    <>
      <dl className="mrp-supplier-facts">
        <div>
          <dt>Lead time</dt>
          <dd>
            {option.lead_time_days == null
              ? 'Not recorded'
              : `${option.lead_time_days} ${option.lead_time_days === '1' ? 'day' : 'days'}`}
          </dd>
        </div>
        <div>
          <dt>Pack size (part record)</dt>
          <dd>
            {terms.pack_size_stock == null
              ? 'Not recorded'
              : `${terms.pack_size_stock} ${unit ?? 'stock units'} per ${purchase ?? 'pack'}`}
          </dd>
        </div>
        {ratio != null && terms.pack_size_stock !== ratio && (
          <div>
            <dt>Purchase unit (part record)</dt>
            <dd>
              {ratio} {unit ?? 'stock units'} per {purchase ?? 'purchase unit'}
            </dd>
          </div>
        )}
        <div>
          <dt>Supplier part number</dt>
          <dd>{option.vendor_part_number ?? 'Not recorded'}</dd>
        </div>
        <div>
          <dt>Payment terms</dt>
          <dd>{option.payment_terms ?? 'Not recorded'}</dd>
        </div>
        <div>
          <dt>Supplier status</dt>
          <dd>
            {option.source_status === 'APP'
              ? 'Approved in pc/MRP'
              : option.source_status || 'Listed in pc/MRP'}
          </dd>
        </div>
        <div>
          <dt>Ship-to address</dt>
          <dd>{option.ship_to_address ?? 'Not recorded'}</dd>
        </div>
      </dl>
      <section aria-label="Supplier pricing">
        <h3>Supplier pricing</h3>
        <SupplierPriceBreaks option={option} terms={terms} />
      </section>
    </>
  );
}

function SupplierOptions({
  terms,
  row,
  view,
  onAccessLost,
  choiceKey,
  fingerprints,
  verify,
  requestQuote,
}: {
  terms: SupplierTerms;
  row?: InventoryRow;
  view: InventoryResponse;
  onAccessLost: () => void;
  choiceKey: string;
  fingerprints: Map<string, string>;
  verify: (choice: SupplierChoice) => Promise<boolean>;
  requestQuote?: (option?: SupplierOption) => void;
}) {
  const [saved, setSaved] = useState<SupplierChoice | null>(() => readSupplierChoice(choiceKey));
  const [inspected, setInspected] = useState<string | undefined>();
  const [saveError, setSaveError] = useState('');
  const [checking, setChecking] = useState(false);
  const [changed, setChanged] = useState<SupplierOption | null>(null);
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === choiceKey || event.key === null) setSaved(readSupplierChoice(choiceKey));
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [choiceKey]);
  const savedOption = saved && terms.options.find((item) => item.supplier_id === saved.id);
  const selected =
    terms.options.find((item) => item.supplier_id === inspected) ??
    savedOption ??
    terms.options.find((item) => item.selectable) ??
    terms.options[0];
  const matchesSaved =
    !!saved && !!savedOption?.selectable && fingerprints.get(saved.id) === saved.fingerprint;
  const showingSaved = !!saved && selected?.supplier_id === saved.id;
  const explicitlyChosen = selected?.supplier_id === inspected || (matchesSaved && showingSaved);
  const quoteSupplier =
    selected?.selectable &&
    terms.status === 'available' &&
    !terms.stale &&
    changed?.supplier_id !== selected.supplier_id &&
    explicitlyChosen
      ? selected
      : undefined;
  const store = (choice: SupplierChoice | null) => {
    try {
      if (choice) localStorage.setItem(choiceKey, JSON.stringify(choice));
      else localStorage.removeItem(choiceKey);
      setSaved(choice);
      setSaveError('');
      setChanged(null);
    } catch {
      setSaveError('The supplier choice could not be saved on this computer.');
    }
  };
  const confirm = async (option: SupplierOption) => {
    const fingerprint = fingerprints.get(option.supplier_id);
    if (!fingerprint || checking) return;
    const choice = { id: option.supplier_id, fingerprint };
    setChecking(true);
    setSaveError('');
    try {
      if (await verify(choice)) store(choice);
      else setChanged(option);
    } catch (problem) {
      setSaveError(
        problem instanceof Error
          ? problem.message
          : 'The supplier terms could not be checked. Try again.',
      );
    } finally {
      setChecking(false);
    }
  };
  return (
    <>
      <p className="mrp-supplier-asof">
        Supplier data as of {new Date(terms.captured_at).toLocaleString()}.
      </p>
      {terms.stale && (
        <p className="mrp-supplier-warning" role="status">
          Supplier data is out of date. You can choose a supplier after the next successful catalog
          refresh.
        </p>
      )}
      {!selected ? (
        <p role="status">No supplier is listed for this part.</p>
      ) : (
        <>
          <label className="mrp-supplier-picker">
            Supplier for this part
            <select
              disabled={checking}
              value={explicitlyChosen ? selected.supplier_id : ''}
              onChange={(event) => {
                setInspected(event.target.value);
                setSaveError('');
                setChanged(null);
              }}
            >
              {!explicitlyChosen && (
                <option value="" disabled hidden>
                  Viewing {selected.name} · {selected.supplier_id}
                </option>
              )}
              {terms.options.map((option) => (
                <option key={option.supplier_id} value={option.supplier_id}>
                  {option.name} · {option.supplier_id}
                  {!option.selectable && ' · Review required'}
                </option>
              ))}
            </select>
          </label>
          {(selected.review_reason || !selected.selectable) && (
            <p role="status" className="mrp-supplier-warning">
              {selected.review_reason || 'This supplier record needs review before it can be used.'}
            </p>
          )}
          <SupplierComparison
            row={row}
            terms={terms}
            selected={selected}
            saved={saved}
            fingerprints={fingerprints}
          />
          {requestQuote && !!row?.to_make && row.purchase_sizing?.status === 'sized' && (
            <QuotedMinimums
              view={view}
              onAccessLost={onAccessLost}
              row={row}
              terms={terms}
              saved={saved}
              fingerprints={fingerprints}
            />
          )}
          <SupplierPricing option={selected} terms={terms} />
        </>
      )}
      <footer className="mrp-supplier-choice">
        {changed && (
          <p role="status" className="mrp-supplier-warning">
            The record for {changed.name} changed before your choice could be saved. Review the
            latest supplier terms.
          </p>
        )}
        {saved && (
          <p role="status" className={matchesSaved ? undefined : 'mrp-supplier-warning'}>
            {matchesSaved
              ? `Your choice on this computer: ${savedOption?.name} (${saved.id}).`
              : !savedOption?.selectable
                ? `Your saved supplier (${saved.id}) is no longer available to select. Review your choice.`
                : `Terms changed for ${savedOption.name}. Review them before confirming again.`}
          </p>
        )}
        {requestQuote && !saved && selected && (
          <p>Save your supplier choice on this computer for this trial.</p>
        )}
        <div>
          {requestQuote && (
            <button
              type="button"
              className="workspace-primary"
              disabled={checking}
              onClick={() => requestQuote(quoteSupplier)}
            >
              Request quote
            </button>
          )}
          {requestQuote && selected && (
            <button
              type="button"
              className="workspace-primary"
              disabled={
                checking || terms.stale || !selected.selectable || (matchesSaved && showingSaved)
              }
              onClick={() => void confirm(selected)}
            >
              {checking
                ? 'Checking supplier…'
                : showingSaved && matchesSaved
                  ? 'Supplier selected'
                  : showingSaved || changed?.supplier_id === selected.supplier_id
                    ? 'Confirm updated terms'
                    : 'Use this supplier'}
            </button>
          )}
          {requestQuote && saved && (
            <button
              className="mrp-supplier-clear"
              type="button"
              disabled={checking}
              onClick={() => store(null)}
            >
              Clear choice
            </button>
          )}
        </div>
        {saveError && <p role="alert">{saveError}</p>}
      </footer>
    </>
  );
}

async function readSnapshot(
  part: string,
  view: InventoryResponse,
  signal: AbortSignal,
  onAccessLost: () => void,
) {
  const terms = await readPurchasingSuppliers(part, view, signal, onAccessLost);
  signal.throwIfAborted();
  if (!terms) return null;
  const fingerprints = new Map<string, string>(
    await Promise.all(
      terms.options.map(
        async (option) => [option.supplier_id, await supplierFingerprint(terms, option)] as const,
      ),
    ),
  );
  signal.throwIfAborted();
  return { terms, fingerprints };
}

function LoadSuppliers({
  part,
  row,
  view,
  onAccessLost,
  requestQuote,
}: {
  part: string;
  row?: InventoryRow;
  view: InventoryResponse;
  onAccessLost: () => void;
  requestQuote?: (option?: SupplierOption) => void;
}) {
  const [result, setResult] = useState<Awaited<ReturnType<typeof readSnapshot>>>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const lifetime = useRef<AbortSignal | null>(null);
  useEffect(() => {
    const request = new AbortController();
    lifetime.current = request.signal;
    async function load() {
      try {
        const fresh = await readSnapshot(part, view, request.signal, onAccessLost);
        if (!request.signal.aborted) setResult(fresh);
      } catch (problem) {
        if (!request.signal.aborted)
          setError(
            problem instanceof Error ? problem.message : 'Supplier terms could not be loaded.',
          );
      }
    }
    void load();
    return () => request.abort();
  }, [part, view, onAccessLost, retry]);
  if (error)
    return (
      <>
        <p role="alert">
          {error}{' '}
          <button
            className="mrp-retry"
            type="button"
            onClick={() => {
              setError('');
              setResult(undefined);
              setRetry((value) => value + 1);
            }}
          >
            Retry
          </button>
        </p>
        {requestQuote && (
          <button type="button" className="workspace-primary" onClick={() => requestQuote()}>
            Request quote
          </button>
        )}
      </>
    );
  if (result === null) return <p role="status">No inventory part matches {part}.</p>;
  if (!result) return <p role="status">Loading suppliers…</p>;
  return (
    <SupplierOptions
      row={row}
      view={view}
      onAccessLost={onAccessLost}
      requestQuote={requestQuote}
      terms={result.terms}
      fingerprints={result.fingerprints}
      choiceKey={supplierChoiceKey(view.context, part)}
      verify={async (choice) => {
        const signal = lifetime.current;
        if (!signal || signal.aborted) return false;
        const fresh = await readSnapshot(part, view, signal, onAccessLost);
        signal.throwIfAborted();
        setResult(fresh);
        return (
          !!fresh &&
          !fresh.terms.stale &&
          fresh.terms.options.some(
            (option) => option.supplier_id === choice.id && option.selectable,
          ) &&
          fresh.fingerprints.get(choice.id) === choice.fingerprint
        );
      }}
    />
  );
}

export function PurchasingSuppliers({
  part,
  row,
  view,
  current,
  onAccessLost,
  onClose,
}: {
  part: string;
  row?: InventoryRow;
  view: InventoryResponse;
  current: boolean;
  onAccessLost: () => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const openQuote = useContext(SupplierQuoteNavigation);
  useLayoutEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="mrp-quantity-dialog mrp-supplier-dialog"
      aria-labelledby="mrp-supplier-heading"
      onClose={onClose}
    >
      <header>
        <div>
          <h2 id="mrp-supplier-heading">Supplier terms</h2>
          <p>
            <strong>{part}</strong>
            {row?.descript && ` · ${row.descript}`}
          </p>
        </div>
        <button
          type="button"
          autoFocus
          onClick={() => dialog.current?.close()}
          aria-label="Close supplier terms"
        >
          <X size={19} />
        </button>
      </header>
      <div className="mrp-quantity-body">
        {current ? (
          <LoadSuppliers
            row={row}
            key={JSON.stringify([view.context, view.role, view.generation_id, part])}
            part={part}
            view={view}
            onAccessLost={onAccessLost}
            requestQuote={
              openQuote
                ? (option) => {
                    onClose();
                    openQuote({
                      ...(row ? { ...quoteSeedFromRow(row), fromMrp: true } : { part }),
                      supplierId: option?.supplier_id,
                      supplierName: option?.name,
                    });
                  }
                : undefined
            }
          />
        ) : (
          <p role="status">Waiting for a current Purchasing connection…</p>
        )}
      </div>
    </dialog>
  );
}
