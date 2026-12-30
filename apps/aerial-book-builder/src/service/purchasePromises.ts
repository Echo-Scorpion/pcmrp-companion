import Big from 'big.js';
import type {
  PurchaseDetailResponse,
  PurchaseOrder,
  SplitPromise,
  SupplierConfirmation,
} from './generated/types.gen';
import { quoteDecimal } from './supplierQuoteSeed';

export type Portion = Pick<SplitPromise, 'promised_date' | 'stock_quantity'>;
type Schedules = Record<string, Portion[] | undefined>;
export const maxPromiseDates = 250;

function sum(rows: Portion[]) {
  return rows.reduce((total, row) => total.plus(row.stock_quantity), Big(0));
}

function promisedLate(rows: Portion[], requested?: string | null) {
  return requested ? sum(rows.filter((row) => row.promised_date > requested)).toFixed() : null;
}

export function checkPortions(
  rows: Portion[],
  open: string | null,
  acknowledged: string,
  requested?: string | null,
) {
  const portions = rows.flatMap((row) => {
    const quantity = quoteDecimal(row.stock_quantity, true);
    return quantity ? [{ ...row, stock_quantity: quantity }] : [];
  });
  const dates = rows.map((row) => row.promised_date);
  const total = sum(portions);
  let problem: string | null = null;
  if (open == null || !Big(open).gt(0))
    problem = 'Review the open quantity before scheduling deliveries.';
  else if (rows.length < 2 || dates.some((day) => !day))
    problem = 'Enter at least two delivery dates.';
  else if (dates.some((day) => day < acknowledged))
    problem = 'A delivery cannot precede the acknowledgment.';
  else if (new Set(dates).size !== dates.length)
    problem = 'Use a different date for each delivery.';
  else if (portions.length !== rows.length)
    problem = 'Enter positive stock quantities with up to six decimal places.';
  else if (total.lt(open))
    problem = 'Add ' + Big(open).minus(total).toFixed() + ' to cover the open quantity.';
  else if (total.gt(open))
    problem =
      'Reduce the schedule by ' + total.minus(open).toFixed() + ' to match the open quantity.';
  return {
    portions,
    total: total.toFixed(),
    late: problem ? null : promisedLate(portions, requested),
    problem,
  };
}

/** A proposed amendment never supplies the dates for an existing confirmation. */
export function promiseTiming(order: PurchaseOrder, id: string) {
  const issued = order.issued_document ?? order.document;
  const line = issued.lines.find((item) => item.line_id === id);
  const requested = line?.expected_date ?? issued.delivery_date ?? null;
  const cancelled = order.status === 'cancelled';
  const open = cancelled
    ? '0'
    : (order.balances.find((row) => row.line_id === id)?.open_quantity ?? null);
  const confirmation = order.confirmation;
  const portions = (confirmation?.split_promises ?? [])
    .filter((row) => row.line_id === id)
    .sort((a, b) => a.promised_date.localeCompare(b.promised_date));
  const promised = portions.length
    ? null
    : (confirmation?.lines?.find((row) => row.line_id === id)?.promised_date ??
      confirmation?.promised_date ??
      null);
  const total = portions.length ? sum(portions).toFixed() : null;
  const lateAtConfirmation = portions.length ? promisedLate(portions, requested) : null;
  const closed = open != null && Big(open).eq(0);
  // A receipt identifies a PO line, never a dated portion of a promise. Even
  // an exact quantity match does not tell us which delivery arrived.
  const review =
    total != null &&
    !closed &&
    (open == null || !Big(total).eq(open) || !!order.split_review_lines?.includes(id));
  let late: string | null = null;
  if (closed) late = '0';
  else if (!review && open != null && requested) {
    if (portions.length) late = lateAtConfirmation;
    else if (promised) late = promised > requested ? open : '0';
  }
  let status = 'By requested date';
  if (cancelled) status = 'Order cancelled';
  else if (closed) status = 'No open stock';
  else if (review) status = 'Review remaining dates';
  else if (!promised && !portions.length) status = 'No promised date';
  else if (!requested) status = 'No requested date';
  else if (open == null) status = 'Check open quantity';
  else if (late != null && Big(late).gt(0)) status = 'After requested date';
  return {
    requested,
    promised,
    portions,
    total,
    open,
    closed,
    review,
    lateAtConfirmation,
    late,
    status,
  };
}

export function initialSplits(order: PurchaseOrder): Schedules {
  const splits: Schedules = {};
  for (const { line_id } of order.document.lines) {
    const { portions } = promiseTiming(order, line_id);
    if (portions.length) splits[line_id] = portions;
  }
  return splits;
}

export function draftPromises(
  order: PurchaseOrder,
  dates: Record<string, string>,
  splits: Schedules,
  acknowledged: string,
) {
  const previous = order.confirmation;
  const items = order.document.lines.map((line) => {
    const id = line.line_id;
    const timing = promiseTiming(order, id);
    const rows = splits[id];
    const date = dates[id] ?? '';
    const oldDate = previous?.lines?.find((entry) => entry.line_id === id)?.promised_date ?? '';
    const check = rows ? checkPortions(rows, timing.open, acknowledged, timing.requested) : null;
    const changed = rows
      ? rows.length !== timing.portions.length ||
        !!check?.problem ||
        rows.some((row) => {
          const prior = timing.portions.find((part) => part.promised_date === row.promised_date);
          const quantity = quoteDecimal(row.stock_quantity, true);
          return !prior || !quantity || !Big(quantity).eq(prior.stock_quantity);
        })
      : !!timing.portions.length || date !== oldDate;
    return { line, timing, rows, date, check, changed };
  });
  const lines = items.flatMap(({ line, date, rows }) =>
    date && !rows ? [{ line_id: line.line_id, promised_date: date }] : [],
  );
  const portions = items.flatMap(({ line, check }) =>
    (check?.portions ?? []).map((row) => ({ ...row, line_id: line.line_id })),
  );
  const count = items.reduce((n, item) => n + (item.rows?.length ?? 0), 0);
  return {
    items,
    lines,
    count,
    // Omit the extension on legacy simple confirmations. [] deliberately
    // returns the last split to one date and keeps it in the prior revision.
    split_promises: count || previous?.split_promises?.length ? portions : undefined,
    valid: count <= maxPromiseDates && !items.some(({ check }) => check?.problem),
    changed: items.some((item) => item.changed),
    reconfirm: items.some(
      (item) => item.timing.review && !item.changed && !!item.check && !item.check.problem,
    ),
  };
}

export type PromiseLine = ReturnType<typeof draftPromises>['items'][number];

// A service switch or a replay of a superseded revision can return a different
// current order. Do not dismiss the form as if the submitted dates were saved.
export function matchesSplitEvidence(
  submitted: SplitPromise[],
  saved: Pick<PurchaseDetailResponse, 'order' | 'supports_split_promises'>,
) {
  const recorded = saved.order.confirmation?.split_promises;
  if (saved.supports_split_promises !== true || !recorded || recorded.length !== submitted.length)
    return false;
  const key = (part: SplitPromise) => part.line_id + '/' + part.promised_date;
  const quantities = new Map(recorded.map((part) => [key(part), part.stock_quantity]));
  return (
    quantities.size === submitted.length &&
    new Set(submitted.map(key)).size === submitted.length &&
    submitted.every((part) => quantities.get(key(part)) === part.stock_quantity)
  );
}

export function matchesConfirmation(
  before: PurchaseOrder,
  submitted: SupplierConfirmation,
  saved: Pick<PurchaseDetailResponse, 'order' | 'supports_split_promises'>,
) {
  const { order } = saved;
  const recorded = order.confirmation;
  if (
    !recorded ||
    order.order_id !== before.order_id ||
    !before.po_number ||
    order.po_number !== before.po_number ||
    !before.issued_revision ||
    order.issued_revision !== before.issued_revision ||
    !['open', 'partial'].includes(order.status) ||
    order.revision !== String(BigInt(before.revision) + 1n) ||
    order.split_review_lines?.length ||
    recorded.reference !== submitted.reference.trim() ||
    recorded.acknowledged_on !== submitted.acknowledged_on ||
    (recorded.promised_date ?? null) !== (submitted.promised_date ?? null) ||
    (recorded.tracking ?? '') !== (submitted.tracking ?? '').trim()
  )
    return false;
  const expected = submitted.lines ?? [];
  const actual = recorded.lines ?? [];
  const dates = new Map(actual.map((row) => [row.line_id, row.promised_date]));
  if (
    expected.length !== actual.length ||
    dates.size !== actual.length ||
    new Set(expected.map((row) => row.line_id)).size !== expected.length ||
    expected.some((row) => dates.get(row.line_id) !== row.promised_date)
  )
    return false;
  return submitted.split_promises
    ? matchesSplitEvidence(submitted.split_promises, saved)
    : !recorded.split_promises?.length;
}
