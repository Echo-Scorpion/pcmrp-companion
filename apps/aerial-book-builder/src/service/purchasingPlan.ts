import { counter, sameContext } from '../lib/remoteProtocol';
import { queryInventory } from './client';
import { planningPartNumber, validDeliverySummary } from './deliveryEvidence';
import { validFreshness } from './sourceMetadata';
import type {
  DetailResponse,
  InventoryQuery,
  InventoryResponse,
  InventoryRow,
  ServiceContext,
} from './generated/types.gen';

export function planningBasis(view: InventoryResponse | DetailResponse) {
  const { context, role, generation_id, result } = view;
  const { as_of_date, snapshot_id, policy_version } =
    'planning' in result ? result.planning : result;
  return JSON.stringify([
    context.instance_id,
    context.actor_sid,
    role,
    generation_id,
    view.policy_revision,
    as_of_date,
    snapshot_id,
    policy_version,
  ]);
}

export type PurchasingPlan = {
  basis: string;
  generation: string;
  revision: string;
  // One verified selection feeds both lists. Only positive shortages can become actions.
  rows: InventoryRow[];
  deliveryAvailable: boolean;
  asOf: string;
  freshness: InventoryResponse['freshness'];
};

class UnsupportedPurchasingQuery extends Error {}

export async function readPurchasingPage(
  query: InventoryQuery,
  owner: Pick<InventoryResponse, 'context' | 'role'>,
  signal: AbortSignal,
  denyAccess: () => void,
): Promise<InventoryResponse> {
  signal.throwIfAborted();
  const { data, error, response } = await queryInventory({
    headers: { 'X-PCMRP-Contract': 'companion-v1' },
    body: { ...query, include_purchase_sizing: true, include_demand_breakdown: true },
    signal,
  });
  signal.throwIfAborted();
  if (
    [401, 403, 426].includes(response?.status ?? 0) ||
    (data && (!sameContext(owner.context, data.context) || data.role !== owner.role))
  ) {
    denyAccess();
    throw new Error('Access to the shared purchasing plan changed. Reopen Companion.');
  }
  // Earlier services may reject delivery selection or the demand breakdown.
  if (response?.status === 422 || (response?.status === 400 && error?.error === 'invalid'))
    throw new UnsupportedPurchasingQuery(
      'Update the shared Companion service to show order demand and shelf requirements.',
    );
  if (response?.status !== 200 || !data?.result?.planning || data.contract !== 'companion-v1')
    throw new Error('Could not read the shared purchasing plan. Check the connection and retry.');
  return data;
}

function positiveQuantity(value: number | null) {
  return value !== null && Number.isFinite(value) && value > 0;
}

function validSizing(row: InventoryRow, deliveryAvailable: boolean) {
  const sizing = row.purchase_sizing;
  if (!sizing) return false;
  const { status, purchase_quantity, rounded_stock_quantity, review_reasons: reasons } = sizing;
  if (
    !Array.isArray(reasons) ||
    reasons.some((reason) => typeof reason !== 'string' || !reason.trim())
  )
    return false;
  // The planner returns zero before evaluating spare holds or sourcing.
  if (row.to_make === 0)
    return (
      status === 'no_shortage' &&
      purchase_quantity === 0 &&
      rounded_stock_quantity === 0 &&
      !reasons.length
    );

  // Only the combined selection reports the held PO balance. Older services
  // can return its review reason without the balance. Ignore excluded stock.
  const hold = reasons.includes('purchase_supply_hold');
  const heldPurchase = (row.delivery_risk?.held ?? 0) > 0;
  if ((deliveryAvailable || row.delivery_risk) && hold !== heldPurchase) return false;
  if (hold && status !== 'review_supply') return false;
  const sourcing = row.replenishment_basis?.sourcing;
  if (status === 'sized')
    return (
      (!sourcing || sourcing === 'buy') &&
      !reasons.length &&
      positiveQuantity(purchase_quantity) &&
      positiveQuantity(rounded_stock_quantity)
    );
  if (purchase_quantity !== null || rounded_stock_quantity !== null) return false;
  switch (status) {
    case 'review_supply':
      return reasons.length > 0;
    case 'make_in_house':
      return (!sourcing || sourcing === 'make') && !reasons.length;
    case 'review_sourcing':
      return (!sourcing || sourcing === 'review') && reasons.includes('sourcing_unknown');
    case 'unknown_pack':
    case 'review_units':
      return !sourcing || sourcing === 'buy';
    default:
      return false;
  }
}

export function completePurchasingRow(row: InventoryRow, deliveryAvailable = false) {
  return (
    !!planningPartNumber(row.partno) &&
    Number.isFinite(row.to_make) &&
    row.to_make >= 0 &&
    Number.isFinite(row.planning_eligible_on_hand) &&
    Number.isFinite(row.order_demand) &&
    Number.isFinite(row.shelf_demand) &&
    validDeliverySummary(row) &&
    validSizing(row, deliveryAvailable)
  );
}

function validPlanRow(row: InventoryRow, deliveryAvailable: boolean) {
  if (!completePurchasingRow(row, deliveryAvailable)) return false;
  return row.delivery_risk ? deliveryAvailable : row.to_make > 0;
}

// Apply the type filter after reading one shared planning run.
export async function loadPurchasingPlan(
  context: ServiceContext,
  role: InventoryResponse['role'],
  signal: AbortSignal,
  denyAccess: () => void,
  minimumRevision = '0',
): Promise<PurchasingPlan> {
  const limit = 500;
  let deliveryAvailable = true;
  for (let attempt = 0; attempt < 2; attempt++) {
    const rows: InventoryRow[] = [];
    const partNumbers = new Set<string>();
    let first: InventoryResponse | undefined;
    while (true) {
      const filter: InventoryQuery = deliveryAvailable
        ? { shortages_and_delivery_risks: true }
        : { column_filters: { to_make: { type: 'numeric', min: 0, nonZero: true } } };
      let data: InventoryResponse;
      try {
        data = await readPurchasingPage(
          { ...filter, sort_field: 'partno', sort_dir: 'asc', limit, offset: rows.length },
          { context, role },
          signal,
          denyAccess,
        );
      } catch (error) {
        // Earlier services can still supply the original list. Never mix page formats.
        if (!(error instanceof UnsupportedPurchasingQuery) || !deliveryAvailable || first)
          throw error;
        deliveryAvailable = false;
        continue;
      }
      const { as_of_date, snapshot_id, policy_version } = data.result.planning;
      if (
        !/^[0-9a-f]{64}$/.test(data.generation_id) ||
        !counter(data.cursor, true) ||
        !counter(data.policy_revision) ||
        ![as_of_date, snapshot_id, policy_version].every(
          (field) => typeof field === 'string' && field.trim(),
        ) ||
        !validFreshness(data.freshness)
      )
        throw new Error(
          'The plan has an incomplete source or policy revision. Refresh Inventory and retry.',
        );
      first ??= data;
      const { total, items } = data.result;
      if (
        BigInt(data.policy_revision) < BigInt(minimumRevision) ||
        planningBasis(first) !== planningBasis(data) ||
        total !== first.result.total
      )
        break;
      if (first.freshness.last_load !== data.freshness.last_load)
        throw new Error('The plan has conflicting capture times. Refresh Inventory and retry.');
      if (
        !Number.isSafeInteger(total) ||
        total < 0 ||
        !Array.isArray(items) ||
        items.length !== Math.min(limit, total - rows.length)
      )
        throw new Error(
          'The service returned an incomplete purchasing plan. Retry to load it again.',
        );
      for (const row of items) {
        const part = planningPartNumber(row.partno);
        if (!validPlanRow(row, deliveryAvailable) || partNumbers.has(part))
          throw new Error(
            'The service returned an incomplete purchasing row. Retry after checking the Companion service version.',
          );
        rows.push(row);
        partNumbers.add(part);
      }
      if (rows.length === total)
        return {
          rows,
          deliveryAvailable,
          asOf: data.result.planning.as_of_date,
          freshness: data.freshness,
          basis: planningBasis(data),
          generation: data.generation_id,
          revision: data.policy_revision,
        };
    }
  }
  throw new Error('The shared plan changed while loading. Retry for the latest complete run.');
}
