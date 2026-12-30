import type { InventoryRow, PlanningDetail } from './generated/types.gen';
import {
  dateLockCheck,
  hasMrpDateLock,
  timingLabels,
  type DeliveryLinks,
} from './deliveryEvidence';
import { DeficitRequirement } from './ReplenishmentEvidence';
import {
  demandSource,
  formatPurchasingQuantity as count,
  supplySource,
  type EvidenceRow,
} from './purchasingEvidence';

function timing(line: EvidenceRow) {
  const reasons = line.timing_reasons;
  if (!Array.isArray(reasons)) return 'Timing unverified';
  if (!reasons.length)
    return line.timing_bucket === 'by_need' ? 'Due by need' : 'Timing unverified';
  return reasons.map((code) => timingLabels.get(code) ?? 'Check timing').join(' · ');
}

export function SupplyLabel({ source }: { source: EvidenceRow }) {
  return (
    <>
      {supplySource(source)}
      {hasMrpDateLock(source) && <small className="mrp-date-lock">MRP Date Lock</small>}
    </>
  );
}

const dateLockAdvice = {
  both: 'Check the order need date and confirm delivery with the supplier.',
  delivery: 'Confirm the delivery date with the supplier.',
  need: 'Check the order need date.',
  missed: 'Ask the supplier for the current status and a revised delivery date.',
  expedite: 'Ask the supplier about earlier delivery.',
};

export function DeliveryByDemand({
  row,
  result,
  links,
}: {
  row: InventoryRow;
  result: PlanningDetail;
  links: DeliveryLinks;
}) {
  const { byDemand: demands, bySupply: sources, deficits } = links;
  const unit = row.purchase_sizing?.stock_unit;
  const verified = row.replenishment_basis || row.delivery_risk;
  const incoming = result.evidence.allocations.filter(
    (line) => sources.get(line.supply_id)?.kind === 'purchase_line',
  );
  const held = row.delivery_risk?.held;
  if (!incoming.length && !held) return null;
  return (
    <section className="mrp-delivery-evidence">
      <h3>Delivery by demand</h3>
      {!!held && (
        <p className="mrp-check">{count(held, unit)} on hold, excluded from supply applied.</p>
      )}
      {incoming.length > 0 && (
        <>
          <p>
            Open PO quantities count toward the need, even when delivery is late or uncertain. Check
            these dates before buying more.
          </p>
          <table aria-label="Delivery by demand">
            <thead>
              <tr>
                <th scope="col">Need</th>
                <th scope="col">Purchase line</th>
                <th scope="col">Timing</th>
                <th scope="col">Applied</th>
              </tr>
            </thead>
            <tbody>
              {incoming.map((line) => {
                const source = sources.get(line.supply_id)!;
                const demand = demands.get(line.demand_id);
                const deficit = deficits.get(line.demand_id);
                const label = demand && demandSource(demand);
                const need = demand?.need_by_date;
                const due = source.available_date;
                const check = verified && dateLockCheck(line, source, demand);
                return (
                  <tr key={String(line.allocation_id)}>
                    <th scope="row">
                      {label?.title ?? 'Demand unknown'}
                      {label?.route && <small>{label.route}</small>}
                      <DeficitRequirement
                        deficit={deficit?.quantity}
                        required={deficit?.required_quantity}
                        unit={unit}
                      />
                      <small>
                        {demand?.kind ? 'Stock target' : 'Need'}{' '}
                        {typeof need === 'string' ? <time dateTime={need}>{need}</time> : 'unknown'}
                      </small>
                    </th>
                    <td>
                      <SupplyLabel source={source} />
                      <small>
                        Due{' '}
                        {typeof due === 'string' ? <time dateTime={due}>{due}</time> : 'unknown'}
                      </small>
                    </td>
                    <td
                      className={
                        Array.isArray(line.timing_reasons) && line.timing_reasons.length
                          ? 'mrp-check'
                          : undefined
                      }
                    >
                      {verified ? timing(line) : 'Timing unverified'}
                      {check && <small className="mrp-date-check">{dateLockAdvice[check]}</small>}
                    </td>
                    <td>{count(Number(line.quantity), unit)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}
