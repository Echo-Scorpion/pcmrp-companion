import { useMemo, useState, type UIEvent } from 'react';
import { ArrowLeft, ChevronDown, Search, X } from 'lucide-react';
import type { BuyerReportQuery, SupplierDelivery } from './generated/types.gen';
import { BuyerReportOutput } from './BuyerReportOutput';
import { DeliveryLines, SupplierTable } from './DeliveryTables';
import { displayDate, today } from './purchaseProjection';
import { useBuyerFilter } from './purchaseBoard';
import type { BuyerIdentity } from './purchaseClient';
import {
  collectActivity,
  collectSuppliers,
  nearReportEnd,
  useBuyerActivity,
  reportSnapshot,
} from './purchaseActivity';
import {
  deliveryBasis,
  deliveryKeys,
  deliveryRate,
  deliveryWorkbook,
  omissions,
  outcomes,
  rangeNote,
  supplierLabel,
  type DeliveryRows,
  type Outcome,
} from './supplierDelivery';
import './supplierDelivery.css';
import { SupplierPromiseReport } from './SupplierPromiseReport';

type Selection = { supplier?: SupplierDelivery; outcome?: Outcome };
type Props = {
  buyer: BuyerIdentity;
  active: boolean;
  epoch: number;
  initialSearch: string;
  initialPart?: string;
  initialSupplier?: string;
  back: () => void;
};

function recent() {
  const to = today();
  const day = new Date(to + 'T12:00:00Z');
  day.setUTCDate(day.getUTCDate() - 89);
  return { from: day.toISOString().slice(0, 10), to };
}

export function SupplierDeliveryReport({
  buyer,
  active,
  epoch,
  initialSearch,
  initialPart,
  initialSupplier,
  back,
}: Props) {
  const [search, setSearch] = useState(initialSearch);
  const [part, setPart] = useState(initialPart);
  const [supplier, setSupplier] = useState(initialSupplier);
  const [{ from, to }, setPeriod] = useState(recent);
  const [detail, showDetail] = useState<Selection>();
  const [promises, showPromises] = useState(false);
  const filter = useBuyerFilter(search);
  const invalid = Boolean(from && to && from > to);
  const reading = active && !promises && !invalid && filter === search.trim();
  const target = detail?.supplier;
  const summary = useMemo<BuyerReportQuery>(
    () => ({
      scope: 'performance',
      search: filter,
      part_number: part,
      supplier_id: supplier,
      due_from: from || undefined,
      due_to: to || undefined,
      limit: 1,
      supplier_limit: 100,
    }),
    [filter, from, to, supplier, part],
  );
  const queryLines = useMemo<BuyerReportQuery>(
    () => ({
      ...summary,
      supplier_id: target ? target.supplier_id || undefined : supplier,
      missing_supplier: target && !target.supplier_id ? true : undefined,
      outcome: detail?.outcome,
      limit: 100,
      supplier_limit: 1,
    }),
    [summary, target, supplier, detail?.outcome],
  );
  const groups = useBuyerActivity(buyer, summary, reading && !detail, epoch, true);
  const lines = useBuyerActivity(buyer, queryLines, reading && !!detail, epoch);
  const { data, busy, problem, more } = detail ? lines : groups;
  const query = detail ? queryLines : summary;
  const page = data?.result;
  const metric = page?.performance;
  const totals = metric?.overall;
  const snapshot = reportSnapshot(data);
  const total = (detail ? page?.total : metric?.supplier_total) ?? 0;
  const visible = (detail ? page?.items : metric?.suppliers)?.length ?? 0;
  const validLines = !detail || page?.items.every((line) => line.outcome && outcomes[line.outcome]);
  const unavailable = invalid
    ? 'Choose an end date on or after the start date.'
    : page && !page.captured
      ? 'Purchase history is unavailable for this snapshot. Refresh the source.'
      : page && (!metric || !validLines)
        ? 'The service returned incomplete delivery data. Refresh the report.'
        : '';
  const error = unavailable || problem;
  const enabled = reading && !error && !busy && total > 0;
  const type = detail
    ? total === 1
      ? 'PO line'
      : 'PO lines'
    : total === 1
      ? 'supplier'
      : 'suppliers';
  const subtitle = [
    target ? supplierLabel(target) : supplier ? 'Supplier ' + supplier : 'All suppliers',
    part ? 'Part ' + part : '',
    filter,
    detail?.outcome ? outcomes[detail.outcome] : '',
    from ? 'Due from ' + displayDate(from) : '',
    to ? 'Due through ' + displayDate(to) : '',
    metric ? 'As of ' + displayDate(metric.as_of) : '',
  ]
    .filter(Boolean)
    .join(' · ');
  function loadNext(e: UIEvent<HTMLDivElement>) {
    if (enabled && visible < total && nearReportEnd(e.currentTarget)) more();
  }

  if (promises && active)
    return (
      <SupplierPromiseReport
        key={JSON.stringify([buyer.context, epoch, part, target?.supplier_id ?? supplier])}
        buyer={buyer}
        part={part}
        supplier={target?.supplier_id ?? supplier}
        back={() => showPromises(false)}
      />
    );

  return (
    <section className="po-activity delivery-report" aria-label="Supplier delivery">
      <div className="po-row">
        <div className="po-actions">
          <button
            type="button"
            className="po-link"
            onClick={detail ? () => showDetail(undefined) : back}
          >
            <ArrowLeft size={15} />
            {detail ? 'Back to suppliers' : 'Back to buyer report'}
          </button>
          <h3>
            {target ? supplierLabel(target) : detail ? 'Delivery evidence' : 'Supplier delivery'}
          </h3>
        </div>
        <div className="po-actions">
          {(!target || target.supplier_id) && (
            <button type="button" className="settings-button" onClick={() => showPromises(true)}>
              Supplier promises
            </button>
          )}
          <BuyerReportOutput<DeliveryRows>
            key={JSON.stringify([query, epoch, active, search, buyer.context])}
            count={total}
            enabled={enabled}
            source={data}
            collect={async (signal, progress) =>
              detail
                ? { lines: await collectActivity(buyer, query, data!, signal, progress) }
                : { suppliers: await collectSuppliers(buyer, query, data!, signal, progress) }
            }
            workbook={(rows) => deliveryWorkbook(rows, query, data!)}
            paper={(rows) => (
              <>
                <header>
                  <strong>UTEM · Supplier delivery</strong>
                  <b>
                    {total.toLocaleString()} {type}
                  </b>
                </header>
                <p>
                  {subtitle} · {snapshot}
                </p>
                <p className="po-print-caption">
                  {deliveryBasis} {omissions} {(from || to) && rangeNote}
                </p>
                {'lines' in rows ? (
                  <DeliveryLines rows={rows.lines} printing />
                ) : (
                  <SupplierTable rows={rows.suppliers} />
                )}
              </>
            )}
          />
        </div>
      </div>
      <div className="delivery-settings">
        <label className="po-search">
          <Search size={16} />
          <input
            type="search"
            aria-label="Search supplier delivery"
            value={search}
            maxLength={256}
            placeholder="PO, part, supplier or terms"
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <label>
          Due from
          <input
            type="date"
            value={from}
            onChange={(e) => setPeriod({ from: e.target.value, to })}
          />
        </label>
        <label>
          Due through
          <input
            type="date"
            value={to}
            aria-invalid={invalid}
            onChange={(e) => setPeriod({ from, to: e.target.value })}
          />
        </label>
        <div className="po-filters">
          <button type="button" onClick={() => setPeriod(recent())}>
            Last 90 days
          </button>
          <button
            type="button"
            aria-pressed={!from && !to}
            onClick={() => setPeriod({ from: '', to: '' })}
          >
            All dates
          </button>
          {part && (
            <button type="button" className="po-pill" onClick={() => setPart(undefined)}>
              Part {part}
              <X size={13} />
            </button>
          )}
          {supplier && !target && (
            <button type="button" className="po-pill" onClick={() => setSupplier(undefined)}>
              Supplier {supplier}
              <X size={13} />
            </button>
          )}
        </div>
      </div>
      {error && (unavailable || !metric) && <p role="alert">{error}</p>}
      {!unavailable && totals && metric && (
        <>
          {detail ? (
            <nav className="po-filters" aria-label="Delivery outcome">
              <button
                type="button"
                aria-pressed={!detail.outcome}
                aria-label="All lines"
                onClick={() => showDetail({ supplier: target })}
              >
                All lines <small>{totals.total.toLocaleString()}</small>
              </button>
              {deliveryKeys.map((key) => (
                <button
                  type="button"
                  aria-pressed={key === detail.outcome}
                  key={key}
                  aria-label={outcomes[key]}
                  onClick={() => showDetail({ supplier: target, outcome: key })}
                >
                  {outcomes[key]} <small>{totals[key].toLocaleString()}</small>
                </button>
              ))}
            </nav>
          ) : (
            <div className="delivery-totals">
              <div>
                <strong>{deliveryRate(totals)}</strong>
                <span>
                  {totals.eligible ? 'On time' : 'No scored lines'}
                  <small>
                    {totals.on_time.toLocaleString()} of {totals.eligible.toLocaleString()} eligible
                    lines
                  </small>
                </span>
              </div>
              {(['late', 'open_overdue', 'missing'] as const).map((key) => (
                <button
                  key={key}
                  data-outcome={key}
                  type="button"
                  disabled={!totals[key]}
                  onClick={() => showDetail({ outcome: key })}
                >
                  <b>{totals[key].toLocaleString()}</b>
                  <span>
                    {key === 'late'
                      ? 'Arrived late'
                      : key === 'open_overdue'
                        ? 'Open overdue'
                        : outcomes.missing}
                  </span>
                </button>
              ))}
              <button
                type="button"
                className="po-link"
                disabled={!totals.total}
                onClick={() => showDetail({})}
              >
                All {totals.total.toLocaleString()} lines
              </button>
            </div>
          )}
        </>
      )}
      {!error && (!page || !total) && (
        <p role="status" className="po-message">
          {busy ? 'Reading delivery history…' : 'No ' + type + ' match this selection.'}
        </p>
      )}
      <div
        hidden={!!detail || !!unavailable || !groups.data?.result.performance?.supplier_total}
        className="po-wrap po-activity-scroll"
        onScroll={loadNext}
      >
        {groups.data?.result.performance && (
          <SupplierTable
            rows={groups.data.result.performance.suppliers}
            drill={(supplier, outcome) => showDetail({ supplier, outcome })}
          />
        )}
      </div>
      {detail && !unavailable && page && total > 0 && (
        <div
          className="po-wrap po-activity-scroll"
          key={JSON.stringify(queryLines)}
          onScroll={loadNext}
        >
          <DeliveryLines rows={page.items} />
        </div>
      )}
      {!unavailable && metric && (
        <div className="po-row delivery-caption">
          {problem ? (
            <small role="alert">{problem}</small>
          ) : (
            <small>
              {visible.toLocaleString()} of {total.toLocaleString()} {type} · As of{' '}
              {displayDate(metric.as_of)} · {snapshot}
            </small>
          )}
          {visible < total && (
            <button type="button" disabled={!reading || busy} className="po-link" onClick={more}>
              {busy ? 'Reading…' : problem ? 'Retry loading ' + type : 'More ' + type}
            </button>
          )}
          <details>
            <summary>
              <ChevronDown size={14} />
              How delivery is measured
            </summary>
            <p>
              {deliveryBasis} {omissions}
            </p>
            <p>
              Overdue lines remain open past the recorded due date, even when dates need review.
              Other open lines are due later, due today or undated. Closed short means the PO closed
              before all units arrived. Duplicate line numbers and missing supplier IDs are
              excluded. {rangeNote}
            </p>
          </details>
        </div>
      )}
    </section>
  );
}
