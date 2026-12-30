import { catalogSearchDelay } from './catalogSearchDelay';
import { prepareRowRange, selectedRowCheckbox } from '../lib/rowSelection';
import { PartNumberLink } from './PartNumberLink';
import { useEffect, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { sameContext } from '../lib/remoteProtocol';
import { searchOpenSalesOrders } from './client';
import { useSourceCheck } from './sourceCheck';
import { usePickerSelection } from './usePickerSelection';
import type {
  SalesOrderResponse,
  SalesOrderSearchQuery,
  ServiceContext,
} from './generated/types.gen';

const pageSize = 500;
const control = 'rounded border border-surface-3 px-2 py-1 text-sm disabled:opacity-50';
const statusClasses = {
  OVERDUE: 'bg-error/20 text-error',
  'AT RISK': 'bg-warning/20 text-warning',
  'ON TRACK': 'bg-success/20 text-success',
  'NO DATE': 'bg-surface-3 text-steel',
} as const;

export default function OpenOrderPicker({
  initialQuery,
  context,
  selected,
  onSelect,
}: {
  initialQuery?: string;
  context: ServiceContext;
  selected: string[];
  onSelect: (orders: string[], generation: string) => void;
}) {
  const toggle = usePickerSelection(selected, onSelect);
  const [criteria, setCriteria] = useState<{
    query: string;
    offset: number;
    urgency: NonNullable<SalesOrderSearchQuery['urgency']>;
  }>({ query: initialQuery ?? '', offset: 0, urgency: 'all' });
  const [result, setResult] = useState<{
    criteria: typeof criteria;
    response?: SalesOrderResponse;
    legacyDates?: boolean;
  } | null>(null);
  useEffect(() => {
    const stop = new AbortController();
    const timer = setTimeout(
      () => {
        const search = (body: SalesOrderSearchQuery) =>
          searchOpenSalesOrders({
            headers: { 'X-PCMRP-Contract': 'companion-v1' },
            body,
            signal: stop.signal,
          });
        void search({ ...criteria, limit: pageSize })
          .then(async (reply) => {
            if (stop.signal.aborted) return;
            // The previous service accepts the same search without the due-status field.
            const legacyDates = reply.response?.status === 400;
            const { data } = legacyDates
              ? await search({ query: criteria.query, offset: criteria.offset, limit: pageSize })
              : reply;
            if (stop.signal.aborted) return;
            setResult({
              criteria,
              legacyDates: legacyDates && !!data,
              response:
                data?.contract === 'companion-v1' && sameContext(data.context, context)
                  ? data
                  : undefined,
            });
          })
          .catch(() => {
            if (!stop.signal.aborted) setResult({ criteria });
          });
      },
      criteria.offset ? 0 : catalogSearchDelay(criteria.query),
    );
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [context, criteria]);
  const response = result?.criteria === criteria ? result.response : undefined;
  const currentCheck = useSourceCheck(context, response?.generation_id);
  const orders = new Map<string, SalesOrderResponse['result']['items']>();
  for (const line of response?.result.items ?? []) {
    const lines = orders.get(line.sales_order) ?? [];
    lines.push(line);
    orders.set(line.sales_order, lines);
  }
  const selectOrder = (order: string, shift: boolean) => {
    if (response) toggle(response, response.generation_id, [...orders.keys()], order, shift);
  };
  return (
    <fieldset className="open-order-picker space-y-2">
      <legend className="font-semibold">Open Sales Orders</legend>
      <label className="order-search block text-sm">
        Find by order, customer or part
        <input
          className="block w-full max-w-md rounded border border-surface-3 bg-surface-1 px-3 py-2"
          type="search"
          value={criteria.query}
          maxLength={256}
          onChange={(event) => setCriteria({ ...criteria, query: event.target.value, offset: 0 })}
        />
      </label>
      <label className="order-urgency inline-flex items-center gap-2 text-sm">
        Due status
        <select
          className={control}
          disabled={result?.legacyDates}
          value={result?.legacyDates ? 'all' : criteria.urgency}
          onChange={(event) =>
            setCriteria({
              ...criteria,
              urgency: event.target.value as typeof criteria.urgency,
              offset: 0,
            })
          }
        >
          <option value="all">All dates</option>
          <option value="OVERDUE">Overdue</option>
          <option value="AT RISK">Due within 7 days</option>
          <option value="ON TRACK">On track</option>
          <option value="NO DATE">No date</option>
        </select>
      </label>
      {result?.legacyDates && (
        <p className="text-sm text-steel">Due dates require the updated Companion service.</p>
      )}
      {!response ? (
        result?.criteria === criteria ? (
          <p role="alert">
            Open orders could not be loaded.{' '}
            <button className={control} type="button" onClick={() => setCriteria({ ...criteria })}>
              Retry search
            </button>
          </p>
        ) : (
          <p role="status">Loading open orders…</p>
        )
      ) : (
        <>
          {response.freshness.is_stale && !currentCheck && (
            <p className="text-warning">Order data has an old or unknown capture time.</p>
          )}
          {!response.result.total && <p>No matching open orders.</p>}
          <div className="order-results max-h-64 overflow-y-auto divide-y divide-surface-3">
            {[...orders].map(([order, lines]) => (
              <div
                className="order-choice py-1"
                data-selected={selected.includes(order)}
                key={order}
                onMouseDown={prepareRowRange}
                onClick={(event) => {
                  if (selectedRowCheckbox(event)) selectOrder(order, event.shiftKey);
                }}
              >
                <div className="order-identity flex flex-wrap gap-2 items-center">
                  <input
                    type="checkbox"
                    data-row-checkbox
                    aria-label={`Select Sales Order ${order}`}
                    checked={selected.includes(order)}
                    onChange={({ nativeEvent }) =>
                      selectOrder(order, nativeEvent instanceof MouseEvent && nativeEvent.shiftKey)
                    }
                  />
                  <strong className="order-number">
                    {/^SO\b|^SO\d/i.test(order) ? order : `SO ${order}`}
                  </strong>
                  <span className="order-customer">
                    {lines[0].customer.split(/[,\r\n]/, 1)[0].trim() || lines[0].customer}
                  </span>
                  {lines[0].ship_status && (
                    <span
                      className={`order-due rounded px-1.5 py-0.5 text-xs ${statusClasses[lines[0].ship_status]}`}
                      title="Earliest requested date among the open lines"
                    >
                      {lines[0].ship_status}
                      {lines[0].due_date && ` · ${lines[0].due_date}`}
                    </span>
                  )}
                </div>
                <div className="order-detail relative">
                  <span className="order-description block min-h-5 cursor-pointer truncate ps-6 leading-5">
                    {lines[0].description.trim().split(/\r?\n/, 1)[0] || lines[0].part_number}
                  </span>
                  <details className="group">
                    <summary
                      className="absolute start-0 top-0 flex h-5 w-5 cursor-pointer list-none items-center justify-center rounded hover:bg-surface-3"
                      aria-label={`Line items for ${order}`}
                      title={`Line items for ${order}`}
                    >
                      <ChevronRight size={14} aria-hidden="true" className="group-open:rotate-90" />
                    </summary>
                    <ul className="order-lines ms-6 text-sm text-steel">
                      {lines.map((line, i) => (
                        <li key={i}>
                          <PartNumberLink partNumber={line.part_number} /> · {line.description}
                        </li>
                      ))}
                    </ul>
                  </details>
                </div>
              </div>
            ))}
          </div>
          {response.result.total > pageSize && (
            <div className="order-pages flex items-center gap-2">
              <button
                type="button"
                className={control}
                disabled={!criteria.offset}
                onClick={() =>
                  setCriteria({ ...criteria, offset: Math.max(0, criteria.offset - pageSize) })
                }
              >
                Previous lines
              </button>
              <span>
                Lines {criteria.offset + 1}–{criteria.offset + response.result.items.length} of{' '}
                {response.result.total}
              </span>
              <button
                type="button"
                className={control}
                disabled={criteria.offset + response.result.items.length >= response.result.total}
                onClick={() => setCriteria({ ...criteria, offset: criteria.offset + pageSize })}
              >
                Next lines
              </button>
            </div>
          )}
        </>
      )}
    </fieldset>
  );
}
