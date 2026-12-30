import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useSessionWork } from './sessionWork';
import { X } from 'lucide-react';
import { QuoteSuppliers } from './QuoteSuppliers';
import { QuoteRequestReview } from './QuoteRequestReview';
import { requestIssue, reviewLine, specText } from './quoteReview';
import { QuoteReadiness } from './QuoteReadiness';
import { supplierCapture, type SupplierCapture } from './decisionBasis';
import type { InventoryResponse } from './generated/types.gen';
import { InventoryPicker } from './InventoryPicker';
import {
  maxQuoteSuppliers,
  quoteGroups,
  suggestQuoteSuppliers,
  supplierKey,
  type PartSuppliers,
} from './quoteGroups';
import { readPurchasingPage } from './purchasingPlan';
import { readPurchasingSuppliers } from './purchasingSupplierLookup';
import { createQuoteGroups, type QuoteLine, type QuoteSupplier } from './supplierQuoteClient';
import {
  quoteDecimal,
  quoteSeedFromRow,
  quoteSupplierLabel,
  type SupplierQuotePart,
  type SupplierQuoteSeed,
} from './supplierQuoteSeed';

type Owner = Pick<InventoryResponse, 'context' | 'role'>;
function problemMessage(problem: unknown) {
  return problem instanceof Error
    ? problem.message
    : 'The request could not be completed. Try again.';
}

export function QuoteRequestBuilder({
  seed,
  owner,
  deny,
  onSaved,
  active,
}: {
  seed?: SupplierQuoteSeed;
  owner: Owner;
  deny: () => void;
  active: boolean;
  onSaved: (requestIds: string[]) => void;
}) {
  const [lines, setLines] = useState<(QuoteLine & Pick<SupplierQuotePart, 'planningHint'>)[]>([]);
  const [tracking, setTracking] = useState({ response_due: '', owner: '' });
  const [suppliers, setSuppliers] = useState<QuoteSupplier[]>([]);
  const [error, setError] = useState('');
  const [excluded, setExcluded] = useState<Record<string, string[]>>({});
  const [catalog, setCatalog] = useState<{
    key: string;
    options: PartSuppliers;
    failed: string[];
    captures: SupplierCapture[];
    lastKnown: Map<string, SupplierCapture>;
  }>();
  const [retry, setRetry] = useState(0);
  const loadKey = JSON.stringify(lines.map((line) => line.part_number));
  const cached = useRef(
    new Map<string, { options: QuoteSupplier[]; validUntil: number; capture: SupplierCapture }>(),
  );
  function refreshCatalog() {
    for (const entry of cached.current.values()) entry.validUntil = 0;
    setCatalog(undefined);
    setRetry((n) => n + 1);
  }
  const autoSeen = useRef(-1);
  const removedSuppliers = useRef(new Set<string>());
  useEffect(() => {
    if (!active) return;
    const task = new AbortController();
    async function load() {
      const options: PartSuppliers = Object.create(null);
      const failed: string[] = [];
      const captures: SupplierCapture[] = [];
      const lastKnown = new Map<string, SupplierCapture>();
      for (const part of JSON.parse(loadKey) as string[]) {
        const previous = cached.current.get(part);
        if (previous) lastKnown.set(part, previous.capture);
        let listed = previous && previous.validUntil > Date.now() ? previous.options : undefined;
        let capture = listed && previous ? previous.capture : null;
        if (!listed) {
          try {
            const result = await readPurchasingSuppliers(part, owner, task.signal, deny);
            if (task.signal.aborted) return;
            capture = supplierCapture(part, result);
            if (!result || !capture || result.stale) failed.push(part);
            else {
              listed = result.options
                .filter((s) => s.selectable)
                .map(({ supplier_id, name }) => ({ supplier_id, name }));
              cached.current.set(part, {
                options: listed,
                validUntil: Date.now() + 60_000,
                capture,
              });
            }
          } catch {
            if (task.signal.aborted) return;
            failed.push(part);
          }
        }
        if (task.signal.aborted) return;
        captures.push(capture);
        options[part] = listed ?? [];
      }
      setCatalog({ key: loadKey, options, failed, captures, lastKnown });
    }
    void load();
    return () => task.abort();
  }, [active, loadKey, owner, deny, retry]);
  const options = catalog?.key === loadKey ? catalog.options : {};
  useEffect(() => {
    if (!seed?.suggestSuppliers || autoSeen.current === seed.request || catalog?.key !== loadKey)
      return;
    const incoming = [seed, ...(seed.additionalParts ?? [])];
    if (!incoming.every(({ part }) => Object.hasOwn(catalog.options, part))) return;
    const removed = new Set(removedSuppliers.current);
    setSuppliers((current) =>
      suggestQuoteSuppliers(
        current,
        incoming.map(({ part }) => part),
        catalog.options,
        removed,
        excluded,
      ),
    );
    autoSeen.current = seed.request;
  }, [seed, catalog, loadKey, excluded]);
  const [saving, setSaving] = useState(false);
  const confirmWork = useSessionWork(
    'quotes',
    saving ? 'pending' : lines.length || suppliers.length ? 'draft' : null,
  );
  const submitting = useRef<{ task: AbortController; nextDraft: boolean } | null>(null);
  const seen = useRef<number>(-1);
  useEffect(() => () => submitting.current?.task.abort(), []);
  function addPart(seed: SupplierQuotePart) {
    const part = seed.part.toUpperCase().trim();
    setLines((current) =>
      current.some((l) => l.part_number === part) || current.length >= 25
        ? current
        : [
            ...current,
            {
              part_number: part,
              description: seed.description ?? '',
              quantity: seed.quantity ?? '1',
              stock_unit: seed.unit ?? '',
              from_mrp: seed.fromMrp || undefined,
              planningHint: seed.planningHint,
            },
          ],
    );
  }
  useLayoutEffect(() => {
    if (!active || !seed || seen.current === seed.request) return;
    // A submitted request already has its recipients and quantities. A later part starts the next RFQ.
    if (submitting.current && !submitting.current.nextDraft) {
      submitting.current.nextDraft = true;
      removedSuppliers.current.clear();
      setLines([]);
      setTracking({ response_due: '', owner: '' });
      setSuppliers([]);
      setExcluded({});
      setError('');
    }
    const task = new AbortController();
    const incoming = [seed, ...(seed.additionalParts ?? [])];
    const existing = submitting.current?.nextDraft ? [] : lines.map((l) => l.part_number);
    if (new Set([...existing, ...incoming.map((p) => p.part)]).size > 25) {
      setError(
        'This request would exceed 25 parts. Save this draft or start a new request, then select the remaining parts.',
      );
      seen.current = seed.request;
      return;
    }
    if (seed.additionalParts || seed.description !== undefined || seed.unit || seed.quantity) {
      for (const part of incoming) addPart(part);
      seen.current = seed.request;
    } else {
      void readPurchasingPage(
        { column_filters: { partno: { type: 'set', values: [seed.part] } }, limit: 1 },
        owner,
        task.signal,
        deny,
      )
        .then((page) => {
          const row = page.result.items.find((r) => r.partno === seed.part);
          if (row) addPart(quoteSeedFromRow(row));
          else setError(`No inventory part matches ${seed.part}.`);
          seen.current = seed.request;
        })
        .catch((error) => {
          if (!task.signal.aborted) setError(problemMessage(error));
        });
    }
    const { supplierId, supplierName } = seed;
    if (supplierId && supplierName)
      setSuppliers((current) =>
        current.some((s) => s.supplier_id.toUpperCase() === supplierId.toUpperCase()) ||
        current.length >= maxQuoteSuppliers
          ? current
          : [...current, { supplier_id: supplierId, name: supplierName }],
      );
    return () => task.abort();
  }, [active, seed, owner, deny, lines]);
  // Keep the observed pack suggestion out of the request and its retained command.
  const { groups, empty, missing } = quoteGroups(
    lines.map(({ planningHint: _hint, ...line }) => line),
    suppliers,
    options,
    excluded,
  );
  const followUp =
    tracking.response_due || tracking.owner.trim()
      ? { ...tracking, owner: tracking.owner.trim() }
      : undefined;
  const reviewIssue = requestIssue(groups, followUp);
  const catalogLoaded = catalog?.key === loadKey;
  const complete =
    !reviewIssue &&
    lines.length > 0 &&
    groups.length > 0 &&
    !empty.length &&
    !missing.length &&
    catalogLoaded &&
    lines.every((line) => quoteDecimal(line.quantity, true) && line.stock_unit.trim());
  function changeLine(index: number, patch: Partial<QuoteLine>) {
    setLines((current) => current.map((line, n) => (n === index ? { ...line, ...patch } : line)));
  }
  async function save() {
    if (!complete || submitting.current) return;
    const task = new AbortController();
    const attempt = { task, nextDraft: false };
    submitting.current = attempt;
    setError('');
    setSaving(true);
    try {
      const result = await createQuoteGroups(
        { context: owner.context, onAccessLost: deny },
        groups.map((g) => ({
          suppliers: g.suppliers,
          lines: g.lines.map((l) => reviewLine(l, g.suppliers)),
          follow_up: followUp,
        })),
        task.signal,
      );
      onSaved(result);
      confirmWork?.('quotes');
    } catch (e) {
      if (!task.signal.aborted) {
        setError(
          attempt.nextDraft
            ? `Earlier request for ${lines.map((l) => l.part_number).join(', ')}: ${problemMessage(e)}`
            : problemMessage(e),
        );
      }
    } finally {
      if (!task.signal.aborted) {
        submitting.current = null;
        setSaving(false);
      }
    }
  }
  return (
    <section className="quote-card">
      <h2>New quote request</h2>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <fieldset disabled={saving}>
          <section className="quote-form-section" aria-label="Requested parts">
            <h3>Requested parts</h3>
            {lines.length < 25 && (
              <InventoryPicker
                label="Find a part"
                owner={owner}
                onAccessLost={deny}
                onPick={(row) => addPart(quoteSeedFromRow(row))}
              />
            )}
            {!!lines.length && (
              <table className="quote-table">
                <thead>
                  <tr>
                    <th>Part</th>
                    <th>Quantity</th>
                    <th>Stock unit</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {lines.map((line, i) => (
                    <tr key={line.part_number}>
                      <th scope="row">
                        {line.part_number}
                        <small>{line.description}</small>
                        {line.planningHint && <small>{line.planningHint}</small>}
                      </th>
                      <td>
                        <input
                          required
                          aria-label={`Requested quantity for ${line.part_number}`}
                          inputMode="decimal"
                          value={line.quantity}
                          maxLength={26}
                          onChange={(e) => changeLine(i, { quantity: e.target.value })}
                        />
                      </td>
                      <td>
                        <input
                          required
                          aria-label={`Stock unit for ${line.part_number}`}
                          value={line.stock_unit}
                          maxLength={16}
                          onChange={(e) => changeLine(i, { stock_unit: e.target.value })}
                        />
                      </td>
                      <td>
                        <button
                          type="button"
                          aria-label={`Remove part ${line.part_number}`}
                          onClick={() =>
                            setLines(lines.filter((l) => l.part_number !== line.part_number))
                          }
                        >
                          <X size={16} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
          <QuoteSuppliers
            lines={lines}
            options={options}
            suppliers={suppliers}
            change={(next) => {
              const selected = new Set(next.map(supplierKey));
              for (const supplier of suppliers) {
                const key = supplierKey(supplier);
                if (!selected.has(key)) removedSuppliers.current.add(key);
              }
              for (const key of selected) removedSuppliers.current.delete(key);
              setExcluded((previous) =>
                Object.fromEntries(Object.entries(previous).filter(([key]) => selected.has(key))),
              );
              setSuppliers(next);
            }}
            excluded={excluded}
            toggle={(id, part) =>
              setExcluded((prev) => {
                const parts = prev[id] ?? [];
                return {
                  ...prev,
                  [id]: parts.includes(part) ? parts.filter((p) => p !== part) : [...parts, part],
                };
              })
            }
          />
          {!!lines.length && !catalogLoaded && (
            <p role="status">Finding suppliers for the selected parts…</p>
          )}
          {!!lines.length && catalogLoaded && (
            <QuoteReadiness
              owner={owner}
              parts={lines.map((line) => line.part_number)}
              captures={catalog.captures}
              lastKnown={catalog.lastKnown}
              check={refreshCatalog}
            />
          )}
          {catalogLoaded && catalog.failed.length > 0 && (
            <p role="status">
              Supplier records unavailable for {catalog.failed.join(', ')}. Enter a supplier or{' '}
              <button type="button" className="quote-link" onClick={refreshCatalog}>
                Retry lookup
              </button>
              .
            </p>
          )}
          {!suppliers.length &&
            !!lines.length &&
            catalogLoaded &&
            !Object.values(options).some((items) => items.length > 0) && (
              <p role="status">
                No listed supplier is available. Enter a supplier name to quote these parts.
              </p>
            )}
          {!!lines.length && (
            <QuoteRequestReview
              lines={lines}
              groups={groups}
              changeLine={changeLine}
              followUp={tracking}
              setFollowUp={setTracking}
            />
          )}
          {!!suppliers.length && catalogLoaded && (
            <section className="quote-form-section" aria-label="Quote request preview">
              <h3>Requests to create</h3>
              {followUp && (
                <p>
                  Response due {followUp.response_due} · Owner {followUp.owner}
                </p>
              )}
              <ul>
                {groups.map((g) => (
                  <li key={supplierKey(g.suppliers[0])}>
                    <strong>
                      {g.suppliers.map((s) => quoteSupplierLabel(s, suppliers)).join(', ')}
                    </strong>
                    {' · '}
                    {g.lines
                      .map((l) =>
                        [l.part_number, specText(l.specification)].filter(Boolean).join(' · '),
                      )
                      .join(', ')}
                  </li>
                ))}
              </ul>
              {!!missing.length && (
                <p role="status">
                  Choose a supplier for {missing.map((l) => l.part_number).join(', ')}.
                </p>
              )}
              {!!empty.length && (
                <p role="status">
                  Select a covered part or remove {empty.map((s) => s.name).join(', ')}.
                </p>
              )}
            </section>
          )}
          {error && <p role="alert">{error}</p>}
          {reviewIssue && <p role="alert">{reviewIssue}</p>}
          <button className="workspace-primary" type="submit" disabled={!complete || saving}>
            {saving
              ? 'Saving…'
              : groups.length > 1
                ? `Create ${groups.length} quote requests`
                : 'Save quote request'}
          </button>
        </fieldset>
      </form>
    </section>
  );
}
