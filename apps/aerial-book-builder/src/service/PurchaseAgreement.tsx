import { useState } from 'react';
import Big from 'big.js';
import { CalendarPlus, ArrowRight } from 'lucide-react';
import { LookupDialog } from './LookupDialog';
import { PurchaseImpact } from './PurchaseImpact';
import type { OrderPanelProps } from './purchaseBoard';
import { displayDate, money, orderInput, prices, today } from './purchaseProjection';

function ReleaseDialog({ view, close }: { view: OrderPanelProps; close: () => void }) {
  const {
    record: { order },
    problem,
    pending,
    active,
    edit,
  } = view;
  const doc = order.document;
  const [quantity, setQuantity] = useState<Record<string, string>>({});
  const [date, setDate] = useState('');
  const rows = doc.lines.map((line) => {
    const remaining = order.agreement!.balances.find(
      (entry) => entry.part_number === line.part_number,
    )!.remaining;
    const value = quantity[line.part_number]?.trim() ?? '';
    const preview = prices(line, value);
    const problem = !!value && (!preview || Big(preview.stock).gt(remaining));
    return { line, remaining, value, preview, problem };
  });
  const chosen = rows.filter((row) => row.value);
  const valid =
    !!chosen.length && chosen.every((row) => !row.problem) && !!date && date <= doc.delivery_date!;
  async function release() {
    if (pending || !valid) return;
    const lines = chosen.map(({ line, value }) =>
      orderInput({ ...line, purchase_quantity: value, expected_date: date }),
    );
    const saved = await edit({
      draft: {
        supplier_id: doc.supplier_id,
        terms: doc.terms,
        ship_to: doc.ship_to,
        related_document: doc.related_document,
        notes: doc.notes,
        release_of: order.order_id,
        expected_blanket_revision: order.revision,
        delivery_date: date,
        lines,
      },
    });
    if (saved) close();
  }
  return (
    <LookupDialog
      title={'Release from ' + doc.related_document}
      active={active}
      onClose={close}
      closeLabel="Close release"
    >
      <form
        className="po-modal po-wide"
        onSubmit={(e) => {
          e.preventDefault();
          void release();
        }}
      >
        <p>
          <strong>{doc.supplier_name}</strong> · Prices locked through{' '}
          {displayDate(doc.delivery_date)}
        </p>
        <label>
          Requested delivery
          <input
            type="date"
            disabled={pending}
            required
            value={date}
            max={doc.delivery_date ?? undefined}
            onChange={(e) => setDate(e.target.value)}
          />
        </label>
        <p>
          Fill in just the lines to release. The draft reserves the selected quantities until issued
          or cancelled.
        </p>
        <div className="po-wrap">
          <table className="po-grid" aria-label="Release quantities">
            <thead>
              <tr>
                <th>Part</th>
                <th>Available</th>
                <th>Order quantity</th>
                <th>Stock units</th>
                <th>Amount</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ line, value, remaining, preview, problem }) => (
                <tr key={line.line_id}>
                  <th scope="row">
                    {line.part_number}
                    <small>{line.description}</small>
                  </th>
                  <td>
                    {remaining} {line.stock_unit}
                  </td>
                  <td>
                    <div className="po-inline">
                      <input
                        type="text"
                        maxLength={19}
                        className="po-count"
                        inputMode="decimal"
                        disabled={!Big(remaining).gt(0) || pending}
                        aria-invalid={problem}
                        aria-label={'Release quantity for ' + line.part_number}
                        value={quantity[line.part_number] ?? ''}
                        onChange={(e) =>
                          setQuantity({ ...quantity, [line.part_number]: e.target.value })
                        }
                      />
                      {line.purchase_unit}
                    </div>
                    {line.offer.price_basis === 'pack' && (
                      <small>
                        {line.units_per_purchase} {line.stock_unit} each
                      </small>
                    )}
                    {line.offer.minimum_units && (
                      <small>
                        Minimum {line.offer.minimum_units} {line.purchase_unit}
                      </small>
                    )}
                    {problem && (
                      <small className="po-caution">
                        {preview ? 'Over agreement balance' : 'Check quantity and minimum'}
                      </small>
                    )}
                  </td>
                  <td>{value && preview ? preview.stock + ' ' + line.stock_unit : '—'}</td>
                  <td>{preview ? money(preview.amount, doc.currency) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {problem && <p role="alert">{problem}</p>}
        {date && date > doc.delivery_date! && (
          <p className="po-caution">Choose a date on or before {displayDate(doc.delivery_date)}.</p>
        )}
        <div className="po-actions">
          <button type="button" className="settings-button" disabled={pending} onClick={close}>
            Cancel
          </button>
          <button type="submit" className="workspace-primary" disabled={!valid || pending}>
            Create release draft
          </button>
        </div>
      </form>
    </LookupDialog>
  );
}

export function PurchaseAgreement(view: OrderPanelProps) {
  const {
    record: { order },
    pending,
    resetProblem,
  } = view;
  const { document: doc, agreement } = order;
  const [opening, setOpening] = useState(false);
  if (!agreement || !['blanket', 'closed_blanket'].includes(order.status)) return null;
  const expired = !!doc.delivery_date && doc.delivery_date < today();
  const open = order.status === 'blanket' && !expired;
  const exhausted = agreement.balances.every((line) => !Big(line.remaining).gt(0));
  return (
    <section className="po-callout" aria-label="Blanket balance">
      <div className="po-row">
        <div>
          <h3>
            {expired
              ? 'Expired'
              : order.status === 'closed_blanket'
                ? 'Closed'
                : 'Releases through ' + displayDate(doc.delivery_date)}
          </h3>
          <small>
            Only issued releases count toward supply. Draft and pending quantities are reserved
            here.
          </small>
        </div>
        <div className="po-actions">
          {!!agreement.release_count && (
            <button type="button" className="po-link" onClick={() => view.releases(order.order_id)}>
              View releases ({agreement.release_count}) <ArrowRight size={15} />
            </button>
          )}
          {order.status === 'blanket' && <PurchaseImpact view={view} kind="agreement" />}
          {view.prepare && open && (
            <button
              type="button"
              className="workspace-primary"
              disabled={pending || exhausted}
              onClick={() => {
                setOpening(true);
                resetProblem();
              }}
            >
              <CalendarPlus size={15} /> New release
            </button>
          )}
        </div>
      </div>
      <div className="po-wrap">
        <table className="po-grid" aria-label="Agreement quantities">
          <thead>
            <tr>
              <th>Part</th>
              <th>Limit</th>
              <th>Issued</th>
              <th>Reserved</th>
              <th>Available</th>
            </tr>
          </thead>
          <tbody>
            {agreement.balances.map((line) => {
              const original = doc.lines.find((item) => item.part_number === line.part_number)!;
              return (
                <tr key={line.part_number}>
                  <th scope="row">
                    {line.part_number}
                    <small>{original.description}</small>
                  </th>
                  <td>
                    {original.stock_quantity} {original.stock_unit}
                  </td>
                  <td>
                    {line.committed} {original.stock_unit}
                  </td>
                  <td>
                    {line.reserved} {original.stock_unit}
                  </td>
                  <td>
                    <strong>
                      {line.remaining} {original.stock_unit}
                    </strong>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {view.prepare && opening && (
        <ReleaseDialog
          view={view}
          close={() => {
            if (!pending) {
              setOpening(false);
              resetProblem();
            }
          }}
        />
      )}
    </section>
  );
}
