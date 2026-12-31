import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { BomApprovedAlternatives } from './BomOccurrenceReports';
import { X } from 'lucide-react';
import { PurchaseTimingNotice } from '../components/PurchaseTimingNotice';
import { sameContext } from '../lib/remoteProtocol';
import { readPartPlanning } from './client';
import { DeliveryByDemand, SupplyLabel } from './DeliveryByDemand';
import {
  deliveryLinks,
  hasMrpDateLock,
  planningPartNumber,
  type DeliveryLinks,
} from './deliveryEvidence';
import { readPurchasingPart } from './purchasingPartLookup';
import { ReplenishmentAction } from './ReplenishmentAction';
import { DeficitRequirement, ReplenishmentEvidence } from './ReplenishmentEvidence';
import { StockTargetWarning } from './StockTargetWarning';
import { SupplyTraceButton } from './SupplyPreviewDialog';
import { PlanReviewButton } from './PlanReviewDialog';
import type { InventoryResponse, InventoryRow, PlanningDetail } from './generated/types.gen';
import {
  deliveryWarnings,
  demandSource,
  formatPurchasingQuantity as count,
  matchesPurchasingRow,
  supplyEligibility,
  supplySource,
  type EvidenceRow,
} from './purchasingEvidence';

function DemandLines({
  title,
  total,
  lines,
  links,
  unit,
}: {
  title: string;
  total: number;
  lines: EvidenceRow[];
  links: DeliveryLinks;
  unit?: string | null;
}) {
  return (
    <section>
      <h3>
        {title} <span>{count(total, unit)}</span>
      </h3>
      {lines.length ? (
        <table aria-label={title}>
          <thead>
            <tr>
              <th>Source</th>
              <th>Need date</th>
              <th>Quantity</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line) => {
              const { title: label, route, explanation } = demandSource(line);
              const short = links.shortages.get(line.demand_id);
              const deficit = links.deficits.get(line.demand_id);
              return (
                <tr key={String(line.demand_id)}>
                  <th scope="row">
                    {label}
                    {route && <small>{route}</small>}
                    {explanation && <small>{explanation}</small>}
                    <DeficitRequirement
                      deficit={deficit?.quantity}
                      required={deficit?.required_quantity}
                      unit={unit}
                    />
                    {short && <small>Short {count(Number(short.quantity), unit)}</small>}
                  </th>
                  <td>{typeof line.need_by_date === 'string' ? line.need_by_date : 'No date'}</td>
                  <td>{count(Number(line.quantity))}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <p>{title === 'Order demand' ? 'No open order demand.' : 'No shelf requirement.'}</p>
      )}
    </section>
  );
}

type LinkedDetail = {
  row: InventoryRow;
  result: PlanningDetail;
  links: DeliveryLinks;
};

type TraceAccess = { buyer: boolean; view: InventoryResponse; onAccessLost: () => void };
function EvidenceSections({
  result,
  row,
  links,
  buyer,
  view,
  onAccessLost,
}: LinkedDetail & TraceAccess) {
  const { demands, supply, allocations } = result.evidence;
  const unit = row.purchase_sizing?.stock_unit;
  const material = demands.filter(
    (line) => Number(line.quantity) > 0 || links.deficits.has(line.demand_id),
  );
  const sources = supply.filter((line) => line.quantity !== 0 || line.open_commitment);
  const { bySupply, byDemand } = links;
  return (
    <>
      <dl className="mrp-quantity-balances" aria-label="Shortage calculation">
        <div>
          <dt>Order demand</dt>
          <dd>{count(row.order_demand!)}</dd>
        </div>
        <div data-operation="+">
          <dt>Shelf requirement</dt>
          <dd>{count(row.shelf_demand!)}</dd>
        </div>
        {result.inventory_deficit > 0 && (
          <div data-operation="+">
            <dt>Inventory deficit</dt>
            <dd>{count(result.inventory_deficit)}</dd>
          </div>
        )}
        <div data-operation="−">
          <dt>Supply applied</dt>
          <dd>{count(result.allocated_supply)}</dd>
        </div>
        <div data-operation="=">
          <dt>Shortage</dt>
          <dd>{count(result.net_needed, unit)}</dd>
        </div>
      </dl>
      {sources.some(hasMrpDateLock) && (
        <p className="mrp-date-lock-note">
          <strong>MRP Date Lock</strong> means pc/MRP can restrict a PO line for orders that need it
          before its expected delivery date. Companion counts the open quantity.
        </p>
      )}
      <DeliveryByDemand row={row} result={result} links={links} />
      <DemandLines
        title="Order demand"
        links={links}
        total={row.order_demand!}
        unit={unit}
        lines={material.filter((line) => !line.kind)}
      />
      <DemandLines
        title="Shelf requirement"
        links={links}
        total={row.shelf_demand!}
        unit={unit}
        lines={material.filter((line) => !!line.kind)}
      />
      {result.stock_targets && (
        <p className="mrp-quantity-target">
          Shelf minimum {count(result.stock_targets.minimum, unit)}
          {result.stock_targets.maximum != null && (
            <>
              {' '}
              · Shelf maximum {count(result.stock_targets.maximum, unit)}. The minimum sets the
              target. The maximum flags excess stock after sizing.
              <StockTargetWarning targets={result.stock_targets} />
            </>
          )}
        </p>
      )}
      <section>
        <h3>Stock and purchase orders</h3>
        <dl className="mrp-quantity-balances">
          <div>
            <dt>Eligible stock</dt>
            <dd>{count(result.on_hand, unit)}</dd>
          </div>
          <div>
            <dt>Open PO</dt>
            <dd>{count(result.open_purchase_supply, unit)}</dd>
          </div>
        </dl>
        {sources.length ? (
          <table aria-label="Stock and purchase orders">
            <thead>
              <tr>
                <th>Source</th>
                <th>Eligibility</th>
                <th>PO due</th>
                <th>Quantity</th>
              </tr>
            </thead>
            <tbody>
              {sources.map((line) => (
                <tr key={String(line.supply_id)}>
                  <th scope="row">
                    <SupplyLabel source={line} />
                    {buyer &&
                      line.kind === 'purchase_line' &&
                      line.open_commitment === true &&
                      typeof line.supply_id === 'string' && (
                        <SupplyTraceButton
                          label={supplySource(line)}
                          view={view}
                          onAccessLost={onAccessLost}
                          target={{
                            part: row.partno,
                            id: line.supply_id,
                            quantity: String(line.quantity),
                            date:
                              typeof line.available_date === 'string' ? line.available_date : null,
                            unit: unit ?? null,
                            snapshot: result.snapshot_id,
                            day: result.as_of_date,
                          }}
                        />
                      )}
                  </th>
                  <td>{supplyEligibility(line)}</td>
                  <td>
                    {line.kind === 'purchase_line' ? String(line.available_date || 'No date') : '—'}
                  </td>
                  <td>{count(Number(line.quantity))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p>No stock or open purchase orders.</p>
        )}
        {!row.replenishment_basis && <PurchaseTimingNotice supply={supply} />}
      </section>
      {!!allocations.length && (
        <details className="mrp-quantity-allocations">
          <summary>How supply was applied</summary>
          <table aria-label="How supply was applied">
            <thead>
              <tr>
                <th>Supply</th>
                <th>Applied to</th>
                <th>Quantity</th>
              </tr>
            </thead>
            <tbody>
              {allocations.map((line) => {
                const source = bySupply.get(line.supply_id);
                const applied = byDemand.get(line.demand_id);
                const demand = applied && demandSource(applied);
                return (
                  <tr key={String(line.allocation_id)}>
                    <th scope="row">
                      {source ? <SupplyLabel source={source} /> : String(line.supply_id)}
                    </th>
                    <td>
                      {demand?.title ?? String(line.demand_id)}
                      {demand?.route && <small>{demand.route}</small>}
                    </td>
                    <td>{count(Number(line.quantity))}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </details>
      )}
    </>
  );
}

type ResolvedPart = { partno: string; basis: string };

function ReadEvidence({
  buyer,
  part,
  row,
  basis,
  view,
  onAccessLost,
  onResolved,
  refresh,
}: {
  buyer: boolean;
  part: string;
  row?: InventoryRow;
  basis: string;
  view: InventoryResponse;
  onAccessLost: () => void;
  onResolved: (part: ResolvedPart) => void;
  refresh: () => void;
}) {
  const [loaded, setLoaded] = useState<LinkedDetail | null>();
  const authority = useMemo(
    () => ({ context: view.context, onAccessLost }),
    [view.context, onAccessLost],
  );
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    async function load() {
      try {
        const selected =
          row ?? (await readPurchasingPart(part, view, basis, abort.signal, onAccessLost));
        if (abort.signal.aborted) return;
        if (!selected) {
          setLoaded(null);
          return;
        }
        const { data, response } = await readPartPlanning({
          headers: { 'X-PCMRP-Contract': 'companion-v1' },
          body: { part_number: planningPartNumber(selected.partno) },
          signal: abort.signal,
        });
        if (abort.signal.aborted) return;
        if (
          [401, 403, 426].includes(response?.status ?? 0) ||
          (data && (!sameContext(data.context, view.context) || data.role !== view.role))
        ) {
          onAccessLost();
          return;
        }
        if (response?.status !== 200 || !data)
          throw new Error('The quantity breakdown could not be loaded.');
        const links = matchesPurchasingRow(data, selected, basis)
          ? deliveryLinks(selected, data.result)
          : null;
        if (!links) {
          setError(
            'Timing unverified. The planning details differ from this row. Refresh before acting.',
          );
          return;
        }
        if (!row) onResolved({ partno: selected.partno, basis });
        setLoaded({ row: selected, result: data.result, links });
      } catch (problem) {
        if (!abort.signal.aborted) {
          setError(
            problem instanceof Error && problem.message
              ? problem.message
              : 'The quantity breakdown could not be loaded.',
          );
        }
      }
    }
    void load();
    return () => abort.abort();
  }, [part, row, basis, view, onAccessLost, onResolved, retry]);
  if (error)
    return (
      <p role="alert">
        {error}{' '}
        <button
          type="button"
          className="mrp-retry"
          onClick={() => {
            setError('');
            setRetry((attempt) => attempt + 1);
            refresh();
          }}
        >
          Retry
        </button>
      </p>
    );
  if (loaded === null) return <p role="status">No inventory part matches {part}.</p>;
  if (!loaded) return <p role="status">Loading quantity breakdown…</p>;
  const warnings = deliveryWarnings(loaded.row);
  const held = loaded.row.delivery_risk?.held;
  if (held) warnings.push(`${count(held, loaded.row.purchase_sizing?.stock_unit)} on hold`);
  return (
    <>
      {!row && loaded.row.descript && <p>{loaded.row.descript}</p>}
      <div className="mrp-quantity-recommendation">
        <ReplenishmentAction row={loaded.row} />
        {warnings.length > 0 && (
          <small className="mrp-timing-warning">Check delivery · {warnings.join(' · ')}</small>
        )}
      </div>
      <ReplenishmentEvidence row={loaded.row} view={view} onAccessLost={onAccessLost} />
      <PlanReviewButton view={view} part={loaded.row.partno} onAccessLost={onAccessLost} />
      <BomApprovedAlternatives
        authority={authority}
        part={loaded.row.partno}
        date={view.result.planning.as_of_date}
        generationId={view.generation_id}
      />

      <EvidenceSections {...loaded} buyer={buyer} view={view} onAccessLost={onAccessLost} />
    </>
  );
}

export function PurchasingQuantityDetail({
  buyer,
  part,
  row,
  basis,
  view,
  current,
  connected,
  exact,
  refresh,
  onAccessLost,
  onClose,
}: {
  buyer: boolean;
  part: string;
  row?: InventoryRow;
  basis: string;
  view: InventoryResponse;
  current: boolean;
  connected: boolean;
  exact: boolean;
  refresh: () => void;
  onAccessLost: () => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [resolved, setResolved] = useState<ResolvedPart>();
  const displayPart =
    resolved?.basis === basis && planningPartNumber(resolved.partno) === planningPartNumber(part)
      ? resolved.partno
      : part;
  useLayoutEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="mrp-quantity-dialog"
      aria-labelledby="mrp-quantity-heading"
      onClose={onClose}
    >
      <header>
        <div>
          <h2 id="mrp-quantity-heading">Why this quantity?</h2>
          <p>
            <strong>{row?.partno ?? displayPart}</strong>
            {row?.descript && <> · {row.descript}</>}
          </p>
        </div>
        <button
          autoFocus
          type="button"
          onClick={() => dialog.current?.close()}
          aria-label="Close quantity breakdown"
        >
          <X size={19} />
        </button>
      </header>
      <div className="mrp-quantity-body">
        {!connected ? (
          <p role="status">Reconnect to view the quantity breakdown.</p>
        ) : !current ? (
          <p role="status">Updating material requirements…</p>
        ) : !row && !exact ? (
          <p role="status">This part is no longer in the current shortage list.</p>
        ) : (
          <ReadEvidence
            buyer={buyer}
            key={JSON.stringify([part, basis])}
            part={part}
            row={row}
            basis={basis}
            view={view}
            onAccessLost={onAccessLost}
            onResolved={setResolved}
            refresh={refresh}
          />
        )}
      </div>
    </dialog>
  );
}
