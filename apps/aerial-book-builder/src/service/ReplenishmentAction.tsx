import type { InventoryRow } from './generated/types.gen';
import { formatPurchasingQuantity as count, replenishmentAction } from './purchasingEvidence';

export function ReplenishmentAction({ row }: { row: InventoryRow }) {
  const sizing = row.purchase_sizing!;
  const action = replenishmentAction(row);
  if (sizing.status === 'no_shortage' || sizing.status === 'make_in_house')
    return <strong>{action}</strong>;
  if (sizing.status.startsWith('review_'))
    return (
      <span className="mrp-check" title={action}>
        {action}
      </span>
    );
  const standardOrder =
    sizing.standard_order_stock &&
    sizing.standard_order_stock > 0 &&
    sizing.source !== 'pcmrp_order_multiple' ? (
      <small>Min. order {count(sizing.standard_order_stock, sizing.stock_unit)}</small>
    ) : null;
  if (sizing.status !== 'sized' || sizing.purchase_quantity == null)
    return (
      <>
        <span className="mrp-note">{action}</span>
        {standardOrder}
      </>
    );
  return (
    <>
      <strong>{action}</strong>
      {sizing.stock_per_purchase_unit != null && sizing.stock_unit !== sizing.purchase_unit ? (
        <small>
          {count(sizing.stock_per_purchase_unit, sizing.stock_unit)} / {sizing.purchase_unit}
        </small>
      ) : (
        sizing.order_multiple_stock != null && (
          <small>Multiple of {count(sizing.order_multiple_stock, sizing.stock_unit)}</small>
        )
      )}
      {standardOrder}
    </>
  );
}
