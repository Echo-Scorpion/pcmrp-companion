import { useState } from 'react';
import { ArrowLeft, ChevronLeft, ChevronRight, Copy, Search } from 'lucide-react';
import { salesList, salesSource, type SalesSession } from './salesClient';
import type { SalesSummary } from './generated/types.gen';
import { label, pageSize, useSalesFilter, useSalesRead, type Propose } from './salesState';

type Page = { active: boolean; seller: SalesSession };
export function SalesSearchBox({
  value,
  change,
  placeholder = 'Order, customer, PO, part or serial',
}: {
  value: string;
  change: (value: string) => void;
  placeholder?: string;
}) {
  return (
    <label className="sales-search">
      <Search size={16} aria-hidden="true" />
      <input
        type="search"
        aria-label={placeholder}
        maxLength={256}
        value={value}
        onChange={(event) => change(event.target.value)}
        placeholder={placeholder}
      />
    </label>
  );
}

export function SalesPager({
  offset,
  total,
  change,
}: {
  offset: number;
  total: number;
  change: (offset: number) => void;
}) {
  if (offset > 0 && offset >= total)
    return (
      <div className="sales-pager">
        <span role="status">
          Page no longer available · {total} {total === 1 ? 'result' : 'results'}
        </span>
        <button className="settings-button" type="button" onClick={() => change(0)}>
          First page
        </button>
      </div>
    );
  return (
    <div className="sales-pager">
      <span role="status">
        {total
          ? Math.min(offset + 1, total) + '–' + Math.min(offset + pageSize, total) + ' of ' + total
          : '0 results'}
      </span>
      <button
        type="button"
        className="settings-button"
        aria-label="Previous page"
        disabled={!offset}
        onClick={() => change(Math.max(0, offset - pageSize))}
      >
        <ChevronLeft size={16} />
      </button>
      <button
        type="button"
        className="settings-button"
        aria-label="Next page"
        disabled={offset + pageSize >= total}
        onClick={() => change(offset + pageSize)}
      >
        <ChevronRight size={16} />
      </button>
    </div>
  );
}

export function SalesNotice({
  error,
  empty,
  retry,
  retryLabel = 'Try again',
  reset,
}: {
  error?: string;
  empty?: string;
  retry?: () => void;
  retryLabel?: string;
  reset?: () => void;
}) {
  if (error)
    return (
      <p className="sales-warning" role="alert">
        {error}
        {retry && (
          <button type="button" className="settings-button" onClick={retry}>
            {retryLabel}
          </button>
        )}
      </p>
    );
  return (
    <p className="sales-empty" role="status">
      {empty ?? 'Loading sales orders…'}
      {empty && reset && (
        <button type="button" className="settings-button" onClick={reset}>
          Clear filters
        </button>
      )}
    </p>
  );
}

export function SalesSourceRegister({ active, seller, propose }: Page & { propose: Propose }) {
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const [source, setSource] = useState<{
    number: string;
    generation: string;
    listOffset: number;
  }>();
  const order = source?.number;
  const [selected, setSelected] = useState<string[]>([]);
  const query = useSalesFilter(search);
  const { data, error, retry } = useSalesRead(active && query !== undefined, seller, salesSource, {
    query: order ? '' : query,
    order_number: order,
    offset,
    limit: pageSize,
  });
  const changed = source && data && data.generation_id !== source.generation;
  function pickOrder(number?: string) {
    setSource(
      number && data ? { number, generation: data.generation_id, listOffset: offset } : undefined,
    );
    setSelected([]);
    setOffset(number ? 0 : (source?.listOffset ?? 0));
  }
  return (
    <section className="sales-section" aria-label="pc/MRP orders">
      <div className="sales-tools">
        {order ? (
          <>
            <button type="button" className="settings-button" onClick={() => pickOrder()}>
              <ArrowLeft size={15} /> All open orders
            </button>
            <h2>{order}</h2>
            {!changed && data && data.total > 0 && (
              <button
                className="workspace-primary"
                type="button"
                disabled={(selected.length || data.total) > 100}
                onClick={() =>
                  propose({
                    action: 'duplicate',
                    generation: data.generation_id,
                    template: { source: 'pcmrp', order_number: order, revision: null, selected },
                  })
                }
              >
                <Copy size={15} />{' '}
                {selected.length
                  ? 'Copy selected (' + selected.length + ')'
                  : 'Copy all open lines'}{' '}
                to draft
              </button>
            )}
          </>
        ) : (
          <SalesSearchBox
            value={search}
            change={(text) => {
              setSearch(text);
              setOffset(0);
            }}
          />
        )}
        {data && <SalesPager offset={offset} total={data.total} change={setOffset} />}
      </div>
      <div className="sales-scroll sales-results">
        <p className="sales-description">
          {order
            ? 'Choose up to 100 lines across pages. A draft copies the ordered quantities and starts with no deliveries.'
            : 'Open an order number to copy lines into a new draft. These pc/MRP lines are read only. Find saved drafts in Companion orders.'}
          {order && data && data.total > 100 && !selected.length && (
            <strong> Select lines to enable copying.</strong>
          )}
          {data && <span> Snapshot {new Date(data.captured_at).toLocaleString()}</span>}
        </p>
        {changed ? (
          <SalesNotice error="The pc/MRP snapshot changed. Return to All open orders and select the lines again." />
        ) : !data ? (
          <SalesNotice error={error} retry={retry} />
        ) : !data.items.length ? (
          <SalesNotice
            empty={
              offset
                ? 'Return to the first page to see the current results.'
                : order
                  ? 'This order has no open lines.'
                  : search
                    ? 'No open lines match this search.'
                    : 'No open pc/MRP lines. Choose New draft to start an order.'
            }
            reset={
              !order && search
                ? () => {
                    setSearch('');
                    setOffset(0);
                  }
                : undefined
            }
          />
        ) : (
          <div
            className="sales-table-wrap"
            role="region"
            aria-label="Open pc/MRP lines"
            tabIndex={0}
          >
            <table className="workspace-data sales-table">
              <thead>
                <tr>
                  <th scope="col">{order ? 'Copy' : 'Sales order'}</th>
                  <th scope="col">Customer / PO</th>
                  <th scope="col">Part / serial</th>
                  <th scope="col">Required</th>
                  <th scope="col" className="sales-num">
                    Ordered
                  </th>
                  <th className="sales-num" scope="col">
                    Filled
                  </th>
                  <th scope="col" className="sales-num">
                    Remaining
                  </th>
                  <th scope="col">Unit</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((line, index) => (
                  <tr key={line.source_line_id}>
                    <th scope="row">
                      {order ? (
                        <input
                          type="checkbox"
                          aria-label={
                            'Copy line ' + (offset + index + 1) + ' · ' + line.part_number
                          }
                          checked={selected.includes(line.source_line_id)}
                          disabled={
                            selected.length >= 100 && !selected.includes(line.source_line_id)
                          }
                          onChange={(event) =>
                            setSelected(
                              event.target.checked
                                ? [...selected, line.source_line_id]
                                : selected.filter((id) => id !== line.source_line_id),
                            )
                          }
                        />
                      ) : (
                        <button
                          type="button"
                          className="workspace-part-number"
                          onClick={() => pickOrder(line.order_number)}
                        >
                          {line.order_number}
                        </button>
                      )}
                      {line.ordered_on && <small>{line.ordered_on}</small>}
                    </th>
                    <td>
                      {line.customer || 'Unknown customer'}
                      <small>
                        {line.account_number && 'Account ' + line.account_number + ' · '}
                        {line.customer_po ? 'PO ' + line.customer_po : 'No PO'}
                      </small>
                    </td>
                    <td>
                      <strong>{line.part_number}</strong>
                      {line.serial && <span> · {line.serial}</span>}
                      {line.description && <small>{line.description}</small>}
                      {line.backlog && (
                        <small className="sales-caution">Aerial backlog · Part</small>
                      )}
                    </td>
                    <td>
                      {line.required_on ?? 'Unknown'}
                      {line.ship_date && <small>Ship date {line.ship_date}</small>}
                    </td>
                    <td className="sales-num">{line.quantity}</td>
                    <td className="sales-num">{line.fulfilled}</td>
                    <td className="sales-num">
                      <strong>{line.remaining}</strong>
                    </td>
                    <td>{line.unit || 'Unknown'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}

export function SalesRegister({ active, seller, open }: Page & { open: (id: string) => void }) {
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const [status, setStatus] = useState<SalesSummary['status'] | ''>('');
  const query = useSalesFilter(search);
  const { data, error, retry } = useSalesRead(active && query !== undefined, seller, salesList, {
    query,
    status: status || null,
    offset,
    limit: pageSize,
  });
  return (
    <section className="sales-section" aria-label="Companion orders">
      <div className="sales-tools">
        <SalesSearchBox
          value={search}
          change={(text) => {
            setSearch(text);
            setOffset(0);
          }}
        />
        <label>
          Status
          <select
            value={status}
            onChange={(event) => {
              setStatus(event.target.value as typeof status);
              setOffset(0);
            }}
          >
            <option value="">All orders</option>
            {Object.entries(label).map(([value, text]) => (
              <option key={value} value={value}>
                {text}
              </option>
            ))}
          </select>
        </label>
        {data && <SalesPager offset={offset} total={data.total} change={setOffset} />}
      </div>
      <div className="sales-scroll sales-results">
        <p className="sales-description">
          Open an order number for its schedule and revision history. Search includes the original
          PO for copied orders. The table shows the current customer PO.
        </p>
        {!data ? (
          <SalesNotice error={error} retry={retry} />
        ) : !data.items.length ? (
          <SalesNotice
            empty={
              offset
                ? 'Return to the first page to see the current results.'
                : search || status
                  ? 'No orders match these filters.'
                  : 'No Companion orders yet. Start a draft or copy a pc/MRP order.'
            }
            reset={
              search || status
                ? () => {
                    setSearch('');
                    setStatus('');
                    setOffset(0);
                  }
                : undefined
            }
          />
        ) : (
          <div
            className="sales-table-wrap"
            role="region"
            aria-label="Companion order list"
            tabIndex={0}
          >
            <table className="workspace-data sales-table">
              <thead>
                <tr>
                  <th scope="col">Order</th>
                  <th scope="col">Status</th>
                  <th scope="col">Customer</th>
                  <th scope="col">Customer PO</th>
                  <th scope="col">Ordered</th>
                  <th scope="col">Next required</th>
                  <th scope="col" className="sales-num">
                    Lines
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((order) => (
                  <tr key={order.order_id}>
                    <th scope="row">
                      <button
                        type="button"
                        className="workspace-part-number"
                        onClick={() => open(order.order_id)}
                      >
                        {order.order_number}
                      </button>
                      <small>Rev {order.revision}</small>
                    </th>
                    <td>
                      <span data-status={order.status}>{label[order.status]}</span>
                    </td>
                    <td>{order.customer || 'Customer needed'}</td>
                    <td>{order.customer_po || '—'}</td>
                    <td>{order.ordered_on}</td>
                    <td>{order.due_on ?? '—'}</td>
                    <td className="sales-num">{order.line_count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  );
}
