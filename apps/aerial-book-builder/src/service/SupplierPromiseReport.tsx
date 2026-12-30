import { useEffect, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { BuyerReportOutput } from './BuyerReportOutput';
import { ReportRows } from './PurchaseReportRows';
import { readPromises } from './planningClient';
import { supplierRate } from './supplierDelivery';
import type { BuyerIdentity } from './purchaseClient';
import {
  changedPromise,
  promiseWorkbook,
  scoreReasons,
  type Commitment,
  type PromiseLine,
  type PromiseReport,
  type Score,
  type SupplierScore,
} from './promiseScore';
import './supplierPromises.css';

type Props = { buyer: BuyerIdentity; part?: string; supplier?: string; back: () => void };
type Drill = { supplier?: SupplierScore; mode: 'all' | 'changed' | 'excluded' };

function rate(hits: number, total: number) {
  return total ? hits + ' of ' + total + ' · ' + supplierRate(hits, total) : 'No comparable lines';
}

function Metrics({ score }: { score: Score }) {
  return (
    <>
      <div>
        First promise <b>{rate(score.first_on_time, score.eligible)}</b>
      </div>
      <div>
        Latest promise <b>{rate(score.latest_on_time, score.eligible)}</b>
      </div>
      {score.eligible > 0 && score.eligible < 5 && (
        <span className="po-caution">Small sample · fewer than 5 lines</span>
      )}
    </>
  );
}

function Suppliers({ rows, drill }: { rows: SupplierScore[]; drill?: (value: Drill) => void }) {
  return (
    <table
      className={drill ? 'po-grid promise-table' : ''}
      aria-label="Supplier promise performance"
    >
      <thead>
        <tr>
          <th scope="col">Supplier</th>
          <th scope="col">First promise</th>
          <th scope="col">Latest promise</th>
          <th scope="col">Date changed</th>
          <th scope="col">Excluded</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => {
          const label = row.supplier_name || row.supplier_id;
          const excluded = row.lines - row.eligible;
          return (
            <tr key={row.supplier_id}>
              <th scope="row">
                {drill ? (
                  <button
                    className="po-link"
                    type="button"
                    onClick={() => drill({ supplier: row, mode: 'all' })}
                  >
                    {label}
                  </button>
                ) : (
                  label
                )}
                <small>
                  {row.supplier_id} · {row.lines} lines
                  {row.eligible > 0 && row.eligible < 5 && ' · Small sample'}
                </small>
              </th>
              <td>{rate(row.first_on_time, row.eligible)}</td>
              <td>{rate(row.latest_on_time, row.eligible)}</td>
              <td>
                {drill && row.changed ? (
                  <button
                    type="button"
                    className="po-link"
                    aria-label={'Changed promises for ' + label}
                    onClick={() => drill({ supplier: row, mode: 'changed' })}
                  >
                    {row.changed}
                  </button>
                ) : (
                  row.changed
                )}
              </td>
              <td>
                {drill && excluded ? (
                  <button
                    type="button"
                    className="po-link"
                    aria-label={'Excluded lines for ' + label}
                    onClick={() => drill({ supplier: row, mode: 'excluded' })}
                  >
                    {excluded}
                  </button>
                ) : (
                  excluded
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function Evidence({ entry }: { entry: Commitment | null }) {
  return entry ? (
    <>
      <strong>{entry.promised}</strong>
      <small>
        {entry.reference} · Revision {entry.revision}
      </small>
      <small>
        Confirmed {entry.acknowledged}
        {entry.split ? ' · Last split' : ''}
      </small>
    </>
  ) : (
    '—'
  );
}

function Lines({ rows, printing = false }: { rows: PromiseLine[]; printing?: boolean }) {
  return (
    <table
      className={printing ? '' : 'po-grid promise-table'}
      aria-label="Delivery against recorded promises"
    >
      <thead>
        <tr>
          <th scope="col">PO / part</th>
          <th scope="col">First promise</th>
          <th scope="col">Latest promise</th>
          <th scope="col">Completion</th>
          <th scope="col">Result</th>
        </tr>
      </thead>
      <ReportRows rows={rows} columns={5} printing={printing}>
        {(row) => (
          <tr key={row.order_id + ':' + row.line_id}>
            <th scope="row">
              {row.po_number} · {row.part_number}
              <small>
                {row.supplier_id} · Issue {row.issued_revision} · {row.stock_quantity}{' '}
                {row.stock_unit}
              </small>
              {!printing && (
                <details>
                  <summary>Line ID</summary>
                  {row.line_id}
                </details>
              )}
            </th>
            <td>
              <Evidence entry={row.first} />
            </td>
            <td>
              <Evidence entry={row.latest} />
              {changedPromise(row) && <small>Date changed</small>}
            </td>
            <td>{row.completed ?? '—'}</td>
            <td>
              {row.status === 'scored' && row.completed && row.first && row.latest ? (
                <>
                  <strong>
                    {row.completed <= row.first.promised ? 'Met first' : 'Missed first'}
                  </strong>
                  <small>
                    {row.completed <= row.latest.promised ? 'Met latest' : 'Missed latest'}
                  </small>
                </>
              ) : (
                scoreReasons[row.status]
              )}
            </td>
          </tr>
        )}
      </ReportRows>
    </table>
  );
}

function ScoreView({
  report,
  back,
  part,
  supplier,
}: {
  report: PromiseReport;
  back: () => void;
  part?: string;
  supplier?: string;
}) {
  const [detail, setDetail] = useState<Drill>();
  const chosen = detail?.supplier;
  const metric = chosen ?? report.overall;
  const suppliers = chosen ? [chosen] : report.suppliers;
  const rows = report.items.filter(
    (line) =>
      (!chosen || line.supplier_id === chosen.supplier_id) &&
      (detail?.mode === 'changed'
        ? changedPromise(line)
        : detail?.mode === 'excluded'
          ? line.status !== 'scored'
          : true),
  );
  const label = [
    chosen?.supplier_name || (supplier ? 'Supplier ' + supplier : 'All suppliers'),
    part && 'Part ' + part,
    detail?.mode === 'changed'
      ? 'Changed dates'
      : detail?.mode === 'excluded'
        ? 'Excluded lines'
        : 'All lines',
  ]
    .filter(Boolean)
    .join(' · ');
  const boundary =
    (report.limited
      ? 'Latest 100 matching Companion issues'
      : report.order_count + ' matching Companion issues') +
    ' · All dates through ' +
    report.as_of;
  return (
    <>
      <div className="po-row">
        <div className="po-actions">
          <button
            type="button"
            className="po-link"
            onClick={detail ? () => setDetail(undefined) : back}
          >
            <ArrowLeft size={15} />
            {detail ? 'Back to supplier scores' : 'Back to requested dates'}
          </button>
          <h3>Supplier promises</h3>
        </div>
        <div className="po-actions">
          <BuyerReportOutput<PromiseLine[]>
            key={label + ':' + !!detail}
            count={rows.length}
            enabled={!!rows.length}
            source={report}
            collect={async () => rows}
            workbook={(items) => promiseWorkbook(report, suppliers, items, label)}
            paper={(items) => (
              <>
                <header>
                  <strong>Supplier promises · {label}</strong>
                </header>
                <p>{boundary}</p>
                <Metrics score={metric} />
                {detail ? <Lines rows={items} printing /> : <Suppliers rows={suppliers} />}
                <p>
                  Same completed lines for both rates. Split commitments use the last promised
                  portion. Excluded lines have no score.
                </p>
              </>
            )}
          />
        </div>
      </div>
      <div className="delivery-totals" aria-label="Grouped score for all comparable lines">
        <Metrics score={metric} />
        <button
          type="button"
          disabled={!metric.lines}
          onClick={() => setDetail({ supplier: chosen, mode: 'all' })}
        >
          <span>{metric.lines} lines</span>
        </button>
        <button
          type="button"
          disabled={!metric.changed}
          onClick={() => setDetail({ supplier: chosen, mode: 'changed' })}
        >
          <span>{metric.changed} dates changed</span>
        </button>
        <button
          type="button"
          disabled={metric.lines === metric.eligible}
          onClick={() => setDetail({ supplier: chosen, mode: 'excluded' })}
        >
          <span>{metric.lines - metric.eligible} excluded</span>
        </button>
      </div>
      <div className="promise-scope">
        <strong>{label}</strong> · {boundary}
        <small>
          Only confirmed Companion orders with verified delivery evidence can score. Requested-date
          and text filters stay on the previous report.
        </small>
      </div>
      {rows.length ? (
        <div key={label} className="po-activity-scroll po-wrap">
          {detail ? <Lines rows={rows} /> : <Suppliers rows={suppliers} drill={setDetail} />}
        </div>
      ) : (
        <p role="status">No matching Companion purchase lines.</p>
      )}
      <small>
        Both rates use the same completed lines. A split uses the last promised portion. Completion
        uses physical arrivals, excluding pending inspection and returned stock.
      </small>
    </>
  );
}

export function SupplierPromiseReport({ buyer, part, supplier, back }: Props) {
  const [report, setReport] = useState<PromiseReport>();
  const [problem, setProblem] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const ctl = new AbortController();
    void readPromises(buyer, supplier, part, ctl.signal)
      .then((data) => {
        if (!ctl.signal.aborted) setReport(data);
      })
      .catch((error) => {
        if (!ctl.signal.aborted)
          setProblem(error instanceof Error ? error.message : 'Promise history unavailable.');
      });
    return () => ctl.abort();
  }, [buyer, part, supplier, retry]);
  return (
    <section className="po-activity delivery-report promise-report" aria-label="Supplier promises">
      {report ? (
        <ScoreView report={report} part={part} supplier={supplier} back={back} />
      ) : (
        <>
          <button type="button" className="po-link" onClick={back}>
            Back to requested dates
          </button>
          {problem ? (
            <p role="alert">
              {problem}{' '}
              <button
                type="button"
                onClick={() => {
                  setProblem('');
                  setRetry((n) => n + 1);
                }}
              >
                Retry
              </button>
            </p>
          ) : (
            <p role="status">Reading verified receipts and confirmations…</p>
          )}
        </>
      )}
    </section>
  );
}
