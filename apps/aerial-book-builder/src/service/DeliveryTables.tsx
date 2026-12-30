import { useContext } from 'react';
import type { PurchaseActivity, SupplierDelivery } from './generated/types.gen';
import { InventoryPartNavigation } from './partNavigation';
import { PurchaseDateReview } from './PurchaseDateReview';
import { ReportRows } from './PurchaseReportRows';
import {
  deliveryKeys,
  deliveryRate,
  outcomes,
  supplierLabel,
  type Outcome,
} from './supplierDelivery';
import { displayDate } from './purchaseProjection';

export function SupplierTable({
  rows,
  drill,
}: {
  rows: SupplierDelivery[];
  drill?: (supplier: SupplierDelivery, outcome?: Outcome) => void;
}) {
  return (
    <table
      className={drill ? 'po-grid delivery-groups' : 'delivery-groups'}
      aria-rowcount={rows.length + 1}
      aria-label="Supplier delivery performance"
    >
      <thead>
        <tr>
          <th scope="col">Supplier</th>
          <th scope="col">On-time rate</th>
          {deliveryKeys.map((key) => (
            <th scope="col" key={key}>
              {outcomes[key]}
            </th>
          ))}
        </tr>
      </thead>
      <ReportRows rows={rows} columns={2 + deliveryKeys.length} printing={!drill}>
        {(row, i) => {
          const name = row.supplier_name || row.supplier_id || 'No supplier ID';
          const id = supplierLabel(row);
          return (
            <tr aria-rowindex={i + 2} key={row.supplier_id}>
              <th scope="row">
                {drill ? (
                  <button
                    type="button"
                    className="po-link"
                    title={'All lines for ' + id}
                    onClick={() => drill(row)}
                  >
                    {name}
                  </button>
                ) : (
                  name
                )}
                {row.supplier_id && row.supplier_name && <small>{row.supplier_id}</small>}
              </th>
              <td>
                <strong>{deliveryRate(row)}</strong>
                {drill && row.eligible > 0 && (
                  <span aria-hidden="true" className="delivery-meter">
                    <span style={{ width: (row.on_time / row.eligible) * 100 + '%' }} />
                  </span>
                )}
                <small>
                  {row.eligible
                    ? row.on_time.toLocaleString() + ' of ' + row.eligible.toLocaleString()
                    : 'No scored lines'}
                </small>
              </td>
              {deliveryKeys.map((key) => (
                <td key={key} data-outcome={key}>
                  {drill && row[key] ? (
                    <button
                      type="button"
                      className="delivery-count"
                      aria-label={outcomes[key] + ' for ' + id}
                      onClick={() => drill(row, key)}
                    >
                      {row[key].toLocaleString()}
                    </button>
                  ) : (
                    row[key].toLocaleString()
                  )}
                </td>
              ))}
            </tr>
          );
        }}
      </ReportRows>
    </table>
  );
}

export function DeliveryLines({
  rows,
  printing = false,
}: {
  rows: PurchaseActivity[];
  printing?: boolean;
}) {
  const open = useContext(InventoryPartNavigation);
  return (
    <table
      className={printing ? 'delivery-lines' : 'po-grid delivery-lines'}
      aria-rowcount={rows.length + 1}
      aria-label="Delivery evidence"
    >
      <thead>
        <tr>
          <th scope="col">PO / item</th>
          <th scope="col">Supplier</th>
          <th scope="col">Part</th>
          <th scope="col">Outcome</th>
          <th scope="col">Due</th>
          <th scope="col">Last receipt</th>
          <th scope="col">Ordered</th>
          <th scope="col">Received</th>
        </tr>
      </thead>
      <ReportRows rows={rows} columns={8} printing={printing}>
        {(line, i) => (
          <tr aria-rowindex={i + 2} key={line.po_number + '-' + line.item_number + '-' + i}>
            <th scope="row">
              {line.po_number || '—'} · {line.item_number || '—'}
              <small>{displayDate(line.order_date)}</small>
              <PurchaseDateReview line={line} />
            </th>
            <td>
              {line.supplier_name || line.supplier_id || 'No supplier ID'}
              {line.supplier_name && <small>{line.supplier_id}</small>}
            </td>
            <td>
              {!printing && open && line.part_number ? (
                <button type="button" className="po-link" onClick={() => open(line.part_number)}>
                  {line.part_number}
                </button>
              ) : (
                line.part_number || '—'
              )}
              {line.inventory_description && (
                <small className="po-inventory-description">
                  Inventory · {line.inventory_description}
                </small>
              )}
            </td>
            <td data-outcome={line.outcome}>
              <strong>{line.outcome ? outcomes[line.outcome] : '—'}</strong>
              {line.status === 'partial' && <small>Partly received</small>}
            </td>
            <td>
              {displayDate(line.due_date)}
              {line.original_required && line.original_required !== line.due_date && (
                <small>Originally {displayDate(line.original_required)}</small>
              )}
            </td>
            <td>{displayDate(line.last_receipt)}</td>
            <td>
              {line.ordered ?? '—'} {line.ordered != null && line.unit}
            </td>
            <td>
              {line.received ?? '—'} {line.received != null && line.unit}
            </td>
          </tr>
        )}
      </ReportRows>
    </table>
  );
}
