import type { PurchaseActivity } from './generated/types.gen';
import { displayDate, purchaseDateReview } from './purchaseProjection';

export function PurchaseDateReview({
  line,
  inventory = false,
}: {
  line: PurchaseActivity;
  inventory?: boolean;
}) {
  const message = purchaseDateReview(line);
  if (!message) return null;
  if (!inventory) return <small className="po-caution">{message}</small>;
  return (
    <>
      <small className="inv-buy-warn">{message}</small>
      <small>
        Due {displayDate(line.due_date)} · Last receipt {displayDate(line.last_receipt)}
      </small>
    </>
  );
}
