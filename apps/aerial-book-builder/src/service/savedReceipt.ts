import { canonicalUuid, counter, isContext, record, sameContext } from '../lib/remoteProtocol';
import type { ReceiptRejection, ServiceContext } from './generated/types.gen';
import type { UnconfirmedPost } from './purchaseClient';
import type { ReceiptStep } from './actionScope';

// Device reminders cannot reconstruct or send a purchase command. Do not
// persist prices, quantities, free text, slips or supplier information.
export type SavedReceipt = {
  context: ServiceContext;
  order: string;
  revision: string;
  command: string;
  action: ReceiptStep;
};
const prefix = (context: ServiceContext) =>
  'pcmrp-service:v1:' + context.instance_id + ':' + context.actor_sid + ':receipt-check:';
const key = (ref: SavedReceipt) => prefix(ref.context) + ref.order + ':' + ref.command;
const incomplete = new Set<string>();

function parse(raw: string, name: string, context: ServiceContext) {
  if (raw.length > 512) throw new Error('Invalid receipt reference');
  const ref: unknown = JSON.parse(raw);
  if (
    !record(ref) ||
    Object.keys(ref).sort().join() !== 'action,command,context,order,revision' ||
    !isContext(ref.context) ||
    !sameContext(ref.context, context) ||
    !counter(ref.order) ||
    !counter(ref.revision) ||
    !canonicalUuid(ref.command) ||
    !['receive_po', 'accept_receipt', 'reject_receipt', 'correct_receipt'].some(
      (action) => action === ref.action,
    ) ||
    key(ref as SavedReceipt) !== name
  )
    throw new Error('Invalid receipt reference');
  return ref as SavedReceipt;
}

export function savedReceipts(storage: Storage, context: ServiceContext) {
  if (storage.length > 1000) throw new Error('Too many records');
  const root = prefix(context);
  const refs: SavedReceipt[] = [];
  for (let i = 0; i < storage.length; i++) {
    const name = storage.key(i);
    if (!name?.startsWith(root)) continue;
    if (refs.length >= 24) throw new Error('Too many receipts');
    refs.push(parse(storage.getItem(name) ?? '', name, context));
  }
  return refs;
}

export function receiptReference(
  context: ServiceContext,
  { input, order, commandId }: UnconfirmedPost['attempt'],
): SavedReceipt {
  return {
    context,
    order: order.order_id,
    revision: order.revision,
    command: commandId,
    action: input.action as ReceiptStep,
  };
}

export function saveReference(
  storage: Storage,
  context: ServiceContext,
  attempt: UnconfirmedPost['attempt'],
) {
  if (!attempt.input.receipt) return;
  const ref = receiptReference(context, attempt);
  const name = key(ref);
  const value = JSON.stringify(ref);
  parse(value, name, context);
  const old = storage.getItem(name);
  if (old === value) return;
  if (old !== null || storage.length >= 960 || savedReceipts(storage, context).length >= 24)
    throw new Error('Receipt index unavailable');
  storage.setItem(name, value);
  if (storage.getItem(name) !== value) throw new Error('Receipt index unavailable');
}
export function removeReference(storage: Storage, ref: SavedReceipt) {
  const name = key(ref);
  if (storage.getItem(name) !== JSON.stringify(ref)) return false;
  storage.removeItem(name);
  return storage.getItem(name) === null;
}

export function observeReceipt(
  context: ServiceContext,
  attempt: UnconfirmedPost['attempt'],
  stage: 'started' | 'settled',
) {
  if (!attempt.input.receipt) return;
  try {
    if (stage === 'settled')
      removeReference(window.localStorage, receiptReference(context, attempt));
    else saveReference(window.localStorage, context, attempt);
  } catch {
    if (stage === 'started')
      throw new Error(
        'This device could not save a receipt reminder. Nothing was sent. Review Pending work or ask support to check device storage.',
      );
    // Index failures cannot turn an authoritative reply into a posting failure.
    incomplete.add(prefix(context));
  }
}

export const receiptIndexIncomplete = (context: ServiceContext) => incomplete.has(prefix(context));

export type ReceiptProof = { revision: string } & ({ receiver: string } | { rejected: true });
const refusals = {
  conflict: true,
  unavailable: true,
  above_approval_limit: true,
  approval_currency: true,
  approval_total_unknown: true,
} satisfies Record<ReceiptRejection['outcome'], true>;

// Only the employee's authenticated receipt_command_id lookup can attach
// this ID to a verified receipt or an explicit no-op. Absence proves neither.
export function receiptMatch(saved: SavedReceipt, value: unknown): ReceiptProof | null {
  if (
    !record(value) ||
    value.contract !== 'companion-v1' ||
    !isContext(value.context) ||
    !sameContext(value.context, saved.context) ||
    !record(value.order)
  )
    return null;
  const order = value.order;
  const pending =
    !!order.pending_operation || order.status === 'sending' || order.status === 'uncertain';
  if (
    order.order_id !== saved.order ||
    !counter(order.revision) ||
    !Array.isArray(order.receipts) ||
    (order.receipt_command_id != null && order.receipt_command_id !== saved.command) ||
    (order.receipt_command_id === saved.command && pending)
  )
    return null;
  const matches = order.receipts.filter(
    (item) => record(item) && item.command_id === saved.command,
  );
  const refusal = order.receipt_rejection;
  if (refusal != null) {
    if (
      !record(refusal) ||
      matches.length !== 0 ||
      refusal.command_id !== saved.command ||
      refusal.operation !== saved.action ||
      typeof refusal.outcome !== 'string' ||
      !Object.hasOwn(refusals, refusal.outcome) ||
      !counter(refusal.revision) ||
      BigInt(refusal.revision) !== BigInt(saved.revision) + 2n ||
      BigInt(refusal.revision) > BigInt(order.revision) ||
      (refusal.revision === order.revision &&
        (!!order.pending_operation || (order.status !== 'open' && order.status !== 'partial')))
    )
      return null;
    return { revision: refusal.revision, rejected: true };
  }
  const item: unknown = matches[0];
  if (
    matches.length !== 1 ||
    !record(item) ||
    item.operation !== saved.action ||
    typeof item.receiver_number !== 'string' ||
    !/^[0-9]{6}$/.test(item.receiver_number) ||
    !counter(item.posted_revision) ||
    (pending && item.posted_revision === order.revision) ||
    BigInt(item.posted_revision) <= BigInt(saved.revision) ||
    BigInt(item.posted_revision) > BigInt(order.revision)
  )
    return null;
  return { revision: item.posted_revision, receiver: item.receiver_number };
}
