import { canonicalUuid, counter, sameContext } from '../lib/remoteProtocol';
import type { PurchaseOrder, ServiceContext } from './generated/types.gen';
import type { UnconfirmedPost } from './purchaseClient';
import { postingInProgress } from './purchasePosting';

export type BoardPostings = Record<string, UnconfirmedPost['attempt'] | 'verification'>;

// Once the service recognizes the send, retain its pending count without
// holding the command body or hiding the original Verify control.
export function trackPostingResult(previous: BoardPostings, order: PurchaseOrder): BoardPostings {
  if (postingInProgress(order) && !order.receipt_rejection)
    return { ...previous, [order.order_id]: 'verification' };
  if (!Object.hasOwn(previous, order.order_id)) return previous;
  const next = { ...previous };
  delete next[order.order_id];
  return next;
}

// The purchase board alone holds the command body for its exact read-back.
// A different posting on the same order must still be visible.
type Posting = { orderId: string; commandId: string };
const boards = new Set<{ context: ServiceContext; ids: Posting[] }>();

export function registerUnconfirmedOrders(context: ServiceContext, ids: Posting[]) {
  const board = {
    context,
    ids: ids
      .filter(({ orderId, commandId }) => counter(orderId) && canonicalUuid(commandId))
      .slice(0, 25),
  };
  boards.add(board);
  return () => {
    boards.delete(board);
  };
}

export function unconfirmedOrders(context: ServiceContext) {
  const all = [...boards]
    .filter((board) => sameContext(board.context, context))
    .flatMap((board) => board.ids);
  return [...new Map(all.map((item) => [item.orderId + ':' + item.commandId, item])).values()];
}
