import type { PurchaseOrder } from './generated/types.gen';

/** Only a verified posting is a print source. Later receipts also carry
 * issued_revision, and a proposal can carry another document alongside it. */
export function historicalCopy(current: PurchaseOrder, saved: PurchaseOrder) {
  const event = saved.history[0];
  const selected = current.history.find((entry) => entry.revision === saved.revision);
  if (
    !current.issued_revision ||
    !current.po_number ||
    current.po_number !== saved.po_number ||
    current.order_id !== saved.order_id ||
    saved.revision !== saved.issued_revision ||
    saved.document.blanket ||
    saved.document.change === 'cancel_po' ||
    saved.issued_document ||
    saved.pending_operation ||
    !['open', 'partial', 'received'].includes(saved.status) ||
    event?.revision !== saved.revision ||
    !event.recorded_at ||
    event.status !== saved.status ||
    !['issue_po', 'amend_po'].includes(event.action)
  )
    return null;

  // The order journal is capped. Only the retained issue number can reach
  // an event outside that list.
  if (selected) {
    if (
      selected.action !== event.action ||
      selected.status !== event.status ||
      selected.recorded_at !== event.recorded_at
    )
      return null;
  } else if (saved.revision !== current.issued_revision) return null;

  if (current.status === 'cancelled') return 'Historical copy · PO cancelled';
  if (saved.revision !== current.issued_revision)
    return 'Historical copy · Superseded by revision ' + current.issued_revision;
  return 'Historical copy · For reference only';
}
