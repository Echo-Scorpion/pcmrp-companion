import Big from 'big.js';
import { counter, sameContext } from '../lib/remoteProtocol';
import { retainedWrite } from './buyerCommand';
import { observeReceipt, receiptMatch, receiptReference } from './savedReceipt';
import { matchesConfirmation } from './purchasePromises';
import { matchesImpact } from './purchaseImpactRules';
import { matchesTrace } from './purchaseTraceRules';
import { manualDraft } from './purchaseValidation';
import {
  currencyReview,
  declinedReceipt,
  paymentReview,
  limitMessages,
  postingInProgress,
  unconfirmedMessage,
} from './purchasePosting';
import {
  getPurchaseOrder,
  listPurchaseOrders,
  readBuyerReport,
  savePurchaseDraft,
  updatePurchaseOrder,
} from './client';
import type {
  BuyerReportQuery,
  BuyerReportResponse,
  PurchaseCommand,
  PurchaseDetailResponse,
  PurchaseListQuery,
  PurchaseListResponse,
  PurchaseOrder,
  ReplacementDelivery,
  PurchasePlanningReview,
  ReplacementMatches,
  SavePurchaseDraft,
  ServiceContext,
} from './generated/types.gen';

export type BuyerIdentity = { context: ServiceContext; onAccessLost: () => void };
export type DraftInput = Omit<SavePurchaseDraft, 'expected_context'>;
export type OrderAction = Pick<
  PurchaseCommand,
  | 'action'
  | 'reason'
  | 'receipt'
  | 'slip_quantity'
  | 'inspection_revision'
  | 'receipt_review'
  | 'extra_freight'
  | 'invoice'
  | 'debit_number'
  | 'credit'
  | 'response_quantity'
  | 'allocation'
  | 'confirmation'
  | 'planning_token'
  | 'substitute'
  | 'replacement_delivery'
>;
const headers = { 'X-PCMRP-Contract': 'companion-v1' } as const;
export { approvalMessage } from './purchasePosting';
export const sourceReview =
  "Check requested. Companion couldn't verify that pc/MRP data is current. Nothing was sent. When the check at the bottom of the window succeeds, review the order and try again.";
const messages: Record<string, string> = {
  ...limitMessages,
  approval_separation: 'Choose an approver who did not prepare or submit this proposal.',
  approval_route_pending:
    'This order has a substitute approver. Finish that review or withdraw the assignment before recording other activity.',
  approval_route_expired:
    'The substitute period expired. Review the current assignment with an independent approver.',
  approval_route_changed:
    'The assignment or approval authority changed. Refresh and check the current proposal.',
  source_unverified: sourceReview,
  changed_command:
    'This action conflicts with an earlier save. Reopen the purchase order before changing it.',
  stale_order: 'Someone changed this order. Refresh and review the latest revision.',
  planning_changed: 'Planning changed. Refresh the order and compare the current demand again.',
  planning_unmatched:
    'The latest pc/MRP capture does not match this issued PO, supplier, unit, date or open balance. Check the original order and refresh Inventory.',
  schedule_review: 'Check the open balance and confirm the remaining delivery dates first.',
  stale_quote: 'The supplier reply changed. Reopen the quote and use the latest price.',
  expired_quote: 'This supplier price expired. Request or record a current reply.',
  quote_already_ordered:
    'This part already has a purchase order from this RFQ or a competing request. Check Related orders before buying again.',
  mixed_currency: 'Choose one currency per purchase order.',
  blanket_closed: 'The agreement is closed. Reopen it before creating a release.',
  incomplete_blanket: 'Enter a contract reference and a current or future final release date.',
  outside_blanket:
    'Use the approved supplier, quoted items, units, terms and date range from the agreement.',
  blanket_limit:
    'A requested quantity exceeds the available agreement balance. Refresh to review pending releases.',
  pending_releases: 'Finish or cancel pending releases before closing the agreement.',
  use_blanket_release: 'Start a new release from the agreement.',
  blanket_expired: 'The agreement expired. Approve a new agreement for future releases.',
  duplicate_blanket: 'This supplier already has an agreement with this reference.',
  below_supplier_minimum: 'One or more quantities fall below the quoted order minimum.',
  review_freight: 'Confirm the shipping charge for the selected quantities before submitting.',
  received_freight: 'Keep the original PO freight. Review a new charge on the next receipt.',
  shipment_freight_changed:
    'Check the amount and the packing slip. Only one freight charge can apply per delivery.',
  invoice_receivers:
    'Check the invoice reference and receivers. A receiver can appear on only one invoice.',
  unverified_freight:
    'The saved receivers could not be matched to pc/MRP. Check the PO and receiver history before continuing.',
  unsupported_lot_charge:
    'pc/MRP cannot post a separate setup charge. Ask for a revised quote with the charge included in the unit price.',
  changed_supplier: 'The supplier identity changed. Start a new order from the correct reply.',
  manual_supplier: manualDraft,
  supplier_unavailable:
    'The current pc/MRP supplier link is missing, changed or inactive. Check each part under Inventory, then save the draft again.',
  supplier_units:
    'The quote and pc/MRP purchase units or pack quantities differ. Review the reply and save the corrected draft.',
  whole_packs_required: 'Enter a whole number of packs.',
  invalid_order_quantity:
    'Check purchase and stock quantities. Drafts allow six decimal places. pc/MRP requires fewer than 10 million units with at most three decimal places.',
  invalid_order_unit:
    'Check the quoted stock unit and conversion. pc/MRP needs an exact stock-unit cost with at most six decimal places before and after discount.',
  incomplete_order:
    'Add payment terms, a delivery address and a date for each line before submitting.',
  invalid_order_transition: 'This order changed state. Reopen it before continuing.',
  delivery_unavailable:
    'This pc/MRP action is unavailable. The saved proposal is still in Companion.',
  invalid_receipt: 'Check the selected part, receiving date and area.',
  inspection_decision: 'Check the approved lot, remaining decision quantities and latest count.',
  invalid_receipt_review: 'Check the Receiver and its latest review before continuing.',
  label_recount: 'Recount the boxes before saving a replacement label set.',
  invalid_label_set: 'Check each box against the current Stores and Hold totals for this Receiver.',
  invalid_pickup: 'Check the carrier reference, pickup date and quantity still awaiting proof.',
  invalid_packing_slip: 'Packing slip must use up to 20 printable Windows-1252 characters.',
  invalid_payment_terms: 'Payment terms must use up to 20 printable Windows-1252 characters.',
  unsupported_order_currency: currencyReview,
  unsupported_payment_terms: paymentReview,
  invalid_order_reference: 'Reference must use up to 128 printable Windows-1252 characters.',
  invalid_ship_to: 'Ship to must use up to 254 printable Windows-1252 characters.',
  invalid_related_document:
    'Related SO or contract must use up to 21 printable Windows-1252 characters.',
  invalid_supplier_instructions:
    'Supplier instructions must use printable Windows-1252 characters.',
  invalid_native_reason: 'Reason must use printable Windows-1252 characters.',
  invalid_order_supplier:
    'Check the supplier ID and name. pc/MRP allows 9 and 41 Windows-1252 characters respectively.',
  invalid_order_part: 'Part number must use up to 31 printable Windows-1252 characters.',
  invalid_order_description:
    'Part description must use up to 90 printable Windows-1252 characters.',
  invalid_native_unit:
    'Stock and purchase units must use up to 6 printable Windows-1252 characters each.',
  duplicate_receipt: 'This packing slip is already recorded for that line. Check receipt history.',
  over_receipt: 'Receive only the open quantity on this line.',
  invalid_inspection: 'Check the receiver, inspection date and remaining quantity on hold.',
  invalid_correction:
    'Only the latest untouched inspection receipt can be corrected. Subtract less than the full amount.',
  invalid_receipt_unit:
    'Use a quantity that fits three decimal places in both stock and purchase units.',
  change_reason_required: 'Describe why this issued order needs to change.',
  pending_inspection: 'Finish inspection before revising or cancelling this order.',
  invalid_return: 'Open the recorded return and check the debit number and returned item.',
  invalid_confirmation:
    'Check the acknowledgment date, delivery dates and parts on the issued order.',
  unchanged_confirmation:
    'This supplier confirmation is already saved. Change a date, quantity or reference to update it.',
  invalid_split_quantity:
    'The promised quantities must add up to the open stock for each part. Refresh the order and review the balance.',
  split_promise_required:
    'This confirmation includes split deliveries. Open the order in a version that supports them before updating it.',
  replacement_agreed: 'A no-charge replacement is already recorded for this debit.',
  replacement_already_linked:
    'This delivery already covers a return. Check the linked Receiver before continuing.',
  invalid_replacement_delivery:
    'Check the PO, Receiver and packing slip. The verified zero-price line must match the supplier, part, stock unit and agreement reference.',
  replacement_on_hold:
    'Finish inspection on the replacement Receiver before linking it to this return.',
  excess_replacement:
    'The accepted quantity exceeds the replacement balance. Check the Receiver and any earlier links.',
  replacement_active:
    'Check the paid replacement. An active order or an earlier paid receipt blocks another replacement for this debit.',
  credit_resolved: 'A supplier response is already recorded. Refresh to see it.',
  duplicate_response:
    'That reference already covers a portion of this debit. Check the earlier reply.',
  invalid_response_quantity: 'Enter only the quantity that still needs a supplier response.',
  changed_allocation:
    'The available delivery changed. Check the Receiver again before assigning units.',
  invalid_amendment: 'Keep the units and part numbers of lines already received.',
};
type ResponseValue = PurchaseDetailResponse | PurchaseListResponse | BuyerReportResponse;
type Transport<T> = { data?: T; error?: { error?: string }; response?: Response };
function checkBuyer(reply: Transport<ResponseValue>, buyer: BuyerIdentity) {
  const { data, response } = reply;
  if (
    response?.status === 401 ||
    response?.status === 403 ||
    (data && !sameContext(data.context, buyer.context))
  ) {
    buyer.onAccessLost();
    throw new Error('Your Purchasing access changed. Check your permissions before continuing.');
  }
}

function checked<T extends ResponseValue>(
  reply: Transport<T>,
  buyer: BuyerIdentity,
  signal: AbortSignal,
  write = false,
): T {
  signal.throwIfAborted();
  const { data, response, error } = reply;
  checkBuyer(reply, buyer);
  if (response?.status === 404 || response?.status === 426)
    throw new Error(
      'The shared service could not find this order or does not support purchasing yet.',
    );
  if (response?.status === 409)
    throw new Error(
      messages[error?.error ?? ''] ?? 'The order changed. Reopen it before continuing.',
    );
  if (response?.status === 400 || response?.status === 422)
    throw new Error('Check quantities, addresses, dates and required fields, then try again.');
  if (response?.status !== 200 || data?.contract !== 'companion-v1')
    throw new Error(
      write
        ? 'The save could not be confirmed. Try again with the same details.'
        : 'Purchasing could not be loaded. Try Refresh.',
    );
  return data;
}

export async function purchaseList(
  buyer: BuyerIdentity,
  body: PurchaseListQuery,
  signal: AbortSignal,
) {
  return checked<PurchaseListResponse>(
    await listPurchaseOrders({ headers, body, signal }),
    buyer,
    signal,
  );
}
export async function buyerReport(
  buyer: BuyerIdentity,
  body: BuyerReportQuery,
  signal: AbortSignal,
) {
  return checked<BuyerReportResponse>(
    await readBuyerReport({ headers, body, signal }),
    buyer,
    signal,
  );
}
export async function purchaseDetail(
  buyer: BuyerIdentity,
  id: string,
  signal: AbortSignal,
  revision?: string,
) {
  const reply = await getPurchaseOrder({ headers, body: { order_id: id, revision }, signal });
  const record = checked<PurchaseDetailResponse>(reply, buyer, signal);
  if (record.order.order_id !== id || (revision && record.order.revision !== revision))
    throw new Error('The service returned another order. Refresh before continuing.');
  return record;
}

export async function purchaseTrace(
  buyer: BuyerIdentity,
  order: PurchaseOrder,
  signal: AbortSignal,
  after?: string,
) {
  const reply = await getPurchaseOrder({
    headers,
    body: { order_id: order.order_id, trace: { through: order.revision, after } },
    signal,
  });
  const record = checked<PurchaseDetailResponse>(reply, buyer, signal);
  if (
    record.supports_trace !== true ||
    record.order?.order_id !== order.order_id ||
    record.order.revision !== order.revision ||
    record.order.issued_revision !== order.issued_revision ||
    record.order.po_number !== order.po_number ||
    !record.trace ||
    !matchesTrace(order, record.trace, after)
  )
    throw new Error('Refresh the selected order before tracing its history.');
  return record.trace;
}

export async function approvalChoices(
  buyer: BuyerIdentity,
  order: PurchaseOrder,
  signal: AbortSignal,
) {
  const reply = await getPurchaseOrder({
    headers,
    body: { order_id: order.order_id, approvers_for: order.revision },
    signal,
  });
  const record = checked<PurchaseDetailResponse>(reply, buyer, signal);
  const choices = record.approval_choices;
  if (
    record.supports_approval_routes !== true ||
    record.order?.order_id !== order.order_id ||
    record.order.revision !== order.revision ||
    record.order.status !== 'submitted' ||
    !choices ||
    !/^\d{4}-\d{2}-\d{2}$/.test(choices.today) ||
    !Array.isArray(choices.people) ||
    (choices.people.length > 0
      ? choices.unavailable !== null
      : !choices.unavailable ||
        !['authority', 'segregation', 'none'].includes(choices.unavailable)) ||
    choices.people.some(
      (person) =>
        !person?.name?.trim() || /^S-1-/i.test(person.name) || !/^[a-f0-9]{64}$/.test(person.key),
    ) ||
    new Set(choices.people.map((person) => person.key)).size !== choices.people.length ||
    new Set(choices.people.map((person) => person.name.trim().toLowerCase())).size !==
      choices.people.length
  )
    throw new Error('Refresh the current proposal before choosing a substitute.');
  return choices;
}

export async function purchasePlanning(
  buyer: BuyerIdentity,
  order: PurchaseOrder,
  kind: PurchasePlanningReview['kind'],
  signal: AbortSignal,
) {
  const body = { order_id: order.order_id, review_revision: order.revision, review: kind };
  const reply = await getPurchaseOrder({ headers, body, signal });
  const record = checked<PurchaseDetailResponse>(reply, buyer, signal);
  const review = record.planning_review;
  if (
    record.supports_planning_review !== true ||
    record.order?.order_id !== order.order_id ||
    record.order.revision !== order.revision ||
    record.order.issued_revision !== order.issued_revision ||
    record.order.po_number !== order.po_number ||
    review?.kind !== kind ||
    !/^[a-f0-9]{64}$/.test(review.token) ||
    !/^[a-f0-9]{64}$/.test(review.generation_id) ||
    typeof review.source_current !== 'boolean' ||
    !matchesImpact(order, review)
  )
    throw new Error('Refresh this order before reviewing its effect on Planning.');
  return review;
}

export async function replacementMatches(
  buyer: BuyerIdentity,
  order: Pick<PurchaseOrder, 'order_id' | 'revision'>,
  debitNumber: string,
  signal: AbortSignal,
  allocation?: { reference: string; delivery?: ReplacementDelivery },
): Promise<ReplacementMatches | 'stale' | undefined> {
  const reply = await getPurchaseOrder({
    headers,
    body: {
      order_id: order.order_id,
      replacement_lookup: {
        expected_context: buyer.context,
        expected_revision: order.revision,
        debit_number: debitNumber,
        ...(allocation && {
          allocation_reference: allocation.reference,
          delivery: allocation.delivery,
        }),
      },
    },
    signal,
  });
  signal.throwIfAborted();
  // Older workers reject the optional field or omit the results.
  if (reply.response?.status === 400 || reply.response?.status === 422) return undefined;
  if (reply.response?.status === 409) {
    if (reply.error?.error === 'context_changed') buyer.onAccessLost();
    return 'stale';
  }
  const record = checked<PurchaseDetailResponse>(reply, buyer, signal);
  const matches = record.replacement_matches;
  if (
    record.order.order_id !== order.order_id ||
    record.order.revision !== order.revision ||
    (matches &&
      (matches.debit_number !== debitNumber ||
        (matches.allocation_reference ?? undefined) !== allocation?.reference))
  )
    return 'stale';
  return matches ?? undefined;
}

// A repeated award may be an earlier draft edited by a coworker. Reopen it
// only when supplier, quote, part and retained reply revisions still match.
async function draftForAward(buyer: BuyerIdentity, input: DraftInput, signal: AbortSignal) {
  const { supplier_id, lines } = input;
  const request_id = lines[0]?.request_id;
  if (
    !request_id ||
    input.split_award ||
    input.order_id ||
    input.copy_of ||
    lines.some((line) => line.request_id !== request_id)
  )
    return undefined;
  const found = await purchaseList(buyer, { supplier_id, request_id, queue: 'drafts' }, signal);
  const candidates = found.orders.filter(
    (order) =>
      order.status === 'draft' &&
      !order.po_number &&
      order.supplier_id === supplier_id &&
      lines.every((line) => order.parts.includes(line.part_number)),
  );
  if (candidates.length !== 1 || found.next_before_id) return undefined;
  const detail = await purchaseDetail(buyer, candidates[0].order_id, signal);
  const { order } = detail;
  const doc = order.document;
  if (
    order.status === 'draft' &&
    doc.supplier_id === supplier_id &&
    !doc.copy_of &&
    doc.change === 'issue_po' &&
    lines.every((line) =>
      doc.lines.some(
        (item) =>
          !item.split_award &&
          item.request_id === request_id &&
          item.part_number === line.part_number &&
          item.offer.revision === line.reply_revision,
      ),
    )
  )
    return detail;
  return undefined;
}

export async function saveOrder(buyer: BuyerIdentity, input: DraftInput, signal: AbortSignal) {
  const body = { ...input, expected_context: buyer.context };
  return retainedWrite(
    'purchase-save',
    buyer.context,
    body,
    async (id) => {
      const reply = await savePurchaseDraft({
        headers: { ...headers, 'X-PCMRP-Command-Id': id },
        body,
        signal,
      });
      if (
        reply.response?.status === 409 &&
        (reply as Transport<PurchaseDetailResponse>).error?.error === 'quote_already_ordered'
      ) {
        const existing = await draftForAward(buyer, input, signal);
        if (existing) return existing;
      }
      const result = checked<PurchaseDetailResponse>(reply, buyer, signal, true);
      if (
        (input.order_id && result.order.order_id !== input.order_id) ||
        (input.split_award &&
          (!result.split_order_id ||
            result.split_order_id === result.order.order_id ||
            !result.order.document.lines[0]?.split_award)) ||
        result.order.document.supplier_id !== input.supplier_id
      )
        throw new Error('A different order was returned. Reopen the saved draft.');
      return result;
    },
    signal,
  );
}
export async function submitSavedDraft(
  buyer: BuyerIdentity,
  draft: DraftInput,
  saved: PurchaseOrder,
  signal: AbortSignal,
) {
  // A replay returns the latest order. Only the revision created by this save was reviewed.
  if (
    !draft.expected_revision ||
    saved.order_id !== draft.order_id ||
    saved.revision !== String(BigInt(draft.expected_revision) + 1n)
  )
    throw new Error(
      'This draft changed after your save. Review the latest version before submitting it for approval.',
    );
  return actOnOrder(buyer, saved, { action: 'submit' }, signal);
}

export async function actOnOrder(
  buyer: BuyerIdentity,
  order: PurchaseOrder,
  input: OrderAction,
  signal: AbortSignal,
) {
  const posting = !!input.receipt || ['issue', 'approve_issue', 'verify'].includes(input.action);
  const route = order.approval_route;
  const assigned =
    route?.assigned_to_me && ['approve', 'approve_issue', 'return'].includes(input.action);
  if (assigned && route.expired) throw new Error(messages.approval_route_expired);
  if (assigned && route.revision !== order.revision)
    throw new Error(messages.approval_route_changed);
  const body = {
    ...input,
    ...(assigned && { acting_for: route.revision }),
    expected_context: buyer.context,
    order_id: order.order_id,
    expected_revision: order.revision,
  };
  return retainedWrite(
    'purchase-action',
    buyer.context,
    body,
    async (id) => {
      const attempt = { order, input, commandId: id };
      signal.throwIfAborted();
      // The window can disappear after the service commits but before the
      // first response. Retain only this employee's lookup key before I/O.
      observeReceipt(buyer.context, attempt, 'started');
      const reply = await updatePurchaseOrder({
        headers: { ...headers, 'X-PCMRP-Command-Id': id },
        body,
        signal,
      }).catch((error) => {
        if (!posting || signal.aborted) throw error;
        return undefined;
      });
      signal.throwIfAborted();
      if (posting && reply) checkBuyer(reply, buyer);
      if (
        !reply ||
        (posting &&
          (!reply.response ||
            ![200, 400, 401, 403, 404, 409, 422, 426].includes(reply.response.status) ||
            (reply.response.status === 200 &&
              (reply.data?.contract !== 'companion-v1' ||
                !reply.data.order ||
                !advancedOrder(order, reply.data.order)))))
      )
        return checkPostingResult(buyer, attempt, signal);
      const code = reply.error?.error;
      if (
        (reply.response?.status === 409 &&
          code &&
          code !== 'changed_command' &&
          Object.hasOwn(messages, code)) ||
        ((reply.response?.status === 400 || reply.response?.status === 422) && code === 'invalid')
      )
        observeReceipt(buyer.context, attempt, 'settled');
      const result = checked<PurchaseDetailResponse>(reply, buyer, signal, true);
      const related =
        input.action === 'replace' || input.action === 'redraft_replacement'
          ? result.order.document.copy_of === order.order_id &&
            result.order.document.replacement_for?.debit_number === input.debit_number
          : result.order.order_id === order.order_id;
      if (!related) throw new Error('Reopen this order to confirm the latest action.');
      if (input.action === 'route_approval' || input.action === 'withdraw_approval_route') {
        const updated = result.order;
        if (
          !advancedOrder(order, updated) ||
          updated.status !== 'submitted' ||
          updated.history[0]?.action !== input.action ||
          (input.action === 'withdraw_approval_route'
            ? !!updated.approval_route
            : !updated.approval_route ||
              updated.approval_route.revision !== updated.revision ||
              updated.approval_route.through !== input.substitute?.through)
        )
          throw new Error('Refresh to confirm the current approval assignment.');
      }
      if (input.action === 'accept_schedule' || input.action === 'withdraw_schedule') {
        const saved = result.order;
        if (
          !advancedOrder(order, saved) ||
          saved.issued_revision !== order.issued_revision ||
          saved.history[0]?.action !== input.action ||
          (input.action === 'withdraw_schedule'
            ? !!saved.accepted_schedule
            : !saved.accepted_schedule ||
              saved.accepted_schedule.proposal_revision !== order.proposal_revision ||
              saved.accepted_schedule.decision_revision !== saved.revision)
        )
          throw new Error('Refresh the order to confirm which dates were accepted for Planning.');
      }
      if (input.receipt && !checkReceiptReply(attempt, result, true))
        return checkPostingResult(buyer, attempt, signal);
      if (input.confirmation && !matchesConfirmation(order, input.confirmation, result))
        throw new Error(
          input.confirmation.split_promises
            ? 'The service could not confirm the split deliveries. Refresh the order and review the latest confirmation.'
            : 'The order or its confirmation changed. Refresh the order and review the latest confirmation.',
        );
      return result;
    },
    signal,
  );
}

// A missing reply says nothing about the committed journal. Keep the original
// attempt available for a read only, including after a local navigation.
type PostAttempt = { order: PurchaseOrder; input: OrderAction; commandId: string };
export class UnconfirmedPost extends Error {
  readonly attempt: PostAttempt;

  constructor(attempt: PostAttempt) {
    super(unconfirmedMessage(attempt.order, attempt.input.action));
    this.attempt = attempt;
  }
}

function advancedOrder(before: PurchaseOrder, after: PurchaseOrder) {
  return (
    before.order_id === after.order_id &&
    (before.po_number === after.po_number ||
      (!before.po_number && !!after.po_number && /^[0-9]{6}$/u.test(after.po_number))) &&
    counter(after.revision) &&
    BigInt(after.revision) > BigInt(before.revision)
  );
}

function immediateMovement({ order, input }: PostAttempt, current: PurchaseOrder) {
  // The ordinary POST response omits command IDs. A replay can return a
  // later order, so accept only the original, immediately appended movement.
  const last = current.receipts.at(-1);
  const [latest, sending] = current.history;
  if (
    !last ||
    last.command_id != null ||
    current.receipts.length !== order.receipts.length + 1 ||
    current.issued_revision !== order.issued_revision ||
    latest?.action !== input.action ||
    latest.revision !== current.revision ||
    latest.status !== current.status ||
    !['partial', 'open', 'received'].includes(current.status) ||
    (last.posted_revision != null && last.posted_revision !== current.revision)
  )
    return null;
  const distance = BigInt(current.revision) - BigInt(order.revision);
  if (distance === 1n) return last;
  return distance === 2n &&
    sending?.status === 'sending' &&
    sending.action === input.action &&
    sending.revision === String(BigInt(order.revision) + 1n)
    ? last
    : null;
}

function receiptOutcome(attempt: PostAttempt, result: PurchaseDetailResponse, direct: boolean) {
  const { order, input, commandId } = attempt;
  const current = result.order;
  const requested = input.receipt;
  if (
    !requested ||
    !order.po_number ||
    !advancedOrder(order, current) ||
    !Array.isArray(current.receipts) ||
    !Array.isArray(current.history)
  )
    return null;
  if (current.receipt_rejection != null) {
    const proof = receiptMatch(receiptReference(result.context, attempt), result);
    return proof && 'rejected' in proof ? 'settled' : null;
  }
  if (current.receipt_command_id != null && current.receipt_command_id !== commandId) return null;
  const matches = current.receipts.filter((entry) => entry.command_id === commandId);
  let movement;
  if (matches.length) {
    const [matched] = matches;
    if (
      matches.length !== 1 ||
      !counter(matched.posted_revision) ||
      BigInt(matched.posted_revision) <= BigInt(order.revision) ||
      BigInt(matched.posted_revision) > BigInt(current.revision) ||
      ((current.receipt_command_id === commandId || matched.posted_revision === current.revision) &&
        postingInProgress(current))
    )
      return null;
    movement = matched;
  } else {
    // Only a direct reply or the employee's exact claim can open verification.
    if (!direct && current.receipt_command_id !== commandId) return null;
    if (current.pending_operation)
      return current.pending_operation === input.action &&
        ['sending', 'uncertain'].includes(current.status)
        ? 'pending'
        : null;
    if (declinedReceipt(order, current, input.action)) return 'settled';
    movement = direct && immediateMovement(attempt, current);
    if (!movement) return null;
  }
  return matchesMovement(attempt, requested, movement) ? 'settled' : null;
}

function matchesMovement(
  { order, input }: PostAttempt,
  requested: NonNullable<OrderAction['receipt']>,
  entry: PurchaseOrder['receipts'][number],
) {
  const fee = input.extra_freight;
  const expectedCharge =
    input.action === 'receive_po'
      ? (fee?.reviewed_shipment_total ?? order.freight_summary?.remaining)
      : undefined;
  // Only the immediate stock movement can omit an optional zero charge.
  // A command lookup or an extra fee always needs the recorded amount.
  const chargeMatches =
    expectedCharge == null ||
    (entry.freight_charged != null
      ? Big(entry.freight_charged).eq(expectedCharge)
      : entry.command_id == null && !fee && Big(expectedCharge).eq(0));
  return (
    (fee
      ? entry.extra_freight != null && Big(entry.extra_freight).eq(fee.amount)
      : entry.extra_freight == null) &&
    chargeMatches &&
    entry.operation === input.action &&
    entry.line_id === requested.line_id &&
    entry.packing_slip === requested.packing_slip &&
    (entry.slip_quantity ?? null) === (input.slip_quantity ?? null) &&
    (entry.inspection_revision ?? null) === (input.inspection_revision ?? null) &&
    entry.received_date === requested.received_date &&
    (entry.area ?? 'Stores') === (requested.area ?? 'Stores') &&
    entry.reason === (input.reason ?? '') &&
    Big(entry.stock_quantity).eq(requested.stock_quantity) &&
    /^[0-9]{6}$/u.test(entry.receiver_number) &&
    (input.action === 'receive_po'
      ? !order.receipts.some((prior) => prior.receiver_number === entry.receiver_number)
      : entry.receiver_number === requested.receiver_number)
  );
}

function checkReceiptReply(attempt: PostAttempt, result: PurchaseDetailResponse, direct = false) {
  try {
    const outcome = receiptOutcome(attempt, result, direct);
    if (outcome === 'settled') observeReceipt(result.context, attempt, 'settled');
    return outcome !== null;
  } catch {
    // Malformed quantities or history require the original read-only check.
    return false;
  }
}

function samePendingCheck(attempt: PostAttempt, current: PurchaseOrder) {
  const before = attempt.order;
  // A verification can fail before the service records it. Restore the
  // original verification control. A posting itself must still advance.
  return (
    attempt.input.action === 'verify' &&
    before.order_id === current.order_id &&
    before.po_number === current.po_number &&
    before.revision === current.revision &&
    before.status === current.status &&
    !!before.pending_operation &&
    before.pending_operation === current.pending_operation &&
    ['sending', 'uncertain'].includes(current.status)
  );
}

export async function checkPostingResult(
  buyer: BuyerIdentity,
  attempt: PostAttempt,
  signal: AbortSignal,
) {
  try {
    const reply = await getPurchaseOrder({
      headers,
      body: {
        order_id: attempt.order.order_id,
        ...(attempt.input.receipt && { receipt_command_id: attempt.commandId }),
      },
      signal,
    });
    const current = checked<PurchaseDetailResponse>(reply, buyer, signal);
    // A newer revision supersedes the reviewed PO. Display the authoritative
    // status, whoever made the change. Never attribute a receipt to this
    // attempt without the employee's original command and exact stock effect.
    if (
      attempt.input.receipt
        ? checkReceiptReply(attempt, current)
        : advancedOrder(attempt.order, current.order) || samePendingCheck(attempt, current.order)
    )
      return current;
  } catch {
    signal.throwIfAborted();
  }
  throw new UnconfirmedPost(attempt);
}
