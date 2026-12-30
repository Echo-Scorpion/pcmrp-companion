import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { Printer } from 'lucide-react';
import type { SalesDelivery, SalesDetail, SalesItem } from './generated/types.gen';
import { balanceOf, blockText, label, problem, type Propose } from './salesState';
import { SalesTotals } from './SalesReview';

export function SalesPrintButton({
  title,
  load,
  landscape = false,
}: {
  title: string;
  load: (signal: AbortSignal) => Promise<ReactNode>;
  landscape?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [paper, setPaper] = useState<ReactNode>(null);
  const task = useRef<AbortController | null>(null);
  useEffect(() => () => task.current?.abort(), []);
  async function print() {
    if (task.current) return;
    const ctl = new AbortController();
    task.current = ctl;
    setError('');
    setBusy(true);
    try {
      const content = await load(ctl.signal);
      ctl.signal.throwIfAborted();
      flushSync(() => setPaper(content));
      window.print();
    } catch (error) {
      if (!ctl.signal.aborted) setError(problem(error));
    } finally {
      task.current = null;
      if (!ctl.signal.aborted) {
        setPaper(null);
        setBusy(false);
      }
    }
  }
  return (
    <>
      <button
        type="button"
        className="settings-button"
        disabled={busy}
        onClick={() => void print()}
      >
        <Printer size={16} /> {busy ? 'Preparing print…' : title}
      </button>
      {error && (
        <p role="alert" className="sales-warning">
          {error}
        </p>
      )}
      {paper &&
        createPortal(
          <article
            className={'sales-paper' + (landscape ? ' sales-landscape' : '')}
            aria-hidden="true"
          >
            {paper}
          </article>,
          document.body,
        )}
    </>
  );
}

function ScheduleRow({
  record,
  line,
  portion,
  index,
  release,
  propose,
  paper,
}: {
  record: SalesDetail;
  line: SalesItem;
  portion: SalesDelivery;
  index: number;
  release?: number;
  propose?: Propose;
  paper: boolean;
}) {
  const value = balanceOf(record, portion);
  const cap = line.blanket && release === undefined;
  const changed = value.first_promised_on && value.first_promised_on !== portion.promised_on;
  const canFulfill = propose && !cap && !value.blocked && value.firm !== '0' && portion.line_id;
  const target = [
    'Line ' + (index + 1),
    release !== undefined && 'Release ' + (release + 1),
    line.serial && 'Serial ' + line.serial,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <tr className={release !== undefined ? 'sales-subrow' : undefined}>
      <th scope="row">
        {release !== undefined ? 'Release ' + (release + 1) : index + 1 + '. ' + line.part_number}
        {release === undefined && (
          <>
            {line.serial && <small>Serial {line.serial}</small>}
            {line.description && <small>{line.description}</small>}
          </>
        )}
        {cap && <small>Blanket · {value.unreleased} unreleased</small>}
      </th>
      <td className="sales-num">
        {portion.quantity} {line.unit}
      </td>
      <td className="sales-num">{value.fulfilled}</td>
      <td className="sales-num">{value.remaining}</td>
      <td>{cap ? 'Per release' : (portion.requested_on ?? '—')}</td>
      <td>
        {cap ? 'Per release' : (portion.promised_on ?? '—')}
        {changed && !paper && <small>First {value.first_promised_on}</small>}
      </td>
      <td>{cap ? 'Per release' : (portion.required_on ?? '—')}</td>
      {!paper && (
        <td>
          {value.firm} firm
          <small>{value.projected} to planning</small>
          {value.blocked && <small className="sales-caution">{blockText[value.blocked]}</small>}
          {canFulfill && (
            <button
              type="button"
              className="settings-button"
              aria-label={'Record fulfillment · ' + target + ' · ' + line.part_number}
              onClick={() =>
                propose({
                  action: 'fulfill',
                  order: record.order,
                  generation: record.generation_id,
                  target: {
                    lineId: canFulfill,
                    label: target,
                    part: line.part_number,
                    unit: line.unit,
                    required: portion.required_on,
                    remaining: value.remaining,
                  },
                })
              }
            >
              Record fulfillment
            </button>
          )}
        </td>
      )}
    </tr>
  );
}

export function SalesDocumentView({
  record,
  propose,
  paper = false,
  scheduleOnly = false,
}: {
  record: SalesDetail;
  propose?: Propose;
  paper?: boolean;
  scheduleOnly?: boolean;
}) {
  const { document: doc, order } = record;
  return (
    <div className="sales-document">
      {paper && (
        <header>
          <h1>{scheduleOnly ? 'Delivery schedule' : 'Sales order acknowledgment'}</h1>
          <p>
            {order.order_number} · Rev {order.revision} · {label[order.status]}
          </p>
          <p>Companion · Unposted · No invoice or shipment recorded by printing</p>
        </header>
      )}
      <dl className="sales-facts">
        <div>
          <dt>Customer</dt>
          <dd>
            {doc.customer || 'Unknown'}
            <small>
              {doc.account_number} {doc.contact}
            </small>
          </dd>
        </div>
        <div>
          <dt>Customer PO</dt>
          <dd>{doc.customer_po || '—'}</dd>
        </div>
        <div>
          <dt>Order date</dt>
          <dd>{doc.ordered_on}</dd>
        </div>
        <div>
          <dt>Bill to</dt>
          <dd>{doc.bill_to || '—'}</dd>
        </div>
        <div>
          <dt>Ship to</dt>
          <dd>{doc.ship_to || '—'}</dd>
        </div>
        <div>
          <dt>Terms / ship via</dt>
          <dd>
            {doc.terms || '—'}
            <small>{doc.ship_via}</small>
          </dd>
        </div>
      </dl>
      {doc.comments && <p className="sales-notes">{doc.comments}</p>}
      <h3>Lines and delivery schedule</h3>
      <div
        className="sales-table-wrap"
        role="region"
        aria-label="Delivery schedule"
        tabIndex={paper ? undefined : 0}
      >
        <table className="workspace-data sales-table">
          <thead>
            <tr>
              <th scope="col">Part / release</th>
              <th scope="col" className="sales-num">
                Quantity
              </th>
              <th scope="col" className="sales-num">
                Filled
              </th>
              <th scope="col" className="sales-num">
                Remaining
              </th>
              <th scope="col">Requested</th>
              <th scope="col">Promised</th>
              <th scope="col">Required</th>
              {!paper && <th scope="col">Companion</th>}
            </tr>
          </thead>
          {doc.lines.map((line, index) => (
            <tbody key={line.line_id}>
              <ScheduleRow
                record={record}
                line={line}
                portion={line}
                index={index}
                propose={propose}
                paper={paper}
              />
              {line.releases.map((part, r) => (
                <ScheduleRow
                  key={part.line_id}
                  record={record}
                  line={line}
                  portion={part}
                  index={index}
                  release={r}
                  propose={propose}
                  paper={paper}
                />
              ))}
              {line.comments && (
                <tr>
                  <td colSpan={paper ? 7 : 8} className="sales-notes">
                    {line.comments}
                  </td>
                </tr>
              )}
            </tbody>
          ))}
        </table>
      </div>
      {doc.lines.some((line) => line.blanket) && (
        <p className="sales-description">
          Blanket quantities are agreement limits. Only dated releases become firm.
        </p>
      )}
      {!scheduleOnly && (
        <>
          <h3>Pricing · {doc.currency ?? 'Currency unknown'}</h3>
          <div
            className="sales-table-wrap"
            role="region"
            aria-label="Order pricing"
            tabIndex={paper ? undefined : 0}
          >
            <table className="workspace-data sales-table">
              <thead>
                <tr>
                  <th scope="col">Line</th>
                  <th scope="col" className="sales-num">
                    Unit price
                  </th>
                  <th scope="col" className="sales-num">
                    Discount
                  </th>
                  <th scope="col" className="sales-num">
                    Net
                  </th>
                  <th scope="col" className="sales-num">
                    Tax
                  </th>
                  <th scope="col" className="sales-num">
                    Estimate
                  </th>
                </tr>
              </thead>
              <tbody>
                {doc.lines.map((line, i) => {
                  const amounts = balanceOf(record, line).amounts;
                  return (
                    <tr key={line.line_id}>
                      <th scope="row">
                        {i + 1}. {line.part_number}
                        {line.blanket && <small>Full allowance</small>}
                      </th>
                      <td className="sales-num">{line.unit_price ?? 'Unknown'}</td>
                      <td className="sales-num">
                        {line.discount_pct}%<small>{amounts?.discount}</small>
                      </td>
                      <td className="sales-num">{amounts?.net ?? '—'}</td>
                      <td className="sales-num">
                        {line.tax_pct == null ? 'Unknown' : line.tax_pct + '%'}
                        <small>{amounts?.tax}</small>
                      </td>
                      <td className="sales-num">{amounts?.total ?? '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <SalesTotals totals={record.totals} currency={doc.currency} />
        </>
      )}
    </div>
  );
}
