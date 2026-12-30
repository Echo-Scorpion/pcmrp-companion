import Big from 'big.js';
import { sameContext } from '../lib/remoteProtocol';
import type {
  LotTrace,
  LotTraceQuery,
  LotTraceResponse,
  UsagePage,
  UnconfirmedIssue,
} from './generated/types.gen';

export const gapReason: Record<UnconfirmedIssue['reason'], string> = {
  duplicate_identity: 'Duplicate issue or receipt identity',
  receipt_missing: 'No matching receipt link',
  receipt_not_accepted: 'Receipt held, reversed or rejected',
  lot_mismatch: 'Missing or different issue lot',
  unit_mismatch: 'Stock units differ',
  issue_reversed: 'Reversed issue',
  excess_quantity: 'Total issues exceed the receipt',
};

export function lotInputProblem(value: string) {
  if (!value) return 'Enter a lot number.';
  if (value !== value.trim()) return 'Remove the spaces at the start or end of the lot number.';
  if (value.length > 512 || Array.from(value).length > 256)
    return 'A lot number can have up to 256 characters. Check the full number on the receipt.';
  if (/[\p{Cc}\p{Cs}]/u.test(value))
    return 'Use one lot number with no line breaks or control characters.';
  return undefined;
}

const key = (value: unknown): value is string =>
  typeof value === 'string' && !lotInputProblem(value);
const quantity = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^(0|[1-9][0-9]{0,11})(\.[0-9]{1,6})?$/.test(value) &&
  Big(value).gt(0);

export function validLotReply(reply: LotTraceResponse, query: LotTraceQuery) {
  if (
    reply?.contract !== 'companion-v1' ||
    !sameContext(reply.context, query.expected_context) ||
    reply.generation_id !== query.generation_id ||
    reply.policy_revision !== query.policy_revision ||
    reply.part_number !== query.part_number ||
    !key(query.lot) ||
    reply.lot !== query.lot
  )
    return false;
  const facts = reply.trace;
  if (facts === null) return true;
  if (
    !facts ||
    !key(facts.source_reference) ||
    !Array.isArray(facts.receipts) ||
    facts.receipts.length > 250 ||
    !Array.isArray(facts.confirmed) ||
    !Array.isArray(facts.gaps) ||
    facts.confirmed.length + facts.gaps.length > 500 ||
    !facts.gaps.every((gap) => gap && key(gap.issue_id) && Object.hasOwn(gapReason, gap.reason))
  )
    return false;
  const receipts = new Map<string, LotTrace['receipts'][number]>();
  const ids = new Set(facts.gaps.map((row) => row.issue_id));
  const ambiguous = new Set<string>();
  const lines = new Map<string, string>();
  for (const row of facts.receipts) {
    if (
      !row ||
      ![row.receiver, row.po_number, row.item_number, row.receipt_id, row.unit].every(key) ||
      !quantity(row.quantity) ||
      row.lot !== query.lot ||
      row.part_number !== query.part_number ||
      !['accepted', 'held', 'reversed', 'rejected'].includes(row.state)
    )
      return false;
    const line = JSON.stringify([row.receiver, row.po_number, row.item_number]);
    const earlier = lines.get(line);
    if (earlier) {
      ambiguous.add(earlier);
      ambiguous.add(row.receipt_id);
    }
    if (receipts.has(row.receipt_id)) ambiguous.add(row.receipt_id);
    receipts.set(row.receipt_id, row);
    lines.set(line, row.receipt_id);
  }
  const totals = new Map<string, Big>();
  for (const row of facts.confirmed) {
    if (
      !row ||
      !key(row.receipt_id) ||
      ![row.issue_id, row.job, row.parent].every(key) ||
      row.lot !== query.lot ||
      row.part_number !== query.part_number ||
      row.state !== 'issued' ||
      !quantity(row.quantity) ||
      ids.has(row.issue_id) ||
      ambiguous.has(row.receipt_id)
    )
      return false;
    const receipt = receipts.get(row.receipt_id);
    if (!receipt || receipt.state !== 'accepted' || row.unit !== receipt.unit) return false;
    ids.add(row.issue_id);
    const total = (totals.get(row.receipt_id) ?? Big(0)).plus(row.quantity);
    if (total.gt(receipt.quantity)) return false;
    totals.set(row.receipt_id, total);
  }
  return true;
}

export function otherParents(trace: LotTrace | null, usage: UsagePage) {
  const linked = new Set(trace?.confirmed.map((row) => row.parent.trim().toUpperCase()));
  return usage.items.filter((row) => !linked.has(row.part_number.trim().toUpperCase()));
}
