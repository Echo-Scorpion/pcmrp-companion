import { useState } from 'react';
import type { SalesReportPage, SalesReportQuery } from './generated/types.gen';
import { salesReport, type SalesSession } from './salesClient';
import { SalesPrintButton } from './SalesPaper';
import { SalesNotice, SalesPager, SalesSearchBox } from './SalesRegister';
import {
  blockText,
  label,
  reportWindow,
  useSalesFilter,
  useSalesRead,
  type ReportPosition,
} from './salesState';

type Mode = SalesReportQuery['mode'];
const modeNames = {
  open: 'Open lines',
  remaining: 'Remaining',
  overdue: 'Overdue',
  monthly: 'By month',
  customer: 'By customer',
} as const;
const explanation = {
  open: 'Open lines and dated releases, ordered by required date. Planning excludes blocked quantities.',
  remaining:
    'Includes holds and unreleased blanket balances. A required date filter excludes unscheduled quantities.',
  overdue:
    'Current open lines promised before the selected date. The date changes the cutoff only.',
  monthly: 'Current open balance by required month, currency and stock unit.',
  customer: 'Current open balance by customer, currency and stock unit.',
};

function ReportTables({ data, open }: { data: SalesReportPage; open?: (id: string) => void }) {
  return (
    <>
      <h3>Unposted estimates · All matching lines</h3>
      <div
        className="sales-table-wrap"
        role="region"
        tabIndex={open ? 0 : undefined}
        aria-label="Sales totals by currency and unit"
      >
        <table className="workspace-data sales-table">
          <thead>
            <tr>
              <th scope="col">Group</th>
              <th scope="col">Unit</th>
              <th scope="col" className="sales-num">
                Lines
              </th>
              <th scope="col" className="sales-num">
                Remaining
              </th>
              <th scope="col" className="sales-num">
                Firm
              </th>
              <th scope="col" className="sales-num">
                To planning
              </th>
              <th scope="col" className="sales-num">
                Discount
              </th>
              <th scope="col" className="sales-num">
                Tax
              </th>
              <th scope="col" className="sales-num">
                Open value
              </th>
            </tr>
          </thead>
          <tbody>
            {data.groups.map((group) => (
              <tr key={JSON.stringify([group.group, group.unit, group.currency])}>
                <th scope="row">{group.group}</th>
                <td>{group.unit}</td>
                <td className="sales-num">{group.lines}</td>
                <td className="sales-num">{group.remaining}</td>
                <td className="sales-num">{group.firm}</td>
                <td className="sales-num">{group.projected}</td>
                <td className="sales-num">{group.open_amounts.discount}</td>
                <td className="sales-num">{group.open_amounts.tax}</td>
                <td className="sales-num">
                  <strong>
                    {group.currency} {group.open_amounts.total}
                  </strong>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h3>Order lines</h3>
      <div
        className="sales-table-wrap"
        role="region"
        tabIndex={open ? 0 : undefined}
        aria-label="Reported order lines"
      >
        <table className="workspace-data sales-table">
          <thead>
            <tr>
              <th scope="col">Order</th>
              <th scope="col">Customer / PO</th>
              <th scope="col">Part</th>
              <th scope="col">Requested</th>
              <th scope="col">Promised</th>
              <th scope="col">Required</th>
              <th scope="col" className="sales-num">
                Ordered
              </th>
              <th scope="col" className="sales-num">
                Filled
              </th>
              <th scope="col" className="sales-num">
                Remaining
              </th>
              <th scope="col" className="sales-num">
                Open value
              </th>
            </tr>
          </thead>
          <tbody>
            {data.items.map((line) => {
              const first = line.balance.first_promised_on;
              return (
                <tr key={line.line_id}>
                  <th scope="row">
                    {open ? (
                      <button
                        className="workspace-part-number"
                        type="button"
                        onClick={() => open(line.order_id)}
                      >
                        {line.order_number}
                      </button>
                    ) : (
                      line.order_number
                    )}
                    <small>
                      Rev {line.revision} · {label[line.status]}
                    </small>
                  </th>
                  <td>
                    {line.customer}
                    <small>{line.customer_po}</small>
                  </td>
                  <td>
                    {line.part_number}
                    {line.kind !== 'line' && (
                      <small>{line.kind === 'release' ? 'Release' : 'Unreleased'}</small>
                    )}
                    {line.balance.blocked && (
                      <small className="sales-caution">{blockText[line.balance.blocked]}</small>
                    )}
                  </td>
                  <td>{line.requested_on ?? '—'}</td>
                  <td>
                    {line.promised_on ?? '—'}
                    {first && first !== line.promised_on && <small>First {first}</small>}
                  </td>
                  <td>{line.required_on ?? '—'}</td>
                  <td className="sales-num">{line.quantity}</td>
                  <td className="sales-num">{line.balance.fulfilled}</td>
                  <td className="sales-num">
                    <strong>
                      {line.balance.remaining} {line.unit}
                    </strong>
                  </td>
                  <td className="sales-num">
                    {line.currency} {line.open_amounts.total}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

export default function SalesReports({
  active,
  seller,
  refresh,
  open,
}: {
  active: boolean;
  seller: SalesSession;
  refresh: number;
  open: (id: string) => void;
}) {
  const [mode, setMode] = useState<Mode>('open');
  const [search, setSearch] = useState('');
  const [cutoff, setCutoff] = useState('');
  const [from, setFrom] = useState('');
  const [through, setThrough] = useState('');
  const [position, setPosition] = useState<ReportPosition>();
  const paging = reportWindow(refresh, position);
  const query = useSalesFilter(search);
  const criteria: SalesReportQuery = {
    mode,
    query,
    as_of: mode === 'overdue' && cutoff ? cutoff : null,
    from_on: from || null,
    through_on: through || null,
    ...paging,
  };
  const invalid = !!through && from > through;
  const { data, error, retry } = useSalesRead(
    active && !invalid && query !== undefined,
    seller,
    salesReport,
    criteria,
  );
  function clearFilters() {
    setFrom('');
    setThrough('');
    setCutoff('');
    setSearch('');
    setPosition(undefined);
  }
  async function print(signal: AbortSignal) {
    if (!data || data.total > 3000)
      throw new Error('Narrow the report to 3,000 lines or fewer before printing.');
    const items = [];
    for (let start = 0; start < data.total; start += 100) {
      const page = await salesReport(
        seller,
        { ...criteria, offset: start, limit: 100, basis: data.basis },
        signal,
      );
      if (page.basis !== data.basis || page.total !== data.total)
        throw new Error('Refresh the changed report.');
      items.push(...page.items);
    }
    if (items.length !== data.total) throw new Error('Incomplete report. Refresh before printing.');
    return (
      <>
        <h1>Companion sales · {modeNames[mode]}</h1>
        <p>
          {explanation[mode]} {mode === 'overdue' ? 'Cutoff ' : 'Business date '}
          {data.as_of}
        </p>
        <p>
          {query && 'Search “' + query + '” · '}Required {from || 'any start'} to{' '}
          {through || 'any end'} · {items.length} {items.length === 1 ? 'line' : 'lines'}
        </p>
        <ReportTables data={{ ...data, items }} />
      </>
    );
  }

  return (
    <section className="sales-section" aria-label="Sales reports">
      <div className="sales-tools">
        <label>
          Report
          <select
            value={mode}
            onChange={(e) => {
              setMode(e.target.value as Mode);
              setPosition(undefined);
            }}
          >
            {Object.entries(modeNames).map(([key, text]) => (
              <option key={key} value={key}>
                {text}
              </option>
            ))}
          </select>
        </label>
        <SalesSearchBox
          value={search}
          change={(text) => {
            setSearch(text);
            setPosition(undefined);
          }}
        />
        <label>
          Required from
          <input
            type="date"
            aria-invalid={invalid || undefined}
            value={from}
            onChange={(e) => {
              setFrom(e.target.value);
              setPosition(undefined);
            }}
          />
        </label>
        <label>
          Through
          <input
            type="date"
            aria-invalid={invalid || undefined}
            value={through}
            onChange={(e) => {
              setThrough(e.target.value);
              setPosition(undefined);
            }}
          />
        </label>
        {mode === 'overdue' && (
          <label>
            Promised before
            <input
              type="date"
              value={cutoff || data?.as_of || ''}
              onChange={(e) => {
                setCutoff(e.target.value);
                setPosition(undefined);
              }}
            />
          </label>
        )}
        {data && data.total > 0 && <SalesPrintButton title="Print report" landscape load={print} />}
        {data && (
          <SalesPager
            offset={paging.offset}
            total={data.total}
            change={(offset) => setPosition({ offset, basis: data.basis, refresh })}
          />
        )}
      </div>
      <div className="sales-scroll">
        <p className="sales-description">
          {explanation[mode]} Values use the current remaining quantities and exclude invoices and
          postings.{' '}
          {query && 'Search includes copied orders’ original POs. Results show the current PO.'}
        </p>
        {invalid ? (
          <SalesNotice
            error="Required from must be on or before Through."
            retry={clearFilters}
            retryLabel="Clear filters"
          />
        ) : !data ? (
          <SalesNotice
            error={error}
            retry={() => {
              setPosition(undefined);
              retry();
            }}
            retryLabel="Refresh report"
          />
        ) : !data.items.length ? (
          <SalesNotice
            empty="No lines match these report filters."
            reset={
              search || from || through || (mode === 'overdue' && cutoff) ? clearFilters : undefined
            }
          />
        ) : (
          <ReportTables data={data} open={open} />
        )}
      </div>
    </section>
  );
}
