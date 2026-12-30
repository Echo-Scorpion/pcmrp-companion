import { useEffect, useRef, useState } from 'react';
import type { InventoryResponse, InventoryRow } from './generated/types.gen';
import type { SupplierChoice } from './purchasingSupplierChoice';
import type { SupplierTerms } from './purchasingSupplierLookup';
import { activeOffer, quotedMinimum } from './supplierFit';
import { listQuotes, readQuote, type QuoteList, type QuoteRequest } from './supplierQuoteClient';

type Props = {
  row: InventoryRow;
  view: InventoryResponse;
  saved: SupplierChoice | null;
  terms: SupplierTerms;
  fingerprints: Map<string, string>;
  onAccessLost: () => void;
};

function Results({
  request,
  row,
  view,
  saved,
  terms,
  fingerprints,
}: Props & { request: QuoteRequest }) {
  const lines = request.lines.filter((line) => line.part_number === terms.partno);
  if (lines.length !== 1) return <p role="alert">Check the part on this request.</p>;
  const line = lines[0];
  const origin = line.recommendation;
  const linked =
    origin &&
    origin.generation_id === view.generation_id &&
    origin.policy_revision === view.policy_revision &&
    origin.shortage === row.to_make &&
    origin.purchase_quantity === row.purchase_sizing?.purchase_quantity &&
    origin.purchase_unit === row.purchase_sizing?.purchase_unit;
  const asOf = view.result.planning?.as_of_date;
  return (
    <>
      <p>
        Request {request.request_id} · {line.quantity} {line.stock_unit}
        {!linked &&
          (origin
            ? ' · Plan changed. Check the request.'
            : ' · No link to this plan. Check the request.')}
      </p>
      <ul>
        {terms.options.map((option) => {
          const id = option.supplier_id;
          const remembered = saved?.id === id;
          const { reply, message } = activeOffer(request, terms.partno, id);
          const result =
            message ??
            (reply
              ? quotedMinimum(
                  row,
                  terms,
                  option,
                  line,
                  reply,
                  asOf ?? '',
                  remembered && saved.fingerprint !== fingerprints.get(id),
                )
              : 'Check the supplier and reply.');
          return (
            <li key={id}>
              <strong>
                {option.name} · {id}
                {remembered ? ' · Saved here' : ''}
              </strong>
              <span className={result === 'Meets minimum' ? undefined : 'mrp-check'}>{result}</span>
              {reply && (
                <small>
                  Reply {reply.revision}
                  {reply.reference && ' · ' + reply.reference}
                  {reply.minimum_units != null && (
                    <>
                      {' '}
                      · Minimum {reply.minimum_units}{' '}
                      {reply.price_basis === 'pack'
                        ? `× ${reply.units_per_pack} ${line.stock_unit} per pack`
                        : line.stock_unit}
                    </>
                  )}
                  {reply.valid_until
                    ? ' · Valid through ' + reply.valid_until
                    : ' · Expiry unrecorded'}
                </small>
              )}
            </li>
          );
        })}
      </ul>
      <p>
        Checks the planned quantity against this request only{asOf ? ' as of ' + asOf : ''}.
        Agreement eligibility is unverified. Confirm current terms before ordering.
      </p>
    </>
  );
}

export function QuotedMinimums(props: Props) {
  const { view, onAccessLost, terms } = props;
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const [page, setPage] = useState<QuoteList>();
  const [selected, setSelected] = useState<QuoteRequest>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function load(id?: string, before?: string) {
    active.current?.abort();
    const request = new AbortController();
    active.current = request;
    setError('');
    setSelected(undefined);
    setBusy(true);
    const authority = { context: view.context, onAccessLost };
    try {
      if (id) {
        const detail = await readQuote(authority, id, request.signal);
        if (!request.signal.aborted) setSelected(detail);
      } else {
        setPage(undefined);
        const list = await listQuotes(authority, '', before, request.signal, terms.partno);
        if (!request.signal.aborted) setPage(list);
      }
    } catch (problem) {
      if (!request.signal.aborted)
        setError(problem instanceof Error ? problem.message : 'Quotes could not be loaded.');
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  }
  const requests = page?.requests.filter((r) => r.part_numbers.includes(terms.partno));
  return (
    <section className="mrp-quoted-minimums" aria-label="Quoted minimums">
      <button
        type="button"
        className="workspace-secondary"
        disabled={busy}
        onClick={() => void load()}
      >
        {page ? 'Refresh requests' : 'Check quoted minimums'}
      </button>
      {page?.next_before_id && (
        <button
          type="button"
          className="workspace-secondary"
          disabled={busy}
          onClick={() => void load(undefined, page.next_before_id ?? undefined)}
        >
          Earlier requests
        </button>
      )}
      {busy && <p role="status">Checking requests…</p>}
      {error && <p role="alert">{error}</p>}
      {requests &&
        (!requests.length ? (
          <p role="status">No matching requests here.</p>
        ) : (
          <label>
            Quote request for {terms.partno}
            <select
              value={selected?.request_id ?? ''}
              disabled={busy}
              onChange={(event) => void load(event.target.value)}
            >
              <option value="" disabled>
                Choose a request
              </option>
              {requests.map((r) => (
                <option key={r.request_id} value={r.request_id}>
                  {r.request_id} · {r.created_at.slice(0, 10)} · {r.supplier_names.join(', ')}
                </option>
              ))}
            </select>
          </label>
        ))}
      {selected && <Results {...props} request={selected} />}
    </section>
  );
}
