import { createContext } from 'react';
export type OrderLink =
  | { orderId: string; revision?: string }
  | { queue: 'approval' | 'receiving' | 'follow_up' }
  | { partNumber: string }
  | { requestId: string }
  | { releaseOf: string }
  | { mrpPart: string };
export type PurchaseVisit = { link: OrderLink; request: number };
export const OrderNavigation = createContext<((link: OrderLink) => void) | null>(null);
