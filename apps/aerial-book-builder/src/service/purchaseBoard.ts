import { useEffect, useState } from 'react';
import { catalogSearchDelay } from './catalogSearchDelay';
import {
  purchaseList,
  type BuyerIdentity,
  type OrderAction,
  type DraftInput,
} from './purchaseClient';
import type {
  PurchaseDetailResponse,
  PurchaseListQuery,
  PurchaseListResponse,
} from './generated/types.gen';

export type OrderQueue = NonNullable<PurchaseListQuery['queue']>;
export type OrderScreen = OrderQueue | 'report';
export type PurchaseMode = 'service' | 'practice' | 'detached';
export type PurchaseEdit = { draft: DraftInput; submit?: boolean } | OrderAction;
export type OrderPanelProps = {
  initialHistoryRevision?: string;
  active: boolean;
  buyer: BuyerIdentity;
  record: PurchaseDetailResponse;
  prepare: boolean;
  approve: boolean;
  receive: boolean;
  purchaseMode?: PurchaseMode;
  receiptReview?: boolean;
  checkPosting?: () => void;
  postToCheck?: OrderAction;
  pending: boolean;
  dirty: boolean;
  problem: string;
  edit: (event: PurchaseEdit) => Promise<boolean>;
  open: (id: string) => void;
  releases: (agreement: string) => void;
  resetProblem: () => void;
  onDirty: (dirty: boolean) => void;
};

export function problemText(error: unknown) {
  return error instanceof Error
    ? error.message
    : 'The service did not confirm this action. Refresh before continuing.';
}

export function useBuyerFilter(search: string) {
  const [value, setValue] = useState(search.trim());
  useEffect(() => {
    if (value === search.trim()) return;
    const next = search.trim();
    const timer = setTimeout(() => setValue(next), catalogSearchDelay(next));
    return () => clearTimeout(timer);
  }, [search, value]);
  return value;
}

export function useOrderList(
  buyer: BuyerIdentity,
  query: PurchaseListQuery,
  active: boolean,
  epoch: number,
) {
  const [page, setPage] = useState<PurchaseListResponse>();
  const [problem, setProblem] = useState('');
  const [last, setLast] = useState('');
  const key = JSON.stringify([query, epoch]);
  const busy = key !== last;
  useEffect(() => {
    if (!active) return;
    const ctl = new AbortController();
    void purchaseList(buyer, query, ctl.signal)
      .then((reply) => {
        if (ctl.signal.aborted) return;
        setPage((old) => {
          if (!query.before_id || !old) return reply;
          const earlier = new Set(old.orders.map((row) => row.order_id));
          return {
            ...reply,
            orders: [...old.orders, ...reply.orders.filter((item) => !earlier.has(item.order_id))],
          };
        });
        setProblem('');
        setLast(key);
      })
      .catch((error) => {
        if (ctl.signal.aborted) return;
        setProblem(problemText(error));
        setLast(key);
      });
    return () => ctl.abort();
  }, [active, buyer, query, key]);
  return { page, busy, problem };
}
