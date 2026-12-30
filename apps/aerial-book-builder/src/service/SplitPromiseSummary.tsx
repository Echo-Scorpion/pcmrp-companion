import type { PurchaseOrder, PurchaseOrderLine } from './generated/types.gen';
import { displayDate } from './purchaseProjection';
import { promiseTiming } from './purchasePromises';

export function SplitPromiseSummary({ order }: { order: PurchaseOrder }) {
  return (order.issued_document ?? order.document).lines.map((line) => {
    const { line_id, part_number, stock_unit: unit } = line;
    const timing = promiseTiming(order, line_id);
    if (!timing.portions.length) return null;
    const historical = timing.review || timing.closed;
    return (
      <section
        key={line_id}
        className="po-split-summary"
        aria-label={'Split delivery for ' + part_number}
      >
        <div>
          <strong>{part_number}</strong> · Requested {displayDate(timing.requested)}
        </div>
        <ul>
          {timing.portions.map((row) => (
            <li key={row.promised_date}>
              {displayDate(row.promised_date)} ·{' '}
              <strong>
                {row.stock_quantity} {unit}
              </strong>
            </li>
          ))}
        </ul>
        <div>
          {timing.total} {unit} promised
          {timing.lateAtConfirmation == null ? (
            ' · No requested date'
          ) : (
            <strong className={!historical && timing.late !== '0' ? 'po-caution' : undefined}>
              {' · '}
              {timing.lateAtConfirmation} {unit} late{historical && ' at confirmation'}
            </strong>
          )}
        </div>
        {timing.review && (
          <div className="po-caution">
            {timing.open != null && (
              <strong>
                {timing.open} {unit} still open ·{' '}
              </strong>
            )}
            Review remaining dates. Receipts do not identify which delivery arrived.
          </div>
        )}
        {timing.closed && <strong>No open stock</strong>}
      </section>
    );
  });
}

export function PromisedDate({ order, line }: { order: PurchaseOrder; line: PurchaseOrderLine }) {
  const timing = promiseTiming(order, line.line_id);
  if (!timing.promised && !timing.portions.length) return null;
  const late = timing.late != null && timing.late !== '0';
  return (
    <small className={late || timing.review ? 'po-caution' : undefined}>
      {timing.promised ? 'Promised ' + displayDate(timing.promised) : 'Split delivery'}
      {timing.review && ' · Review dates'}
      {late && ' · ' + timing.late + ' ' + line.stock_unit + ' late'}
    </small>
  );
}
