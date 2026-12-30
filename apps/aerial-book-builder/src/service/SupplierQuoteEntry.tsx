import { useEffect, useRef, useState } from 'react';
import { useSessionWork } from './sessionWork';
import { LookupDialog } from './LookupDialog';
import { ReplyReference } from './QuoteFollowUp';
import { activityFor } from './quoteReview';
import { offerPreview } from './purchaseProjection';
import {
  replyFields,
  replyLine,
  sharedReplyFields,
  zeroBlankCharges,
  type ReplyFields,
  type SharedKey,
} from './quoteTerms';
import type { BuyerIdentity } from './purchaseClient';
import { saveQuoteReplies, type QuoteRequest } from './supplierQuoteClient';
import './quoteEntry.css';

type Props = {
  request: QuoteRequest;
  supplierId: string;
  label: string;
  authority: BuyerIdentity;
  active: boolean;
  close: () => void;
  onSaved: (request: QuoteRequest) => void;
};

export function SupplierQuoteEntry({
  request,
  supplierId,
  label,
  authority,
  active,
  close,
  onSaved,
}: Props) {
  function prior(part: string) {
    return request.replies.find((r) => r.supplier_id === supplierId && r.part_number === part);
  }
  const [rows, setRows] = useState(() =>
    request.lines.map((line) => {
      const saved = prior(line.part_number);
      const event = activityFor(request, line.part_number, supplierId);
      return {
        line,
        revision: saved?.revision ?? event?.reply_revision ?? null,
        event: event?.event_id,
        fields: replyFields(saved),
        checked: false,
      };
    }),
  );
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [original] = useState(rows);
  const confirmWork = useSessionWork(
    'quotes',
    pending ? 'pending' : rows !== original ? 'draft' : null,
  );
  const task = useRef<AbortController | null>(null);
  useEffect(() => () => task.current?.abort(), []);
  useEffect(() => {
    if (!active) task.current?.abort();
  }, [active]);
  const { shown, mixed } = sharedReplyFields(rows.map((item) => item.fields));
  function shared(key: SharedKey) {
    return {
      value: shown[key],
      placeholder: mixed.has(key) ? 'Varies' : '',
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
        const value = key === 'currency' ? event.target.value.toUpperCase() : event.target.value;
        setRows((current) =>
          current.map((row) => ({ ...row, fields: { ...row.fields, [key]: value } })),
        );
      },
    };
  }
  function edit(index: number, changed: Partial<ReplyFields>, checked?: boolean) {
    setRows((current) =>
      current.map((row, i) =>
        i !== index
          ? row
          : { ...row, checked: checked ?? true, fields: { ...row.fields, ...changed } },
      ),
    );
  }
  const values = rows.map(({ fields, line, revision, event }) =>
    replyLine(fields, line.part_number, revision, event),
  );
  const selected = rows.flatMap((item, index) => (item.checked ? [index] : []));
  const conflicts = selected.some((i) => {
    const row = rows[i],
      part = row.line.part_number;
    const latest = activityFor(request, part, supplierId);
    return (
      latest?.event_id !== row.event ||
      (prior(part)?.revision ?? latest?.reply_revision ?? null) !== row.revision
    );
  });
  const issue = selected.find((i) => !!values[i].issue);
  const lines = selected.flatMap((i) => values[i].value ?? []);
  const valid = !pending && !conflicts && issue === undefined && lines.length > 0 && active;
  async function save() {
    if (!valid || task.current) return;
    const action = new AbortController();
    task.current = action;
    setPending(true);
    setError('');
    try {
      const result = await saveQuoteReplies(
        authority,
        { request_id: request.request_id, supplier_id: supplierId, lines },
        action.signal,
      );
      if (!action.signal.aborted) {
        confirmWork?.('quotes');
        onSaved(result);
      }
    } catch (reason) {
      if (!action.signal.aborted)
        setError(reason instanceof Error ? reason.message : 'Could not save the supplier quote.');
    } finally {
      task.current = null;
      setPending(false);
    }
  }
  return (
    <LookupDialog
      active={active}
      title={label + ' · RFQ ' + request.request_id}
      closeLabel="Close quote entry"
      onClose={() => {
        if (!pending) close();
      }}
    >
      <form
        className="quote-entry"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <fieldset disabled={pending}>
          <legend>Terms for the selected lines</legend>
          <div className="quote-entry-fields">
            <label>
              Supplier quote reference
              <input maxLength={120} {...shared('reference')} />
            </label>
            <label>
              Currency
              <input maxLength={3} {...shared('currency')} />
            </label>
            <label>
              Payment terms
              <input maxLength={256} {...shared('payment_terms')} />
            </label>
            <label>
              Lead time in days
              <input type="number" min={0} max={3650} {...shared('lead_days')} />
            </label>
            <label>
              Valid through
              <input type="date" {...shared('valid_until')} />
            </label>
            <label>
              Freight
              <input inputMode="decimal" maxLength={14} {...shared('freight')} />
            </label>
            <label>
              Setup charge
              <input inputMode="decimal" maxLength={14} {...shared('lot_charge')} />
            </label>
          </div>
          {mixed.size > 0 && (
            <p>Some terms differ by line. Unchanged fields keep each line’s original value.</p>
          )}
          <div className="quote-entry-hint">
            <p>
              Enter prices to select lines. Leave unknown charges blank. Freight and setup apply
              once.
            </p>
            <button
              type="button"
              onClick={() =>
                setRows((items) =>
                  items.map((row) => ({ ...row, fields: zeroBlankCharges(row.fields) })),
                )
              }
            >
              Set blank charges to zero
            </button>
          </div>
          <div className="quote-entry-grid">
            <table className="quote-table" aria-label="Supplier quote lines">
              <thead>
                <tr>
                  <th>
                    <input
                      type="checkbox"
                      aria-label="Include all parts"
                      checked={selected.length === rows.length}
                      onChange={(event) => {
                        const checked = event.target.checked;
                        setRows((current) => current.map((row) => ({ ...row, checked })));
                      }}
                    />
                  </th>
                  <th>Part · requested</th>
                  <th>Price</th>
                  <th>Price basis</th>
                  <th>Minimum order</th>
                  <th>Discount %</th>
                  <th>Tax %</th>
                  <th>Net amount</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ line, checked, fields, revision }, index) => {
                  const part = line.part_number;
                  const terms = values[index].value;
                  const preview = terms && offerPreview(terms, line.quantity);
                  return (
                    <tr key={part} data-selected={checked}>
                      <td>
                        <input
                          type="checkbox"
                          aria-label={'Include ' + part}
                          checked={checked}
                          onChange={(e) => edit(index, {}, e.target.checked)}
                        />
                      </td>
                      <th scope="row">
                        {part} · {line.quantity} {line.stock_unit}
                        <small>{line.description}</small>
                        {activityFor(request, part, supplierId)?.kind === 'decline' ? (
                          <small>Declined · enter a new supplier response to reopen</small>
                        ) : (
                          revision && <small>Saved reply {revision}</small>
                        )}
                        <ReplyReference
                          line={line}
                          fields={fields}
                          change={(changes) => edit(index, changes)}
                        />
                      </th>
                      <td>
                        <input
                          aria-label={'Price for ' + part}
                          inputMode="decimal"
                          value={fields.price}
                          maxLength={20}
                          data-quote-price={index}
                          onChange={(e) =>
                            edit(index, { price: e.target.value }, e.target.value.trim() !== '')
                          }
                          onKeyDown={(event) => {
                            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                              event.preventDefault();
                              event.currentTarget.form
                                ?.querySelector<HTMLInputElement>(
                                  '[data-quote-price="' + (index + 1) + '"]',
                                )
                                ?.select();
                            }
                          }}
                        />
                      </td>
                      <td>
                        <select
                          aria-label={'Price basis for ' + part}
                          value={fields.price_basis}
                          onChange={(e) =>
                            edit(index, {
                              price_basis: e.target.value === 'pack' ? 'pack' : 'unit',
                            })
                          }
                        >
                          <option value="unit">Per {line.stock_unit}</option>
                          <option value="pack">Per pack</option>
                        </select>
                        {fields.price_basis === 'pack' && (
                          <label>
                            {line.stock_unit} per pack
                            <input
                              aria-label={'Stock units per pack for ' + part}
                              inputMode="decimal"
                              maxLength={20}
                              value={fields.units_per_pack}
                              onChange={(e) => edit(index, { units_per_pack: e.target.value })}
                            />
                          </label>
                        )}
                      </td>
                      <td>
                        <input
                          aria-label={'Minimum order for ' + part}
                          inputMode="decimal"
                          maxLength={20}
                          placeholder={fields.price_basis === 'pack' ? 'Packs' : line.stock_unit}
                          value={fields.minimum_units}
                          onChange={(e) => edit(index, { minimum_units: e.target.value })}
                        />
                      </td>
                      <td>
                        <input
                          aria-label={'Discount % for ' + part}
                          inputMode="decimal"
                          maxLength={6}
                          value={fields.discount_percent}
                          onChange={(e) => edit(index, { discount_percent: e.target.value })}
                        />
                      </td>
                      <td>
                        <input
                          aria-label={'Tax % for ' + part}
                          inputMode="decimal"
                          maxLength={8}
                          value={fields.tax_percent}
                          onChange={(e) => edit(index, { tax_percent: e.target.value })}
                        />
                      </td>
                      <td>
                        {preview ? (
                          <>
                            <strong>{preview.amount}</strong>
                            <small>
                              {preview.units}{' '}
                              {fields.price_basis === 'pack' ? 'pack(s)' : line.stock_unit}
                            </small>
                          </>
                        ) : (
                          '—'
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </fieldset>
        <footer>
          <div aria-live="polite">
            <strong>
              {selected.length} of {rows.length} selected
            </strong>
            {conflicts ? (
              <p role="alert">A saved price changed. Reopen the quote to review it.</p>
            ) : (
              issue !== undefined && (
                <p>
                  {rows[issue].line.part_number} · {values[issue].issue}
                </p>
              )
            )}
            {error && <p role="alert">{error}</p>}
          </div>
          <button type="button" disabled={pending} onClick={close}>
            Cancel
          </button>
          <button type="submit" className="workspace-primary" disabled={!valid}>
            {pending ? 'Saving…' : 'Save supplier quote'}
          </button>
        </footer>
      </form>
    </LookupDialog>
  );
}
