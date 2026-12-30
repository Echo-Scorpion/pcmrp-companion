import { useEffect, useRef, useState } from 'react';
import { useSessionWork } from './sessionWork';
import { createPortal } from 'react-dom';
import ExcelExport from './ExcelExport';
import { quoteWorkbook } from './purchaseWorkbook';
import { RecommendationLink } from './RecommendationLink';
import { SupplierTotals } from './QuoteAward';
import { useQuoteAward } from './useQuoteAward';
import { currentReply, money, unitPrice } from './purchaseProjection';
import { ArrowUpRight, Printer, ListPlus } from 'lucide-react';
import { quoteSupplierLabel } from './supplierQuoteSeed';
import { replyFields, replyLine, zeroBlankCharges, type ReplyFields } from './quoteTerms';
import { SupplierQuoteEntry } from './SupplierQuoteEntry';
import type { QuoteActivity, ServiceContext } from './generated/types.gen';
import { activityFor, reviewed, specText } from './quoteReview';
import { QuoteFollowUp, ReplyReference } from './QuoteFollowUp';
import { QuoteNegotiation } from './QuoteNegotiation';
import { QuoteSplitAward, SplitChoice } from './QuoteSplitAward';
import type { SplitBid } from './quoteSplit';
import {
  saveQuoteReply,
  type QuoteLine,
  type QuoteRequest,
  type QuoteSupplier,
  type SupplierReply,
} from './supplierQuoteClient';

function ReplyForm({
  requestId,
  line,
  supplier,
  supplierLabel,
  previous,
  activity,
  authority,
  onSave,
  onClose,
}: {
  requestId: string;
  line: QuoteLine;
  supplier: QuoteSupplier;
  supplierLabel: string;
  previous?: SupplierReply;
  activity?: QuoteActivity;
  authority: { context: ServiceContext; onAccessLost: () => void };
  onSave: (q: QuoteRequest) => void;
  onClose: () => void;
}) {
  const revision = previous?.revision ?? activity?.reply_revision ?? null;
  const [editRevision] = useState(revision);
  const [editActivity] = useState(activity?.event_id);
  const [fields, setFields] = useState(() => replyFields(previous));
  const [expanded, setExpanded] = useState(
    !!(
      previous?.payment_terms ||
      previous?.freight ||
      previous?.lot_charge ||
      previous?.tax_percent ||
      previous?.discount_percent ||
      previous?.minimum_units
    ),
  );
  function input(key: keyof ReplyFields) {
    return {
      value: fields[key],
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
        const value = key === 'currency' ? event.target.value.toUpperCase() : event.target.value;
        setFields((before) => ({ ...before, [key]: value }));
      },
    };
  }

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const writing = useRef<AbortController | null>(null);
  useEffect(() => () => writing.current?.abort(), []);
  const changed = revision !== editRevision || activity?.event_id !== editActivity;
  const [original] = useState(fields);
  const edited = (Object.keys(fields) as (keyof ReplyFields)[]).some(
    (key) => fields[key] !== original[key],
  );
  const confirmWork = useSessionWork('quotes', busy ? 'pending' : edited ? 'draft' : null);
  const check = replyLine(fields, line.part_number, editRevision, editActivity);
  const valid = !changed && !!check.value;
  async function save() {
    if (!valid || !check.value || writing.current) return;

    const task = new AbortController();
    writing.current = task;
    setBusy(true);
    setError('');
    try {
      const saved = await saveQuoteReply(
        authority,
        {
          request_id: requestId,
          supplier_id: supplier.supplier_id,
          ...check.value,
        },
        task.signal,
      );
      onSave(saved);
      confirmWork?.('quotes');
    } catch (e) {
      if (!task.signal.aborted)
        setError(e instanceof Error ? e.message : 'The reply could not be saved.');
    } finally {
      if (!task.signal.aborted) {
        setBusy(false);
        writing.current = null;
      }
    }
  }
  return (
    <form
      className="quote-reply-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <fieldset disabled={busy}>
        <legend>
          {previous ? 'Edit' : 'Record'} reply · {line.part_number} · {supplierLabel}
        </legend>
        <div className="quote-fields">
          <label>
            Quoted price
            <input autoFocus required {...input('price')} inputMode="decimal" maxLength={26} />
          </label>
          <label>
            Currency
            <input required minLength={3} maxLength={3} {...input('currency')} />
          </label>
          <label>
            Price basis
            <select
              value={fields.price_basis}
              onChange={(event) =>
                setFields({
                  ...fields,
                  price_basis: event.target.value === 'pack' ? 'pack' : 'unit',
                })
              }
            >
              <option value="unit">Per {line.stock_unit}</option>
              <option value="pack">Per pack</option>
            </select>
          </label>
          {fields.price_basis === 'pack' && (
            <label>
              {line.stock_unit} per pack
              <input required {...input('units_per_pack')} inputMode="decimal" maxLength={26} />
            </label>
          )}
          <label>
            Supplier quote reference
            <input {...input('reference')} maxLength={256} />
          </label>
          <label>
            Lead time in days
            <input type="number" min="0" max="3650" step="1" {...input('lead_days')} />
          </label>
          <label>
            Valid through
            <input type="date" {...input('valid_until')} />
          </label>
        </div>
        <ReplyReference
          line={line}
          fields={fields}
          change={(changes) => setFields((current) => ({ ...current, ...changes }))}
        />
        <details
          className="quote-cost-options"
          open={expanded}
          onToggle={(event) => setExpanded(event.currentTarget.open)}
        >
          <summary>Payment terms, minimum order and charges</summary>
          <p>Leave unknown rates blank. Enter shipping and setup once per supplier quote.</p>
          <div className="quote-fields">
            <label>
              Payment terms
              <input maxLength={256} {...input('payment_terms')} />
            </label>
            <label>
              Minimum order ({fields.price_basis === 'pack' ? 'packs' : line.stock_unit})
              <input inputMode="decimal" maxLength={20} {...input('minimum_units')} />
            </label>
            <label>
              Freight
              <input inputMode="decimal" maxLength={14} {...input('freight')} />
            </label>
            <label>
              Setup charge
              <input inputMode="decimal" maxLength={14} {...input('lot_charge')} />
            </label>
            <label>
              Discount %<input inputMode="decimal" maxLength={6} {...input('discount_percent')} />
            </label>
            <label>
              Tax %<input inputMode="decimal" maxLength={8} {...input('tax_percent')} />
            </label>
          </div>
          <button
            type="button"
            className="settings-button"
            onClick={() => setFields(zeroBlankCharges)}
          >
            Set blank charges to zero
          </button>
        </details>
        {!!fields.price && check.issue && <p aria-live="polite">{check.issue}</p>}

        {changed && (
          <p role="alert">
            Another buyer updated this reply. Cancel and reopen it to review the latest price.
          </p>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="quote-actions">
          <button type="submit" className="workspace-primary" disabled={!valid || busy}>
            {busy ? 'Saving…' : 'Save reply'}
          </button>
          <button className="settings-button" type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </fieldset>
    </form>
  );
}

export function SupplierRfqSheet({
  request,
  supplier,
}: {
  request: QuoteRequest;
  supplier: QuoteSupplier;
}) {
  if (
    !request.suppliers.some(
      (s) => s.supplier_id === supplier.supplier_id && s.name === supplier.name,
    ) ||
    request.lines.some((l) => l.specification && !reviewed(l, request.suppliers))
  )
    return null;
  return (
    <article
      className="supplier-rfq-print"
      aria-label={`Printable RFQ for ${quoteSupplierLabel(supplier, request.suppliers)}`}
    >
      <header>
        <p>Utility Truck Equipment Company</p>
        <h1>Request for quotation</h1>
        <p>
          RFQ {request.request_id} · {new Date(request.created_at).toLocaleDateString()}
        </p>
      </header>
      <p>
        <strong>To</strong> {quoteSupplierLabel(supplier, request.suppliers)}
      </p>
      {request.follow_up && <p>Response due {request.follow_up.response_due}</p>}
      <p>
        Please quote the parts and quantities below. Include currency, price per unit or pack, pack
        size, lead time and the date your quote expires. Please reference RFQ {request.request_id}{' '}
        in your reply.
      </p>
      <table>
        <thead>
          <tr>
            <th>Part number</th>
            <th>Description</th>
            <th>Quantity</th>
            <th>Unit</th>
          </tr>
        </thead>
        <tbody>
          {request.lines.map((line) => (
            <tr key={line.part_number}>
              <th scope="row">{line.part_number}</th>
              <td>
                {line.description}
                {line.specification && <div>{specText(line.specification)}</div>}
              </td>
              <td>{line.quantity}</td>
              <td>{line.stock_unit}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </article>
  );
}

export function QuoteRequestDetail({
  request,
  authority,
  onSaved,
  onOpen,
  printing,
  prepare,
}: {
  request: QuoteRequest;
  authority: { context: ServiceContext; onAccessLost: () => void };
  onSaved: (q: QuoteRequest) => void;
  onOpen: (requestId: string) => void;
  printing: boolean;
  prepare: boolean;
}) {
  const [batchSupplier, setBatchSupplier] = useState('');
  const [printId, setPrintId] = useState(request.suppliers[0]?.supplier_id ?? '');
  const [editing, setEditing] = useState<{ part: string; vendor: string } | null>(null);
  const [conversation, setConversation] = useState<{ part: string; vendor: string } | null>(null);
  const [splitting, setSplitting] = useState<{ part: string; choices: SplitBid[] }>();
  const award = useQuoteAward(
    authority,
    request,
    printing && !splitting,
    prepare,
    !!editing || !!batchSupplier || !!conversation,
  );
  const supplierToPrint = request.suppliers.find((s) => s.supplier_id === printId);
  const printReady = request.lines.every((l) => !l.specification || reviewed(l, request.suppliers));
  const supplierLabels = new Map(
    request.suppliers.map((s) => [s.supplier_id, quoteSupplierLabel(s, request.suppliers)]),
  );
  return (
    <section className="quote-card">
      <div className="quote-title">
        <div>
          <h2>RFQ {request.request_id}</h2>
          <p>Requested {new Date(request.created_at).toLocaleDateString()}</p>
        </div>
        <div className="quote-print-controls">
          <ExcelExport
            source={request}
            scope="All supplier replies"
            alternatives={
              request.suppliers.length > 1
                ? request.suppliers.map((supplier) => ({
                    label: quoteSupplierLabel(supplier, request.suppliers),
                    hint: 'Internal comparison for this supplier only. Use Print for a supplier copy.',
                    load: () => quoteWorkbook(request, supplier.supplier_id),
                  }))
                : []
            }
            workbook={() => quoteWorkbook(request)}
            title="Export RFQ and reply comparison to Excel"
          />
          {request.suppliers.length > 1 && (
            <label>
              Supplier to print
              <select value={printId} onChange={(e) => setPrintId(e.target.value)}>
                {request.suppliers.map((s) => (
                  <option key={s.supplier_id} value={s.supplier_id}>
                    {supplierLabels.get(s.supplier_id)}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button
            className="settings-button"
            type="button"
            disabled={!printing || !supplierToPrint || !printReady}
            onClick={() => window.print()}
          >
            <Printer size={16} /> Print RFQ
          </button>
        </div>
      </div>
      {!printReady && (
        <p role="alert">
          Reopen this request to verify the approved specification recipients before printing.
        </p>
      )}
      <QuoteFollowUp request={request} labels={supplierLabels} />
      {conversation && printing && (
        <QuoteNegotiation
          request={request}
          authority={authority}
          {...conversation}
          label={supplierLabels.get(conversation.vendor)!}
          prepare={prepare}
          close={() => setConversation(null)}
          onSaved={(next) => {
            setConversation(null);
            onSaved(next);
          }}
        />
      )}
      {prepare && (
        <div className="quote-offer-actions">
          {request.suppliers.map((s) => {
            const label = supplierLabels.get(s.supplier_id)!;
            return (
              <button
                type="button"
                className="settings-button"
                key={s.supplier_id}
                disabled={award.locked}
                onClick={() => setBatchSupplier(s.supplier_id)}
              >
                <ListPlus size={15} /> Enter quote from {label}
              </button>
            );
          })}
        </div>
      )}
      {prepare && batchSupplier && printing && (
        <SupplierQuoteEntry
          key={batchSupplier}
          request={request}
          supplierId={batchSupplier}
          label={supplierLabels.get(batchSupplier)!}
          authority={authority}
          active={printing}
          close={() => setBatchSupplier('')}
          onSaved={(next) => {
            setBatchSupplier('');
            onSaved(next);
          }}
        />
      )}
      {request.supplier_totals.length > 0 && (
        <SupplierTotals request={request} award={award} labels={supplierLabels} />
      )}
      {request.lines.map((line) => (
        <section key={line.part_number} className="quote-form-section">
          <div className="quote-title">
            <div>
              <h3>{line.part_number}</h3>
              <p>{line.description}</p>
              {line.specification && <p>Requested {specText(line.specification)}</p>}
              {!!line.needs?.length && (
                <p>
                  Build needs ·{' '}
                  {line.needs
                    .map((n) => `${n.quantity} ${line.stock_unit} by ${n.need_by}`)
                    .join(' · ')}
                </p>
              )}
              <RecommendationLink
                part={line.part_number}
                snapshot={line.recommendation}
                locked={award.locked}
                active={printing}
              />
            </div>
            <strong>
              {line.quantity} {line.stock_unit} requested
            </strong>
            <SplitChoice part={line.part_number} award={award} start={setSplitting} />
          </div>
          {printing && splitting?.part === line.part_number && award.canAward && (
            <QuoteSplitAward
              line={line}
              choices={splitting.choices}
              authority={authority}
              award={award}
              close={() => setSplitting(undefined)}
            />
          )}
          <div className="quote-table-wrap">
            <table
              className="quote-table quote-replies"
              aria-label={`Supplier replies for ${line.part_number}`}
            >
              <thead>
                <tr>
                  <th>Supplier</th>
                  <th>Quoted price</th>
                  <th>Net per {line.stock_unit}</th>
                  <th>Order amount</th>
                  <th>Lead time</th>
                  <th>Valid through</th>
                  {prepare && <th>Reply</th>}
                  {award.canAward && <th>Choose</th>}
                </tr>
              </thead>
              <tbody>
                {award.comparisons.get(line.part_number)!.bids.map((bid) => {
                  const {
                    supplier,
                    reply,
                    amounts,
                    requestId,
                    label,
                    local,
                    line: requested,
                  } = bid;
                  return (
                    <tr key={JSON.stringify([requestId, supplier.supplier_id])}>
                      <th scope="row">
                        {label}
                        {!local && (
                          <small>
                            <button
                              type="button"
                              className="quote-link quote-other-rfq"
                              disabled={award.locked}
                              aria-label={`Open RFQ ${requestId} for ${line.part_number}`}
                              onClick={() => onOpen(requestId)}
                            >
                              RFQ {requestId} <ArrowUpRight size={14} aria-hidden="true" />
                            </button>
                          </small>
                        )}
                        {!bid.comparable && (
                          <small className="quote-expired">
                            {requested.quantity} {requested.stock_unit} requested · compare
                            separately
                          </small>
                        )}
                        {reply?.reference && <small>{reply.reference}</small>}
                        {reply?.payment_terms && <small>{reply.payment_terms}</small>}
                        {reply?.specification && (
                          <small>Quoted {specText(reply.specification)}</small>
                        )}
                        {reply?.award_block && (
                          <small className="quote-expired">
                            Check specification · award blocked
                          </small>
                        )}
                        {bid.activity?.kind === 'counter' && reply && (
                          <small>
                            Buyer proposed {bid.activity.counter_price} {reply.currency} · awaiting
                            confirmation
                          </small>
                        )}
                        {local && (
                          <small>
                            <button
                              type="button"
                              className="quote-link"
                              disabled={award.locked}
                              aria-label={`Reply history for ${label}, ${line.part_number}`}
                              onClick={() =>
                                setConversation({
                                  part: line.part_number,
                                  vendor: supplier.supplier_id,
                                })
                              }
                            >
                              {prepare ? 'History & follow-up' : 'Reply history'}
                            </button>
                          </small>
                        )}
                      </th>
                      <td>
                        {reply ? (
                          <>
                            {reply.price} {reply.currency}
                            <small>
                              {reply.price_basis === 'pack'
                                ? `Per pack of ${reply.units_per_pack} ${requested.stock_unit}`
                                : `Per ${requested.stock_unit}`}
                            </small>
                            {reply.minimum_units && (
                              <small>
                                Minimum {reply.minimum_units}{' '}
                                {reply.price_basis === 'pack' ? 'packs' : requested.stock_unit}
                              </small>
                            )}
                            {amounts && (
                              <small>
                                {reply.price_basis === 'pack' &&
                                  (reply.order_units === '1'
                                    ? '1 pack · '
                                    : reply.order_units + ' packs · ')}
                                {amounts.stock} {requested.stock_unit}
                              </small>
                            )}
                            {amounts && amounts.excess !== '0' && (
                              <small className="quote-excess">
                                {amounts.excess} {requested.stock_unit} extra
                              </small>
                            )}
                          </>
                        ) : bid.activity?.kind === 'decline' ? (
                          'Declined'
                        ) : (
                          'Awaiting quote'
                        )}
                      </td>
                      <td>
                        {reply ? (
                          <>
                            {!reply.award_block && line.stock_unit === requested.stock_unit
                              ? unitPrice(reply)
                              : '—'}
                            {reply.discount_percent != null && (
                              <small>{reply.discount_percent}% off</small>
                            )}
                            {reply.tax_percent != null && <small>{reply.tax_percent}% tax</small>}
                          </>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td>
                        {reply && amounts ? (
                          <>
                            {amounts.delivered != null ? (
                              <strong>{money(amounts.delivered, reply.currency)} delivered</strong>
                            ) : (
                              <span className="quote-awaiting">{amounts.review}</span>
                            )}
                            {award.comparisons.get(line.part_number)?.lowest === reply && (
                              <small className="quote-best">Lowest total</small>
                            )}
                            <small>
                              {reply.quoted_total} {reply.currency} merchandise
                            </small>
                          </>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td>
                        {reply?.lead_days != null ? `${reply.lead_days} days` : '—'}
                        {bid.coverage ? (
                          <div className="quote-build-coverage">
                            <strong className={bid.coverage.atRisk !== '0' ? 'quote-warning' : ''}>
                              {bid.coverage.atRisk == null
                                ? 'Coverage unknown'
                                : `${bid.coverage.atRisk} ${line.stock_unit} at risk`}
                            </strong>
                            <small>
                              {bid.coverage.arrival} {bid.coverage.assumption}
                            </small>
                            <details>
                              <summary>By need date</summary>
                              {bid.coverage.dates.map((need) => (
                                <small key={need.need_by}>
                                  {need.quantity} {line.stock_unit} by {need.need_by} ·{' '}
                                  {need.atRisk == null
                                    ? 'Unknown'
                                    : need.atRisk
                                      ? 'At risk'
                                      : 'On time'}
                                </small>
                              ))}
                              <small>Estimated from this offer. No incoming stock recorded.</small>
                            </details>
                            {bid.coverage.undated !== '0' && (
                              <small>
                                {bid.coverage.undated} {line.stock_unit} undated
                              </small>
                            )}
                          </div>
                        ) : (
                          reply?.arrival_date && <small>Estimated {reply.arrival_date}</small>
                        )}
                      </td>
                      <td>
                        {reply?.valid_until || '—'}
                        {reply && !reply.award_block && !currentReply(reply) && (
                          <small className="quote-expired">Expired</small>
                        )}
                      </td>
                      {prepare && (
                        <td>
                          {local ? (
                            <button
                              type="button"
                              className="quote-link"
                              disabled={award.locked}
                              aria-label={`${reply ? 'Edit' : 'Record'} reply for ${label}, ${line.part_number}`}
                              onClick={() =>
                                setEditing({ part: line.part_number, vendor: supplier.supplier_id })
                              }
                            >
                              {reply ? 'Edit reply' : 'Record reply'}
                            </button>
                          ) : (
                            '—'
                          )}
                        </td>
                      )}
                      {award.canAward && (
                        <td>
                          {local && reply && currentReply(reply) ? (
                            <input
                              type="checkbox"
                              aria-label={'Choose ' + line.part_number + ' from ' + label}
                              checked={award.included(reply)}
                              disabled={award.locked}
                              onChange={() => award.toggle(reply)}
                            />
                          ) : (
                            '—'
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {prepare && editing?.part === line.part_number && (
            <ReplyForm
              key={JSON.stringify(editing)}
              requestId={request.request_id}
              line={line}
              supplier={request.suppliers.find((s) => s.supplier_id === editing.vendor)!}
              supplierLabel={supplierLabels.get(editing.vendor)!}
              activity={activityFor(request, line.part_number, editing.vendor)}
              previous={request.replies.find(
                (r) => r.part_number === line.part_number && r.supplier_id === editing.vendor,
              )}
              authority={authority}
              onClose={() => setEditing(null)}
              onSave={(q) => {
                setEditing(null);
                onSaved(q);
              }}
            />
          )}
        </section>
      ))}
      {printing &&
        supplierToPrint &&
        createPortal(
          <SupplierRfqSheet request={request} supplier={supplierToPrint} />,
          document.body,
        )}
    </section>
  );
}
