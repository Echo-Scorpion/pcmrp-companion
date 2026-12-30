import { useState } from 'react';
import Big from 'big.js';
import { FileCheck2 } from 'lucide-react';
import type { FreightComparison, ReceiptEntry } from './generated/types.gen';
import type { OrderPanelProps } from './purchaseBoard';
import { LookupDialog } from './LookupDialog';
import { FreightFacts } from './ShipmentFreight';
import { invoiceComparison, repeatedReceiver } from './purchaseFreight';
import { supports } from './purchaseReceiptReview';
import { money } from './purchaseProjection';

function differenceText(value: string, currency: string) {
  const difference = Big(value);
  if (difference.eq(0)) return 'Matches receiver freight';
  const amount = money(difference.abs().toFixed(), currency);
  return amount + (difference.gt(0) ? ' above receiver freight' : ' below receiver freight');
}

type ComparisonProps = {
  view: OrderPanelProps;
  previous: FreightComparison | null;
  choices: ReceiptEntry[];
  close: () => void;
};

function CompareInvoice({ view, previous, choices, close }: ComparisonProps) {
  const {
    active,
    pending,
    edit,
    problem,
    record: { order },
  } = view;
  const { currency } = order.document;
  const [reference, setReference] = useState(previous?.reference ?? '');
  const [input, setInput] = useState(previous?.amount ?? '');
  const [reason, setReason] = useState('');
  const [selected, setSelected] = useState(
    () =>
      new Set(previous?.receivers ?? (choices.length === 1 ? [choices[0].receiver_number] : [])),
  );
  const picked = choices.filter((entry) => selected.has(entry.receiver_number));
  const { assigned, amount, difference } = invoiceComparison(picked, input);
  const duplicate = order.freight_summary?.invoices?.some(
    (bill) =>
      bill.revision !== previous?.revision &&
      bill.reference.toUpperCase() === reference.trim().toUpperCase(),
  );
  const ready =
    !pending &&
    view.prepare &&
    !!reference.trim() &&
    !duplicate &&
    amount != null &&
    picked.length <= 250 &&
    (!previous || !!reason.trim());
  async function save() {
    if (!ready || amount == null) return;
    if (
      await edit({
        action: 'compare_freight',
        reason: reason.trim(),
        invoice: {
          reference: reference.trim(),
          amount,
          receivers: picked.map((row) => row.receiver_number),
          supersedes: previous?.revision,
        },
      })
    )
      close();
  }
  return (
    <LookupDialog
      title={previous ? 'Correct invoice comparison' : 'Compare invoice freight'}
      active={active}
      closeLabel="Close comparison"
      onClose={close}
    >
      <form
        className="po-modal po-invoice-form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="po-entry-fields">
          <div>
            <strong>
              PO {order.po_number} · {order.document.supplier_name}
            </strong>
            <small>Use the freight bill if separate. This comparison won’t pay the invoice.</small>
          </div>
          <div className="po-pair">
            <label>
              Supplier invoice
              <input
                required
                maxLength={80}
                value={reference}
                disabled={pending}
                aria-invalid={!!duplicate}
                onChange={(e) => setReference(e.target.value)}
              />
            </label>
            <label>
              Invoice freight ({currency})
              <input
                required
                maxLength={14}
                inputMode="decimal"
                value={input}
                disabled={pending}
                onChange={(e) => setInput(e.target.value)}
              />
            </label>
          </div>
          {duplicate && (
            <p role="alert">This invoice is already saved. Open its comparison to correct it.</p>
          )}
          <fieldset className="po-bill-receivers" disabled={pending}>
            <legend>Receivers on this invoice</legend>
            <div>
              {choices.map((row) => (
                <label className="po-check" key={row.receiver_number}>
                  <input
                    type="checkbox"
                    checked={selected.has(row.receiver_number)}
                    onChange={(e) => {
                      const next = new Set(selected);
                      if (e.target.checked) next.add(row.receiver_number);
                      else next.delete(row.receiver_number);
                      setSelected(next);
                    }}
                  />
                  <span>
                    {row.receiver_number} · Slip {row.packing_slip}
                    <small>
                      {row.terms?.part_number ??
                        order.document.lines.find((line) => line.line_id === row.line_id)
                          ?.part_number ??
                        'Part unavailable'}{' '}
                      · {row.received_date}
                    </small>
                  </span>
                  <strong>{money(row.freight_charged!, currency)}</strong>
                </label>
              ))}
            </div>
          </fieldset>
          {picked.length > 250 && <p role="alert">Compare at most 250 receivers per invoice.</p>}
          {previous && (
            <label>
              Reason for correction
              <input
                required
                maxLength={256}
                disabled={pending}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
          )}
          {problem && <p role="alert">{problem}</p>}
        </div>
        <div className="po-freight" role="status">
          <div className="po-row">
            <span>Selected freight</span>
            <strong>{assigned == null ? 'Choose receivers' : money(assigned, currency)}</strong>
          </div>
          {difference != null ? (
            <strong className={difference === '0.00' ? undefined : 'po-caution'}>
              {differenceText(difference, currency)}
            </strong>
          ) : (
            assigned &&
            input && <p>Enter freight with up to two decimal places. Use 0 for no charge.</p>
          )}
        </div>
        <div className="po-actions">
          <button type="button" className="settings-button" disabled={pending} onClick={close}>
            Cancel
          </button>
          <button type="submit" className="workspace-primary" disabled={!ready}>
            Save comparison
          </button>
        </div>
      </form>
    </LookupDialog>
  );
}

export function FreightInvoices(view: OrderPanelProps) {
  const {
    record: { order },
    prepare,
    pending,
    resetProblem,
  } = view;
  const [editor, setEditor] = useState<{ previous: FreightComparison | null } | null>(null);
  const bills = order.freight_summary?.invoices ?? [];
  const repeated = repeatedReceiver(order.receipts);
  const missingCharges = order.receipts.some(
    (row) => row.operation === 'receive_po' && row.freight_charged == null,
  );
  const covered = new Set(bills.flatMap((bill) => bill.receivers));
  const receipts = order.receipts.filter(
    (row) => row.operation === 'receive_po' && row.freight_charged != null,
  );
  const available = receipts.filter(
    (row) =>
      !covered.has(row.receiver_number) ||
      editor?.previous?.receivers.includes(row.receiver_number),
  );
  const currency = order.document.currency;
  function change(next: typeof editor) {
    if (pending) return;
    resetProblem();
    setEditor(next);
  }
  return (
    <div className="po-freight">
      <div className="po-row">
        <strong>
          <FileCheck2 size={16} /> Freight
        </strong>
        {prepare && !repeated && available.length > 0 && (
          <button
            type="button"
            className="settings-button"
            disabled={pending}
            onClick={() => change({ previous: null })}
          >
            Compare invoice
          </button>
        )}
      </div>
      <FreightFacts order={order} />
      {repeated ? (
        <p className="po-caution" role="alert">
          Receiver {repeated} appears on two arrivals. Ask Purchasing to verify both slips before
          comparing freight.
        </p>
      ) : missingCharges ? (
        <div className="po-row">
          <p className="po-caution">
            Earlier receipts have no confirmed freight. Check the saved amounts before receiving
            again.
          </p>
          {view.receive && supports(view.record.delivery, 'receive_po') && (
            <button
              type="button"
              className="settings-button"
              disabled={pending}
              onClick={() => void view.edit({ action: 'reconcile_freight' })}
            >
              Check freight in pc/MRP
            </button>
          )}
        </div>
      ) : (
        order.freight_summary?.remaining == null && (
          <p className="po-caution">
            Receiver freight exceeds the approved amount. Review the original receipts in pc/MRP.
          </p>
        )
      )}
      {bills.map((bill) => (
        <div key={bill.revision} className="po-row po-bill">
          <div>
            <strong>
              {bill.reference} · {money(bill.amount, currency)} billed
            </strong>
            <small>
              Receivers {bill.receivers.join(', ')} · {money(bill.assigned, currency)} assigned
            </small>
            <div className={bill.difference === '0.00' ? undefined : 'po-caution'}>
              {differenceText(bill.difference, currency)}
            </div>
          </div>
          {prepare && !repeated && (
            <button
              type="button"
              className="settings-button"
              disabled={pending}
              onClick={() => change({ previous: bill })}
              aria-label={'Correct comparison for ' + bill.reference}
            >
              Correct comparison
            </button>
          )}
        </div>
      ))}
      {editor && !repeated && (
        <CompareInvoice
          view={view}
          previous={editor.previous}
          choices={available}
          close={() => change(null)}
        />
      )}
    </div>
  );
}
