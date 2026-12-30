import type { UiKey, UiText } from './interfaceLanguage';
import { formatUi, UiFailure, type UiValues } from './interfaceLanguage/issue';
import { canonicalUuid, counter, sameContext } from '../lib/remoteProtocol';
import { positive } from './dispatchFormat';
import type { UserAccessResponse } from './generated/types.gen';
import { validIndividualPart } from './individualIdentity';
import { openPull } from './kanbanCards';
import { leanId } from './leanValues';
import { kanban, type ReleasedCard, type KanbanSupply } from './kanbanClient';
import { refillProgress, orderGap } from './kanbanProgress';
import type { LeanOwner } from './leanClient';
import type { SupplierQuoteSeed } from './supplierQuoteSeed';
import { canPreparePurchases } from './userAccess';

export type QuoteSession = {
  getSource: () => Pick<UserAccessResponse, 'role' | 'context'> | null;
  getSnapshot: () => { access?: UserAccessResponse | null };
  refreshAccess: () => Promise<unknown>;
};
export type QuoteNotice =
  | UiKey
  | { label: UiKey; values: UiValues }
  | { assignedTo: string; order: string; line: number; quantity: string; unit: string };
export function quoteNoticeText(notice: QuoteNotice, t: UiText = (key) => key) {
  if (typeof notice === 'string') return t(notice);
  if ('assignedTo' in notice) {
    const { order, line, quantity, unit, assignedTo } = notice;
    return [
      t('PO') + ' ' + order + ' ' + t('· line') + ' ' + line,
      quantity + ' ' + unit + ' ' + t('open'),
      t('Already linked to') + ' ' + assignedTo,
    ].join(' · ');
  }
  return formatUi(t(notice.label), notice.values);
}
export type CheckedQuote = {
  seed: Omit<SupplierQuoteSeed, 'request'>;
  warnings: string[];
  notices: QuoteNotice[];
  key: string;
};

const changed = 'This refill changed or closed. Refresh the card and check what is still needed.';
const supplyChanged =
  'The order list changed or could not be checked. Refresh the card and check open orders again.';

function allowed(owner: LeanOwner, session: QuoteSession) {
  const { access } = session.getSnapshot();
  return !!(
    owner.supervise &&
    owner.purchasing &&
    owner.valid() &&
    sameContext(owner.context, access?.context) &&
    access?.systems?.enabled.includes('kanban') &&
    access.systems.supervised.includes('kanban') &&
    canPreparePurchases(session.getSource(), access)
  );
}

function selection(row: ReleasedCard) {
  const { card, version, refill } = row;
  if (
    !refill ||
    !openPull(row) ||
    card.retired ||
    card.source_kind !== 'buy' ||
    typeof card.refill !== 'string' ||
    typeof card.stock_unit !== 'string' ||
    !card.stock_unit.trim() ||
    !validIndividualPart(card.part_number) ||
    !counter(version) ||
    !counter(refill.event) ||
    !counter(refill.request) ||
    BigInt(refill.event) < BigInt(refill.request)
  )
    return null;
  const progress = refillProgress(card, refill);
  if (!progress) return null;
  const reference = [card.card_id, version, refill.request].join('/');
  const key = JSON.stringify([
    reference,
    refill.event,
    refill.state,
    card.part_number,
    card.description,
    card.source,
    card.order_quantity,
    card.order_unit,
    card.refill,
    progress,
    refill.line?.order_id,
    refill.line?.line_id,
    refill.line?.revision,
  ]);
  return { key, reference, progress };
}

export function canQuoteRefill(owner: LeanOwner, session: QuoteSession, row: ReleasedCard) {
  return allowed(owner, session) && !!selection(row);
}

export function quoteWarning(draft: boolean, typed: boolean) {
  const warnings: UiKey[] = [];
  if (draft)
    warnings.push(
      'You have an unsaved quote. Existing suppliers and parts stay in place. If this part is already there, check its quantity and unit.',
    );
  if (typed)
    warnings.push(
      'Your unsaved placement is still on the card. Only recorded placements reduce this quote quantity.',
    );
  return warnings;
}

export function checkOrderLine(line: KanbanSupply, unit: string, seen: Set<string>) {
  if (!line) throw new UiFailure(supplyChanged);
  const id = line.order_id + '/' + line.line_id;
  if (
    seen.has(id) ||
    !counter(line.order_id) ||
    !counter(line.revision) ||
    !canonicalUuid(line.line_id) ||
    typeof line.po_number !== 'string' ||
    !line.po_number.trim() ||
    !Number.isSafeInteger(line.line_number) ||
    line.line_number <= 0 ||
    typeof line.open_quantity !== 'string' ||
    !positive(line.open_quantity) ||
    typeof line.stock_unit !== 'string' ||
    line.stock_unit.toUpperCase() !== unit.toUpperCase() ||
    (line.linked_card != null &&
      (typeof line.linked_card !== 'string' || !leanId.test(line.linked_card)))
  )
    throw new UiFailure(supplyChanged);
  seen.add(id);
}

export function summarizeLine(
  line: KanbanSupply,
  remaining: string,
  unit: string,
  cardId: string,
): QuoteNotice {
  if (line.linked_card && line.linked_card !== cardId)
    return {
      assignedTo: line.linked_card,
      order: line.po_number,
      line: line.line_number,
      quantity: line.open_quantity,
      unit: line.stock_unit,
    };
  const gap = orderGap(remaining, line.open_quantity);
  if (gap === null) throw new UiFailure(supplyChanged);
  const values = {
    order: line.po_number,
    line: line.line_number,
    quantity: line.open_quantity,
    stock: line.stock_unit,
  };
  return gap === '0'
    ? {
        label:
          'PO {order} · line {line} · {quantity} {stock} open · may cover this refill by quantity.',
        values,
      }
    : {
        label:
          'PO {order} · line {line} · {quantity} {stock} open · {gap} {unit} short on this line.',
        values: { ...values, gap, unit },
      };
}

// Compare each issued balance independently. A purchase line never reduces
// the stock requirement and a second card cannot use this card's linked line.
async function coverage(
  owner: LeanOwner,
  row: ReleasedCard,
  remaining: string,
  signal: AbortSignal,
) {
  const { card, refill } = row;
  const lines: KanbanSupply[] = [];
  const seen = new Set<string>();
  let offset: number | null = 0;
  // On a very long list show a review warning instead of assuming no coverage.
  for (let page = 0; page < 8 && offset !== null; page++) {
    const result: Awaited<ReturnType<typeof kanban.desk>> = await kanban.desk(
      owner,
      { view: 'supply', card_id: card.card_id, version: row.version, offset },
      signal,
    );
    if (!Array.isArray(result.supply) || !result.access?.policy) throw new UiFailure(supplyChanged);
    for (const line of result.supply) {
      checkOrderLine(line, card.stock_unit, seen);
      if (!line.linked_card || line.linked_card === card.card_id) lines.push(line);
    }
    if (
      result.next_offset !== null &&
      (!Number.isSafeInteger(result.next_offset) || result.next_offset <= offset)
    )
      throw new UiFailure(supplyChanged);
    offset = result.next_offset;
  }
  const warnings: QuoteNotice[] = [];
  const saved = refill?.line;
  if (
    saved &&
    !lines.some(
      (line) =>
        line.order_id === saved.order_id &&
        line.line_id === saved.line_id &&
        line.linked_card === card.card_id,
    )
  )
    warnings.push(
      'The saved order line was missing from the open balances checked. Review receipts and deliveries.',
    );
  else if (!saved && refill?.state === 'reordered')
    warnings.push(
      'Supply is already marked as arranged. Check the existing order and any incoming stock first.',
    );
  lines.sort(
    (a, b) =>
      Number(!!b.linked_card) - Number(!!a.linked_card) ||
      Number(orderGap(remaining, b.open_quantity) === '0') -
        Number(orderGap(remaining, a.open_quantity) === '0'),
  );
  for (const line of lines.slice(0, 3))
    warnings.push(summarizeLine(line, remaining, card.stock_unit, card.card_id));
  if (lines.length > 3 || offset !== null)
    warnings.push('More orders need review. Choose Check open orders to see other matches.');
  return {
    warnings,
    version: lines.map(({ order_id, line_id, revision, open_quantity, linked_card }) => [
      order_id,
      line_id,
      revision,
      open_quantity,
      linked_card,
    ]),
  };
}

export async function checkKanbanQuote(
  owner: LeanOwner,
  session: QuoteSession,
  row: ReleasedCard,
  signal: AbortSignal,
  verifyCard?: (latest: ReleasedCard) => void,
): Promise<CheckedQuote> {
  const expected = selection(row);
  if (!expected) throw new UiFailure(changed);
  function verify() {
    signal.throwIfAborted();
    if (!allowed(owner, session))
      throw new UiFailure('Your Purchasing or Kanban access changed. Check your permissions.');
  }
  async function current() {
    verify();
    const result = await kanban.cards(
      owner,
      { card_ids: [row.card.card_id], show: 'active', summary_only: true },
      signal,
    );
    const latest = result.items[0];
    if (
      result.items.length !== 1 ||
      !result.access?.policy ||
      !latest ||
      selection(latest)?.key !== expected?.key
    )
      throw new UiFailure(changed);
    verifyCard?.(latest);
    return latest;
  }
  verify();
  await session.refreshAccess();
  const fresh = await current();
  const {
    reference,
    progress: { placed, requested, remaining, unit },
  } = expected;
  const orders = await coverage(owner, fresh, remaining, signal);
  // A coworker may have filled either bin while Purchasing was loading.
  const { card } = await current();
  verify();
  // Bind the reviewed balances to canonical text. A language switch changes the presentation only.
  const warnings = orders.warnings.map((notice) => quoteNoticeText(notice));
  const planningHint = [
    'Kanban ' + reference,
    placed + ' of ' + requested + ' ' + unit + ' placed',
    remaining + ' ' + unit + ' still needed at selection',
    'Source on card ' + card.source,
    card.order_quantity && card.order_unit
      ? 'Full refill purchase ' + card.order_quantity + ' ' + card.order_unit
      : undefined,
    orders.warnings.length ? 'Check existing supply before requesting prices' : undefined,
  ]
    .filter(Boolean)
    .join(' · ');
  // A name on a card is not a supplier ID. The buyer chooses the recipients
  // in Supplier Quotes. Its editor strips planningHint before any save.
  return {
    seed: {
      part: card.part_number,
      description: card.description,
      quantity: remaining,
      unit,
      planningHint,
    },
    warnings,
    notices: orders.warnings,
    key: JSON.stringify([expected.key, orders.version, warnings]),
  };
}
