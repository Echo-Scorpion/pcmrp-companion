import Big from 'big.js';
import { counter, record, sameContext } from '../lib/remoteProtocol';
import type {
  CountCase,
  CountReviewQuery,
  CountReviews,
  RecountCommand,
} from './generated/types.gen';

// Only these replies confirm that the command was rejected. Anything
// else must preserve the original command ID in case it already committed.
export function recountRejection(value: unknown) {
  if (
    value === 'stale_inventory' ||
    value === 'count_already_open' ||
    value === 'count_unavailable'
  )
    return value;
  return undefined;
}

export const countReasons = {
  unexpected_balance: 'Unexpected balance',
  possible_receipt: 'Possible receipt',
  possible_transfer: 'Possible transfer',
  possible_issue: 'Possible job issue',
} as const;

const area = /^(STORES|AREA([2-9]|1[0-9]|20))$/;
const digest = /^[a-f0-9]{64}$/;
const balance = (v: unknown): v is string =>
  typeof v === 'string' && /^-?\d{1,30}(\.\d{1,30})?$/.test(v);
const physical = (v: string) =>
  typeof v === 'string' && /^(0|[1-9][0-9]{0,11})(\.[0-9]{1,6})?$/.test(v);
const text = (v: unknown) => typeof v === 'string' && v.trim().length > 0;

function distinct<T>(rows: readonly T[], identity: (row: T) => string) {
  return new Set(rows.map(identity)).size === rows.length;
}

function validCase(item: CountCase, data: CountReviews) {
  if (
    !item ||
    !counter(item.case_id) ||
    typeof item.area !== 'string' ||
    !area.test(item.area) ||
    typeof item.reason !== 'string' ||
    !Object.hasOwn(countReasons, item.reason) ||
    !balance(item.opening_balance) ||
    !text(item.requested_at) ||
    typeof item.mine !== 'boolean' ||
    typeof item.generation_id !== 'string' ||
    !digest.test(item.generation_id) ||
    !counter(item.policy_revision) ||
    item.current_balance !== (data.areas[item.area] ?? null) ||
    item.changed !==
      (item.generation_id !== data.generation_id ||
        item.policy_revision !== data.policy_revision) ||
    // A policy edit can change eligibility, never the captured area quantity.
    (item.generation_id === data.generation_id && item.current_balance !== item.opening_balance) ||
    typeof item.more_movements !== 'boolean' ||
    !Array.isArray(item.movements) ||
    item.movements.length > 20 ||
    !item.movements.every(
      (m) =>
        m &&
        typeof m.generation_id === 'string' &&
        digest.test(m.generation_id) &&
        text(m.captured_at) &&
        balance(m.change) &&
        ['onhand', 'area2qty', 'onorder'].includes(m.field),
    ) ||
    !distinct(item.movements, (row) => row.generation_id + row.field) ||
    !Array.isArray(item.receipts) ||
    item.receipts.length > 20 ||
    !(
      typeof item.receipts_complete === 'boolean' ||
      (item.receipts_complete === null && item.receipts.length === 0)
    ) ||
    !item.receipts.every(
      (r) => r && text(r.po_number) && text(r.item_number) && text(r.unit) && balance(r.change),
    ) ||
    !distinct(item.receipts, (row) => JSON.stringify([row.po_number, row.item_number]))
  )
    return false;
  const observed = item.observation;
  return (
    observed === null ||
    (!!observed &&
      text(observed.recorded_at) &&
      typeof observed.generation_id === 'string' &&
      digest.test(observed.generation_id) &&
      counter(observed.policy_revision) &&
      balance(observed.balance) &&
      balance(observed.quantity) &&
      physical(observed.quantity) &&
      balance(observed.variance) &&
      (observed.generation_id !== item.generation_id ||
        observed.balance === item.opening_balance) &&
      (observed.generation_id !== data.generation_id ||
        observed.balance === item.current_balance) &&
      Big(observed.quantity).minus(observed.balance).eq(observed.variance))
  );
}

export function verifiedReview(data: CountReviews, query: CountReviewQuery) {
  return (
    data?.contract === 'companion-v1' &&
    sameContext(data.context, query.expected_context) &&
    data.generation_id === query.generation_id &&
    data.policy_revision === query.policy_revision &&
    data.part_number === query.part_number &&
    record(data.areas) &&
    Object.entries(data.areas).every(([slot, q]) => area.test(slot) && balance(q)) &&
    typeof data.more_cases === 'boolean' &&
    Array.isArray(data.cases) &&
    data.cases.length <= 20 &&
    data.cases.every((item) => validCase(item, data)) &&
    distinct(data.cases, (item) => item.case_id) &&
    distinct(
      data.cases.filter((item) => item.mine && !item.observation),
      (item) => item.area,
    )
  );
}

export function observedCommand(
  query: CountReviewQuery,
  item: CountCase,
  quantity: string,
): RecountCommand | null {
  if (!item.mine || item.observation || item.current_balance === null || !physical(quantity))
    return null;
  return {
    ...query,
    operation: 'observe',
    area: item.area,
    case_id: item.case_id,
    quantity,
    expected_balance: item.current_balance,
  };
}

export function confirmedCase(review: CountReviews, command: RecountCommand, id: string) {
  const row = review.cases.find(
    (item) => item.mine && item.case_id === id && item.area === command.area,
  );
  if (!row) return false;
  if (command.operation === 'request')
    return (
      row.reason === command.reason &&
      row.generation_id === command.generation_id &&
      row.policy_revision === command.policy_revision
    );
  const count = row.observation;
  return (
    command.case_id === id &&
    !!count &&
    count.generation_id === command.generation_id &&
    count.policy_revision === command.policy_revision &&
    count.quantity === command.quantity &&
    count.balance === command.expected_balance
  );
}
