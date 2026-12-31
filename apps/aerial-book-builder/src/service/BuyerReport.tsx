import { useContext, useMemo, useState } from 'react';
import { ChartColumn, Search, X } from 'lucide-react';
import { InventoryPartNavigation } from './partNavigation';
import { BuyerReportOutput } from './BuyerReportOutput';
import { ReportRows } from './PurchaseReportRows';
import { PurchaseDateReview } from './PurchaseDateReview';
import { SupplyTraceButton } from './SupplyPreviewDialog';
import { buyerLineTargets } from './supplyPreview';
import { SupplierDeliveryReport } from './SupplierDeliveryReport';
import { activityWorkbook } from './purchaseWorkbook';
import { displayDate } from './purchaseProjection';
import { useBuyerFilter } from './purchaseBoard';
import {
  activityNames,
  collectActivity,
  nearReportEnd,
  useBuyerActivity,
  reportSnapshot,
} from './purchaseActivity';
import type {
  BuyerReportQuery,
  BuyerReportResponse,
  PurchaseActivity,
} from './generated/types.gen';
import type { BuyerIdentity } from './purchaseClient';
import './purchaseDocuments.css';

const quantity = (value: string | null, unit: string | null) =>
  value === null ? '—' : value + (unit ? ' ' + unit : '');
const lineStatus = {
  fulfilled: 'Received',
  open: 'Open',
  partial: 'Partial',
  excluded: 'Excluded',
  closed: 'Closed',
};
type Scope = keyof typeof activityNames;

function BuildTrace({
  line,
  view,
  buyer,
}: {
  line: PurchaseActivity;
  view: BuyerReportResponse;
  buyer: BuyerIdentity;
}) {
  if (line.status === 'excluded') return <small>No allocation · Part absent from inventory.</small>;
  if (line.status === 'closed' || line.status === 'fulfilled') return null;
  const targets = buyerLineTargets(line, view.result);
  if (!targets.length) return <small>Allocation unverified · Refresh the snapshot.</small>;
  return targets.map((target) => {
    const arrival = target.id.includes(':arrival:')
      ? ' · accepted ' + target.date + ' · ' + quantity(target.quantity, target.unit)
      : '';
    return (
      <SupplyTraceButton
        key={JSON.stringify([view.generation_id, view.policy_revision, target])}
        target={target}
        label={'PO ' + line.po_number + ' · line ' + line.item_number + arrival}
        arrival={arrival}
        view={view}
        onAccessLost={buyer.onAccessLost}
      />
    );
  });
}

function ActivityTable({
  items,
  printing = false,
  filterSupplier,
  view,
  buyer,
}: {
  items: PurchaseActivity[];
  printing?: boolean;
  filterSupplier?: (id: string) => void;
  view?: BuyerReportResponse;
  buyer?: BuyerIdentity;
}) {
  const open = useContext(InventoryPartNavigation);
  return (
    <table
      className={printing ? '' : 'po-grid'}
      aria-label="pc/MRP purchase activity"
      aria-rowcount={items.length + 1}
    >
      <thead>
        <tr>
          <th>PO / item</th>
          <th>Supplier</th>
          <th>Part</th>
          <th>Due</th>
          <th>Ordered</th>
          <th>Received</th>
          <th>Open stock</th>
          <th>Unit cost</th>
          <th>Terms</th>
        </tr>
      </thead>
      <ReportRows rows={items} columns={9} printing={printing}>
        {(line, i) => (
          <tr aria-rowindex={i + 2} key={line.po_number + '-' + line.item_number + '-' + i}>
            <th scope="row">
              {line.po_number || '—'} · {line.item_number || '—'}
              <small>{displayDate(line.order_date)}</small>
              <PurchaseDateReview line={line} />
              {line.related_document && (
                <small>
                  SO / contract <span className="po-related-number">{line.related_document}</span>
                </small>
              )}
            </th>
            <td>
              {filterSupplier && line.supplier_id ? (
                <button
                  type="button"
                  title="Filter by this supplier"
                  className="po-link"
                  onClick={() => filterSupplier(line.supplier_id)}
                >
                  {line.supplier_name || line.supplier_id}
                </button>
              ) : (
                line.supplier_name || line.supplier_id || '—'
              )}
              {line.supplier_name && <small>{line.supplier_id}</small>}
              {line.acknowledged != null && (
                <small>{line.acknowledged ? 'PO acknowledged' : 'Awaiting acknowledgment'}</small>
              )}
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
            <td>
              {displayDate(line.due_date)}
              <small className={line.late && !printing ? 'po-caution' : ''}>
                {line.late ? 'Late · ' : ''}
                {lineStatus[line.status]}
              </small>
              {line.original_required && line.original_required !== line.due_date && (
                <small>Originally {displayDate(line.original_required)}</small>
              )}
              {line.original_ship && <small>Ship {displayDate(line.original_ship)}</small>}
              {line.revised_ship && <small>Revised ship {displayDate(line.revised_ship)}</small>}
            </td>
            <td>{quantity(line.ordered, line.unit)}</td>
            <td>
              {quantity(line.received, line.unit)}
              {line.last_receipt && <small>{displayDate(line.last_receipt)}</small>}
              {line.rejected != null && Number(line.rejected) !== 0 && (
                <small>Rejected {quantity(line.rejected, line.unit)}</small>
              )}
            </td>
            <td>
              <strong>{quantity(line.stock_open, line.stock_unit)}</strong>
              {view && buyer && !printing && <BuildTrace line={line} view={view} buyer={buyer} />}
            </td>
            <td>
              {line.cost === null ? '—' : line.cost + (line.currency ? ' ' + line.currency : '')}
              {line.cost !== null && line.unit && <small>per {line.unit}</small>}
            </td>
            <td>
              {line.terms || '—'}
              {line.freight != null && Number(line.freight) !== 0 && (
                <small>Freight {line.freight}</small>
              )}
              {line.discount_percent != null && Number(line.discount_percent) !== 0 && (
                <small>Discount {line.discount_percent}%</small>
              )}
              {line.tax_percent != null && Number(line.tax_percent) !== 0 && (
                <small>Tax {line.tax_percent}%</small>
              )}
            </td>
          </tr>
        )}
      </ReportRows>
    </table>
  );
}

export function BuyerReport({
  buyer,
  active,
  epoch,
  part,
  historySearch,
}: {
  buyer: BuyerIdentity;
  historySearch?: string;
  active: boolean;
  epoch: number;
  part?: string;
}) {
  const [delivery, setDelivery] = useState(false);
  const [scope, setScope] = useState<Scope>(
    part || historySearch !== undefined ? 'history' : 'open',
  );
  const [exact, setExact] = useState(part);
  const [supplier, setSupplier] = useState<string>();
  const [search, setSearch] = useState(historySearch ?? '');
  const filter = useBuyerFilter(search);
  const query = useMemo<BuyerReportQuery>(
    () => ({ scope, part_number: exact, supplier_id: supplier, search: filter, limit: 100 }),
    [scope, exact, supplier, filter],
  );
  const { data, problem, busy, more } = useBuyerActivity(buyer, query, active && !delivery, epoch);
  const page = data?.result;
  const snapshot = reportSnapshot(data);
  const ready =
    active &&
    data &&
    page?.captured &&
    page.total > 0 &&
    !problem &&
    !busy &&
    filter === search.trim();
  const subtitle = [
    activityNames[scope],
    exact ? 'Part ' + exact : '',
    supplier ? 'Supplier ' + supplier : '',
    filter,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <>
      {delivery && (
        <SupplierDeliveryReport
          buyer={buyer}
          active={active}
          epoch={epoch}
          initialSearch={search}
          initialPart={exact}
          initialSupplier={supplier}
          back={() => setDelivery(false)}
        />
      )}
      <div className="po-activity" style={delivery ? { display: 'none' } : undefined}>
        <div className="po-row">
          <label className="po-search">
            <Search size={16} />
            <input
              aria-label="Search buyer report"
              type="search"
              value={search}
              maxLength={256}
              placeholder="PO, part, supplier or terms"
              onChange={(e) => {
                setSearch(e.target.value);
              }}
            />
          </label>
          <div className="po-actions">
            {exact && (
              <button className="po-pill" onClick={() => setExact(undefined)}>
                Part {exact} <X size={14} />
              </button>
            )}
            {supplier && (
              <button className="po-pill" onClick={() => setSupplier(undefined)}>
                Supplier {supplier} <X size={14} />
              </button>
            )}
            <button type="button" className="settings-button" onClick={() => setDelivery(true)}>
              <ChartColumn size={16} />
              Supplier delivery
            </button>
            {!delivery && (
              <BuyerReportOutput<PurchaseActivity[]>
                key={JSON.stringify([query, epoch, active, search, buyer.context])}
                enabled={Boolean(ready)}
                count={page?.total ?? 0}
                source={data}
                collect={(signal, progress) =>
                  collectActivity(buyer, query, data!, signal, progress)
                }
                workbook={(rows) =>
                  activityWorkbook(rows, activityNames[scope], { query, snapshot: data! })
                }
                paper={(rows) => (
                  <>
                    <header>
                      <strong>UTEM · Buyer report</strong>
                      <b>{rows.length} purchase lines</b>
                    </header>
                    <p>
                      {subtitle} · {snapshot}
                    </p>
                    <p className="po-print-caption">
                      Ordered, received and rejected are in order units. Open stock uses inventory
                      units. Costs are per order unit. A missing currency is unknown. Late uses the
                      recorded due date even when dates need review.
                    </p>
                    <ActivityTable items={rows} printing />
                  </>
                )}
              />
            )}
          </div>
        </div>
        <div className="po-row">
          <nav aria-label="Purchase line status" className="po-filters">
            {(Object.keys(activityNames) as Scope[]).map((key) => {
              const count = page?.[(key + '_count') as `${Scope}_count`];
              return (
                <button
                  type="button"
                  key={key}
                  aria-pressed={scope === key}
                  aria-label={activityNames[key]}
                  onClick={() => {
                    setScope(key);
                  }}
                >
                  {activityNames[key]}{' '}
                  {count !== undefined && <small>{count.toLocaleString()}</small>}
                </button>
              );
            })}
          </nav>
          <small>{snapshot}</small>
        </div>
        {scope === 'history' && page?.captured && (
          <p className="po-history-note">
            History includes open, received, closed and excluded lines in the current snapshot,
            newest orders first. Descriptions come from inventory at the time of the snapshot.
            Orders outside the snapshot are unavailable here.
          </p>
        )}
        {problem && !page?.captured && <p role="alert">{problem}</p>}
        {page && !page.captured ? (
          <p className="po-message" role="status">
            Purchase history is unavailable for this snapshot. Refresh the shared source.
          </p>
        ) : page && page.total > 0 ? (
          <div
            className="po-activity-scroll po-wrap"
            onScroll={(event) => {
              if (ready && !delivery && nearReportEnd(event.currentTarget)) more();
            }}
          >
            <ActivityTable
              items={page.items}
              filterSupplier={setSupplier}
              view={data}
              buyer={buyer}
            />
          </div>
        ) : (
          !problem && (
            <p role="status" className="po-message">
              {busy ? 'Reading purchase activity…' : 'No purchase lines match.'}
            </p>
          )
        )}
        {page?.captured && (
          <div className="po-row">
            {problem ? (
              <small role="alert">{problem}</small>
            ) : (
              <small>
                {page.items.length.toLocaleString()} of {page.total.toLocaleString()} lines. Open
                quantities use stock units. Costs are per pc/MRP order unit. Unspecified currencies
                stay blank.
              </small>
            )}
            {page.items.length < page.total && (
              <button
                type="button"
                className="settings-button"
                disabled={busy || filter !== search.trim()}
                onClick={more}
              >
                {busy ? 'Loading…' : problem ? 'Retry loading lines' : 'More lines'}
              </button>
            )}
          </div>
        )}
      </div>
    </>
  );
}
