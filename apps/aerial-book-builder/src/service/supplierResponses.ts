import Big from 'big.js';
import { counter } from '../lib/remoteProtocol';
import type { AllocatedPortion, ReceiptEntry } from './generated/types.gen';
import { stockCount } from './receiptReviews';

type Agreement = { reference: string; quantity: string; due: string };

export function responseBreakdown(debit: ReceiptEntry) {
  if (!stockCount(debit.stock_quantity, true) || (debit.credit && debit.responses?.length))
    return null;
  const portions = debit.credit
    ? [{ ...debit.credit, stock_quantity: debit.stock_quantity }]
    : (debit.responses ?? []);
  const agreements: Agreement[] = [];
  let open = Big(debit.stock_quantity);
  const seen = new Set<string>();
  for (const item of portions) {
    const key = item.resolution + '/' + (item.reference ?? '').trim().toLowerCase();
    if (seen.has(key) || !item.reference?.trim() || !stockCount(item.stock_quantity, true))
      return null;
    seen.add(key);
    open = open.minus(item.stock_quantity);
    if (item.resolution === 'replacement_agreement') {
      agreements.push({
        reference: item.reference,
        quantity: item.stock_quantity,
        due: item.stock_quantity,
      });
    } else if (item.resolution !== 'credit_received') return null;
  }
  if (
    open.lt(0) ||
    (debit.responses?.length && debit.unanswered_quantity == null) ||
    (debit.unanswered_quantity != null &&
      (!stockCount(debit.unanswered_quantity) || !open.eq(debit.unanswered_quantity)))
  )
    return null;
  for (const link of debit.replacement_deliveries ?? []) {
    const reference = link.agreement_reference ?? debit.credit?.reference;
    const agreement = agreements.find((row) => row.reference === reference);
    if (
      !agreement ||
      !stockCount(link.stock_quantity, true) ||
      Big(link.stock_quantity).gt(agreement.due)
    )
      return null;
    agreement.due = Big(agreement.due).minus(link.stock_quantity).toFixed();
  }
  return { unanswered: open.toFixed(), agreements };
}

export function allocationKey(part: AllocatedPortion) {
  // Earlier services allowed a single link per agreement and did not return its revision.
  return JSON.stringify([
    part.order_id,
    part.allocation_revision ?? [part.debit_number, part.reference],
  ]);
}

export function allocationBalance(delivery: {
  accepted_quantity?: string | null;
  allocations?: AllocatedPortion[];
}) {
  const accepted = stockCount(delivery.accepted_quantity ?? '', true);
  if (!accepted) return null;
  const seen = new Set<string>();
  const revisioned = delivery.allocations?.some((part) => part.allocation_revision != null);
  let unassigned = Big(accepted);
  for (const part of delivery.allocations ?? []) {
    const key = allocationKey(part);
    if (
      (revisioned && !counter(part.allocation_revision)) ||
      !part.order_id ||
      !part.po_number ||
      !part.debit_number ||
      !part.reference.trim() ||
      seen.has(key) ||
      !stockCount(part.stock_quantity, true)
    )
      return null;
    seen.add(key);
    unassigned = unassigned.minus(part.stock_quantity);
  }
  return unassigned.lt(0) ? null : unassigned.toFixed();
}
