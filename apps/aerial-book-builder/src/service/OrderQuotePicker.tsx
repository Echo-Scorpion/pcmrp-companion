import { useEffect, useRef, useState } from 'react';
import Big from 'big.js';
import { ChevronRight, Plus, RefreshCw } from 'lucide-react';
import { LookupDialog } from './LookupDialog';
import { listQuotes, readQuote } from './supplierQuoteClient';
import type { PurchaseDocument, QuoteDetail, QuoteListResponse } from './generated/types.gen';
import { currentReply, draftRows, money, type EditableLine } from './purchaseProjection';
import { specText } from './quoteReview';
import { problemText, useBuyerFilter } from './purchaseBoard';
import type { BuyerIdentity } from './purchaseClient';

type PickerProps = {
  active: boolean;
  buyer: BuyerIdentity;
  document: PurchaseDocument;
  lines: EditableLine[];
  close: () => void;
  choose: (line: EditableLine) => void;
  preserveBlankFreight: boolean;
};

export function OrderQuotePicker(props: PickerProps) {
  const { active, buyer, document, close } = props;
  const [search, setSearch] = useState('');
  const filter = useBuyerFilter(search);
  const input = useRef<HTMLInputElement>(null);
  return (
    <LookupDialog
      title="Add quoted parts"
      active={active}
      closeLabel="Close quote selector"
      onClose={close}
    >
      <div className="po-modal po-wide">
        <p>
          Replies from <strong>{document.supplier_name}</strong> · {document.supplier_id} ·{' '}
          {document.currency}
        </p>
        <label>
          Search by part or request
          <input
            ref={input}
            type="search"
            placeholder="Part, supplier or RFQ 103"
            maxLength={128}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        {search && (
          <button
            type="button"
            className="po-link"
            onClick={() => {
              setSearch('');
              input.current?.focus();
            }}
          >
            Clear search
          </button>
        )}
        {/* Remove the previous actions as soon as typing starts, including
            during the search delay. Never restore detail from an old lookup. */}
        {active &&
          (search.trim() === filter ? (
            <QuoteResults
              key={JSON.stringify([buyer.context, filter])}
              {...props}
              filter={filter}
            />
          ) : (
            <p role="status">Searching requests…</p>
          ))}
        <div className="po-actions">
          <button type="button" className="workspace-primary" onClick={close}>
            Done
          </button>
        </div>
      </div>
    </LookupDialog>
  );
}

function QuoteResults({
  buyer,
  document,
  lines,
  choose,
  preserveBlankFreight,
  filter,
}: PickerProps & { filter: string }) {
  const [before, setBefore] = useState<string>();
  const [list, setList] = useState<QuoteListResponse>();
  // An unfiltered draft can open its own RFQ even if it predates the first page.
  const [id, setId] = useState(filter ? undefined : lines[0]?.request_id);
  const [request, setRequest] = useState<QuoteDetail>();
  const [problem, setProblem] = useState('');
  const [detailProblem, setDetailProblem] = useState('');
  const [retry, setRetry] = useState(0);
  const [detailRetry, setDetailRetry] = useState(0);
  useEffect(() => {
    const ctl = new AbortController();
    void listQuotes(buyer, filter, before, ctl.signal)
      .then((next) => {
        if (ctl.signal.aborted) return;
        setProblem('');
        if (!before && filter && next.requests.length === 1) {
          const only = next.requests[0];
          if (only.supplier_names.includes(document.supplier_name) && only.reply_count > 0)
            setId(only.request_id);
        }
        setList((old) =>
          before && old ? { ...next, requests: [...old.requests, ...next.requests] } : next,
        );
      })
      .catch((error) => {
        if (!ctl.signal.aborted) setProblem(problemText(error));
      });
    return () => ctl.abort();
  }, [buyer, document.supplier_name, filter, before, retry]);
  useEffect(() => {
    if (!id) return;
    const ctl = new AbortController();
    void readQuote(buyer, id, ctl.signal)
      .then((next) => {
        if (ctl.signal.aborted) return;
        if (next.request_id !== id) {
          setDetailProblem('The reply does not match this request. Check the request again.');
          return;
        }
        setRequest(next);
        setDetailProblem('');
      })
      .catch((error) => {
        if (!ctl.signal.aborted) setDetailProblem(problemText(error));
      });
    return () => ctl.abort();
  }, [buyer, id, detailRetry]);
  const matches =
    list?.requests.filter(
      (item) => item.supplier_names.includes(document.supplier_name) && item.reply_count > 0,
    ) ?? [];
  const selected = !detailProblem && request?.request_id === id ? request : undefined;
  const options = selected?.suppliers.some(
    (v) => v.supplier_id === document.supplier_id && v.name === document.supplier_name,
  )
    ? draftRows(selected, document.supplier_id).filter(
        (item) => item.offer.currency === document.currency,
      )
    : [];
  return (
    <div className="po-quote-picker">
      <div>
        {problem ? (
          <p role="alert">
            {problem}{' '}
            <button
              type="button"
              onClick={() => {
                setProblem('');
                setRetry((value) => value + 1);
              }}
            >
              Retry search
            </button>
          </p>
        ) : (
          !list && <p role="status">Searching requests…</p>
        )}
        {matches.map((q) => (
          <button
            className="po-summary"
            type="button"
            key={q.request_id}
            aria-current={id === q.request_id}
            onClick={() => {
              if (id === q.request_id && !detailProblem) return;
              setRequest(undefined);
              setDetailProblem('');
              if (id === q.request_id) setDetailRetry((value) => value + 1);
              setId(q.request_id);
            }}
          >
            <span>
              <strong>RFQ {q.request_id}</strong>
              <ChevronRight size={16} />
            </span>
            <small>{q.part_numbers.join(' · ')}</small>
          </button>
        ))}
        {list && !matches.length && (
          <p className="po-message" role="status">
            No matching replies in these results.
          </p>
        )}
        {list?.next_before_id && (
          <button
            type="button"
            disabled={!!problem || before === list.next_before_id}
            onClick={() => setBefore(list.next_before_id!)}
          >
            {before === list.next_before_id && !problem ? 'Loading…' : 'Earlier requests'}
          </button>
        )}
      </div>
      <div>
        {detailProblem ? (
          <p role="alert">
            {detailProblem}{' '}
            <button
              type="button"
              onClick={() => {
                setDetailProblem('');
                setDetailRetry((value) => value + 1);
              }}
            >
              Retry reply
            </button>
          </p>
        ) : (
          id && !selected && <p role="status">Loading RFQ {id}…</p>
        )}
        {!id && matches.length > 0 && <p>Choose a request to see its quoted parts.</p>}
        {selected && <h3>RFQ {selected.request_id}</h3>}
        {selected && !options.length && <p>No matching prices for this supplier and currency.</p>}
        {options.map((line) => {
          const prior = lines.find((item) => item.part_number === line.part_number);
          const same =
            prior &&
            prior.request_id === line.request_id &&
            prior.offer.revision === line.offer.revision;
          const expired = !currentReply(line.offer);
          const fee = line.offer.freight;
          // A new positive charge either changes the issued freight or
          // needs a freight override. Both are locked after receiving.
          const conflicts = preserveBlankFreight && fee != null && Big(fee).gt(0);
          const full = !prior && lines.length >= 25;
          const action = line.offer.award_block
            ? 'Check specification'
            : expired
              ? 'Expired'
              : same
                ? 'Included'
                : prior
                  ? 'Use this reply'
                  : 'Add line';
          return (
            <div key={line.part_number} className="po-picker-line">
              <div>
                <strong>{line.part_number}</strong> · {line.description}
                {line.offer.specification && <small>{specText(line.offer.specification)}</small>}
                <small>
                  Reply {line.offer.revision} · {money(line.offer.price, document.currency)} per{' '}
                  {line.purchase_unit} · {line.units_per_purchase} {line.stock_unit}
                  {line.offer.reference ? ' · ' + line.offer.reference : ''}
                </small>
                <small>
                  {fee == null
                    ? 'Freight not quoted'
                    : 'RFQ freight ' + money(fee, document.currency)}
                </small>
                {conflicts && (
                  <small>
                    Choose a reply with freight left blank. Review extra freight on the next
                    receipt.
                  </small>
                )}
                {full && <small>Order limit reached (25 lines).</small>}
              </div>
              <button
                type="button"
                aria-label={action + ' · ' + line.part_number}
                disabled={expired || same || conflicts || full}
                onClick={() => choose(line)}
              >
                {prior ? <RefreshCw size={14} /> : <Plus size={14} />}
                {action}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
