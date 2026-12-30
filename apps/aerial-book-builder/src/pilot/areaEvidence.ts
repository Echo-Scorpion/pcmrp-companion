import type {
  AreaCommand,
  AreaEntry,
  AreaView,
  PendingCount,
  Position,
} from './generated/types.gen';

// The service posts stock in millionths. Compare its two snapshots exactly,
// without rounding or deriving a second Planning projection in the desktop.
export const quantity = /^(0|[1-9][0-9]{0,6})(\.[0-9]{1,6})?$/;
const aggregate = /^(0|[1-9][0-9]{0,7})(\.[0-9]{1,6})?$/;
const areaKey = { STORES: 'stores', AREA2: 'paint' } as const;
const fields = [
  'stores',
  'paint',
  'inspection',
  'total_on_hand',
  'planning_eligible_on_hand',
  'planning_available',
  'to_make',
] as const;

function units(value: string) {
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole + fraction.padEnd(6, '0'));
}

export function validPosition(value: Position) {
  return (
    value &&
    fields.every((key) => typeof value[key] === 'string' && aggregate.test(value[key])) &&
    quantity.test(value.stores) &&
    quantity.test(value.paint) &&
    quantity.test(value.inspection) &&
    units(value.total_on_hand) ===
      units(value.stores) + units(value.paint) + units(value.inspection) &&
    // The fixed trial admits both working areas and holds all inspection
    // stock. Check conservation without allocating demand in the desktop.
    units(value.planning_eligible_on_hand) + units(value.inspection) ===
      units(value.total_on_hand) &&
    units(value.planning_available) <= units(value.planning_eligible_on_hand) &&
    (units(value.planning_available) === 0n || units(value.to_make) === 0n)
  );
}

export function samePosition(left: Position, right: Position) {
  return fields.every((key) => units(left[key]) === units(right[key]));
}

function sameCount(left: PendingCount, right: PendingCount) {
  return (
    left.count_id === right.count_id &&
    left.revision === right.revision &&
    left.actor_sid === right.actor_sid &&
    left.at === right.at &&
    left.area === right.area &&
    left.reason === right.reason &&
    units(left.counted) === units(right.counted) &&
    units(left.expected) === units(right.expected) &&
    units(left.variance) === units(right.variance) &&
    samePosition(left.proposed, right.proposed)
  );
}

/** Declines add journal rows without moving stock. An applied action adds
 * exactly one row and advances the stock revision by one, starting at 1. */
export function followsAreaView(view: AreaView, prior?: AreaView) {
  const advance = BigInt(view.revision) - BigInt(prior?.revision ?? '1');
  const rows = BigInt(view.entries_checked) - BigInt(prior?.entries_checked ?? '0');
  if (advance < 0n || rows < advance) return false;
  if (!prior) return true;
  if (view.role !== prior.role) return false;
  if (
    advance === 0n &&
    (!samePosition(view.position, prior.position) || view.count?.count_id !== prior.count?.count_id)
  )
    return false;
  // An open observation survives a transfer unchanged until it is dismissed.
  if (view.count && prior.count && view.count.count_id === prior.count.count_id)
    return sameCount(view.count, prior.count);
  return !view.count || BigInt(view.count.revision) > BigInt(prior.revision);
}

function delta(before: Position, after: Position, key: keyof Position) {
  return units(after[key]) - units(before[key]);
}

// An adjustment must change exactly one available area. The linked count
// below supplies the area and the observed quantity, including on replay.
function adjustment(before: Position, after: Position) {
  const stores = delta(before, after, 'stores');
  const paint = delta(before, after, 'paint');
  return (
    (stores === 0n) !== (paint === 0n) &&
    delta(before, after, 'inspection') === 0n &&
    delta(before, after, 'planning_eligible_on_hand') === stores + paint
  );
}

export function validProposal(view: AreaView, count: PendingCount) {
  const key = areaKey[count.area];
  const variance = units(count.counted) - units(count.expected);
  if (
    variance === 0n ||
    !quantity.test(count.variance.replace(/^-/, '')) ||
    units(count.variance) !== variance ||
    units(count.proposed[key]) !== units(count.counted) ||
    (view.role === 'Operator') !== (count.actor_sid === view.context.actor_sid)
  )
    return false;
  // Transfers may have moved stock between areas during review. The original
  // count remains visible for dismissal and cannot be approved in that case.
  if (view.revision !== count.revision) return true;
  return (
    units(view.position[key]) === units(count.expected) && adjustment(view.position, count.proposed)
  );
}

export function operationRole(action: AreaEntry['operation']['action']) {
  return action === 'transfer' || action === 'count' ? 'Operator' : 'Administrator';
}

export function sameIntent(entry: AreaEntry, original: AreaEntry | AreaCommand) {
  const actor = 'actor_sid' in original ? original.actor_sid : original.expected_context.actor_sid;
  return (
    entry.actor_sid === actor &&
    entry.expected_revision === original.expected_revision &&
    entry.operation.action === original.operation.action &&
    Object.entries(original.operation).every(
      ([key, value]) => Reflect.get(entry.operation, key) === value,
    )
  );
}

export function sameEntry(recorded: AreaEntry, entry: AreaEntry) {
  return (
    recorded.command_id === entry.command_id &&
    recorded.assertion_id === entry.assertion_id &&
    recorded.at === entry.at &&
    recorded.status === entry.status &&
    recorded.revision === entry.revision &&
    sameIntent(recorded, entry) &&
    samePosition(recorded.before, entry.before) &&
    samePosition(recorded.after, entry.after)
  );
}

export function validEffect(entry: AreaEntry) {
  const { before, after, operation, status, revision, expected_revision: expected } = entry;
  if (entry.role !== operationRole(operation.action)) return false;
  if (status === 'stale_revision') return revision !== expected && samePosition(before, after);
  if (status === 'area_limit' || status === 'insufficient_stock') {
    if (operation.action !== 'transfer' || revision !== expected || !samePosition(before, after))
      return false;
    const amount = units(operation.quantity);
    const storesDelta = operation.source === 'STORES' ? -amount : amount;
    // AreaBalances checks Stores first when both legs would violate a limit.
    for (const balance of [units(before.stores) + storesDelta, units(before.paint) - storesDelta]) {
      if (balance < 0n) return status === 'insufficient_stock';
      if (balance >= 10_000_000n * 1_000_000n) return status === 'area_limit';
    }
    return false;
  }
  if (status === 'count_pending')
    return operation.action === 'count' && revision === expected && samePosition(before, after);
  if (status === 'count_conflict')
    return operation.action === 'approve' && revision === expected && samePosition(before, after);
  if (status === 'unknown_count')
    return entry.role === 'Administrator' && revision === expected && samePosition(before, after);

  if (BigInt(revision) !== BigInt(expected) + 1n) return false;
  switch (operation.action) {
    case 'transfer': {
      const amount = units(operation.quantity);
      const debit = areaKey[operation.source];
      const credit = areaKey[operation.destination];
      return (
        status === 'transferred' &&
        delta(before, after, debit) === -amount &&
        delta(before, after, credit) === amount &&
        fields.every((key) => key === debit || key === credit || delta(before, after, key) === 0n)
      );
    }
    case 'count': {
      const match = units(before[areaKey[operation.area]]) === units(operation.quantity);
      return status === (match ? 'matched' : 'counted') && samePosition(before, after);
    }
    case 'approve':
      return status === 'adjusted' && adjustment(before, after);
    case 'dismiss':
      return status === 'dismissed' && samePosition(before, after);
  }
}

export function matchesCount(approval: AreaEntry, recorded: AreaEntry) {
  return (
    approval.operation.action === 'approve' &&
    recorded.operation.action === 'count' &&
    recorded.command_id === approval.operation.count_id &&
    recorded.status === 'counted' &&
    recorded.revision === approval.expected_revision &&
    recorded.actor_sid !== approval.actor_sid &&
    samePosition(recorded.after, approval.before) &&
    units(approval.after[areaKey[recorded.operation.area]]) === units(recorded.operation.quantity)
  );
}

/** The latest read may include other commands committed after this one. */
export function matchesResult(view: AreaView, entry: AreaEntry) {
  if (view.revision !== entry.revision) return BigInt(view.revision) > BigInt(entry.revision);
  if (!samePosition(view.position, entry.after)) return false;
  if (entry.status === 'count_pending') return view.count !== null;
  if (entry.status === 'unknown_count' && 'count_id' in entry.operation)
    return view.count?.count_id !== entry.operation.count_id;
  if (entry.status === 'count_conflict' && entry.operation.action === 'approve')
    return (
      view.count?.count_id === entry.operation.count_id && view.count.revision !== view.revision
    );
  if (entry.status === 'counted' && entry.operation.action === 'count') {
    return (
      view.count?.count_id === entry.command_id &&
      view.count.revision === entry.revision &&
      view.count.actor_sid === entry.actor_sid &&
      view.count.area === entry.operation.area &&
      units(view.count.counted) === units(entry.operation.quantity)
    );
  }
  if (entry.status === 'matched' || entry.status === 'dismissed' || entry.status === 'adjusted')
    return view.count === null;
  return true;
}
