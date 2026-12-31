import { useState } from 'react';
import { ArrowLeft, ChevronLeft, ChevronRight, Copy, Search } from 'lucide-react';
import { salesOrders, salesSource, type SalesSession } from './salesClient';
import type { SalesSummary, SalesRegisterQuery } from './generated/types.gen';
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

function ImportedOrder({
  active,
  seller,
  propose,
  order,
  generation,
  back,
}: Page & { propose: Propose; order: string; generation: string; back: () => void }) {
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<string[]>([]);
  const { data, error, retry } = useSalesRead(active, seller, salesSource, {
    order_number: order,
    offset,
    limit: pageSize,
  });
  const changed = data && data.generation_id !== generation;
  return (
    <section className="sales-section" aria-label="Imported sales order">
      <div className="sales-tools">
        <button type="button" className="settings-button" onClick={back}>
          <ArrowLeft size={15} />
          Back to orders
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
            {selected.length ? 'Copy selected (' + selected.length + ')' : 'Copy all open lines'} to
            draft
          </button>
        )}
        {data && <SalesPager offset={offset} total={data.total} change={setOffset} />}
      </div>
      <div className="sales-scroll sales-results">
        <p className="sales-description">
          Imported from pc/MRP. Open lines are read only. Choose up to 100 across pages to start a
          new draft using the ordered quantities and no deliveries.
          {data && data.total > 100 && !selected.length && (
            <strong> Select lines to enable copying.</strong>
          )}
          {data && <span> As of {new Date(data.captured_at).toLocaleString()}</span>}
        </p>
        {changed ? (
          <SalesNotice error="The import changed. Go back to orders and select the lines again." />
        ) : !data ? (
          <SalesNotice error={error} retry={retry} />
        ) : !data.items.length ? (
          <SalesNotice
            empty={
              offset
                ? 'Return to the first page to see the current results.'
                : 'This order has no open lines.'
            }
          />
        ) : (
          <div
            className="sales-table-wrap"
            role="region"
            aria-label="Open order lines"
            tabIndex={0}
          >
            <table className="workspace-data sales-table">
              <thead>
                <tr>
                  <th scope="col">Copy</th>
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
                      <input
                        type="checkbox"
                        aria-label={'Copy line ' + (offset + index + 1) + ' · ' + line.part_number}
                        checked={selected.includes(line.source_line_id)}
                        disabled={selected.length >= 100 && !selected.includes(line.source_line_id)}
                        onChange={(event) =>
                          setSelected(
                            event.target.checked
                              ? [...selected, line.source_line_id]
                              : selected.filter((id) => id !== line.source_line_id),
                          )
                        }
                      />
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

export function SalesRegister({
  active,
  seller,
  open,
  propose,
}: Page & { open: (id: string) => void; propose: Propose }) {
  const [selected, select] = useState<{ number: string; generation: string }>();
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const [status, setStatus] = useState<SalesSummary['status'] | ''>('');
  const [origin, setOrigin] = useState<NonNullable<SalesRegisterQuery['origin']>>('all');
  const query = useSalesFilter(search);
  const { data, error, retry } = useSalesRead(
    active && !selected && query !== undefined,
    seller,
    salesOrders,
    { query, status: status || null, origin, offset, limit: pageSize },
  );
  if (selected)
    return (
      <ImportedOrder
        active={active}
        seller={seller}
        order={selected.number}
        generation={selected.generation}
        back={() => select(undefined)}
        propose={propose}
      />
    );
  return (
    <section className="sales-section" aria-label="Order register">
      <div className="sales-tools">
        <SalesSearchBox
          value={search}
          change={(text) => {
            setSearch(text);
            setOffset(0);
          }}
        />
        <label>
          Order source
          <select
            value={origin}
            onChange={(e) => {
              setOrigin(e.target.value as typeof origin);
              setOffset(0);
            }}
          >
            <option value="all">All sources</option>
            <option value="imported">Imported</option>
            <option value="companion">Created here</option>
          </select>
        </label>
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
          Open an order to see its lines. Imported orders show open lines from the latest capture.{' '}
          {data && <span>Imported as of {new Date(data.captured_at).toLocaleString()}</span>}
        </p>
        {!data ? (
          <SalesNotice error={error} retry={retry} />
        ) : !data.items.length ? (
          <SalesNotice
            empty={
              offset
                ? 'Return to the first page to see the current results.'
                : search || status || origin !== 'all'
                  ? 'No orders match these filters.'
                  : 'No orders yet. Choose New draft to start one.'
            }
            reset={
              search || status || origin !== 'all'
                ? () => {
                    setSearch('');
                    setStatus('');
                    setOrigin('all');
                    setOffset(0);
                  }
                : undefined
            }
          />
        ) : (
          <div
            className="sales-table-wrap"
            role="region"
            aria-label="Sales order list"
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
                  <tr
                    key={
                      'order_id' in order
                        ? 'local/' + order.order_id
                        : 'imported/' + order.order_number
                    }
                  >
                    <th scope="row">
                      <button
                        type="button"
                        className="workspace-part-number"
                        onClick={() =>
                          'order_id' in order
                            ? open(order.order_id)
                            : select({ number: order.order_number, generation: data.generation_id })
                        }
                      >
                        {order.order_number}
                      </button>
                      <small>
                        {'order_id' in order ? 'Created here · Rev ' + order.revision : 'Imported'}
                      </small>
                    </th>
                    <td>
                      <span data-status={order.status ?? 'open'}>
                        {label[order.status ?? 'open']}
                      </span>
                    </td>
                    <td>{order.customer || 'Customer needed'}</td>
                    <td>{order.customer_po || '—'}</td>
                    <td>{order.ordered_on ?? '—'}</td>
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
