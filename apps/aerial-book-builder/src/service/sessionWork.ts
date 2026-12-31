import { createContext, useContext, useEffect, useState, useSyncExternalStore } from 'react';

import { systemLabels } from './workspacePages';

export const workLabels = {
  ...systemLabels,
  systems: 'Systems',
  tags: 'Tags',
  'document-types': 'Document types',
  workstations: 'Workstations',
  types: 'Part types',
  printing: 'Printing',
  navigation: 'Navigation',
  users: 'Users',
  suggestions: 'Suggestion review',
  suggestion: 'Suggestion',
  inventory: 'Inventory',
  books: 'Book Builder',
  reports: 'Production Reports',
  'work-orders': 'Work Orders',
  'bom-editor': 'BOM Editor',
  parts: 'Parts',
  ecns: 'ECNs',
  quotes: 'Supplier Quotes',
  'purchase-orders': 'Purchase orders',
} as const;

export type WorkArea = keyof typeof workLabels;
type State = 'draft' | 'pending' | 'shared';
type Marker = { area: WorkArea; state: State; count: number };

/** One verified sign-in in one window. Never retain form values, record identifiers or callbacks into editors. */
export class SessionWork {
  private markers: readonly Marker[] = [];
  private listeners = new Set<() => void>();
  snapshot = () => this.markers;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private update(markers: readonly Marker[]) {
    this.markers = markers;
    for (const listener of this.listeners) listener();
  }
  track(area: WorkArea, state: 'draft' | 'pending', count = 1) {
    const item = { area, state, count };
    this.update([...this.markers, item]);
    return () => {
      if (this.markers.includes(item))
        this.update(this.markers.filter((marker) => marker !== item));
    };
  }
  confirm = (area: WorkArea) => {
    const previous = this.markers.find((item) => item.area === area && item.state === 'shared');
    this.update([
      ...this.markers.filter((item) => item !== previous),
      { area, state: 'shared', count: (previous?.count ?? 0) + 1 },
    ]);
  };
}

export function summarizeWork(items: readonly Marker[], state: State) {
  const areas = new Map<WorkArea, number>();
  for (const item of items) {
    if (item.state === state) areas.set(item.area, (areas.get(item.area) ?? 0) + item.count);
  }
  return [...areas].map(([area, count]) => ({ area, count }));
}

export const SessionWorkContext = createContext<SessionWork | null>(null);
const empty: readonly Marker[] = [];
const noWork = () => empty;
const noSubscription = () => () => {};

export function useWorkMarkers() {
  const work = useContext(SessionWorkContext);
  return useSyncExternalStore(work?.subscribe ?? noSubscription, work?.snapshot ?? noWork);
}

/** Register only a category and count. Unmounting the owning editor removes the marker. */
export function useSessionWork(area: WorkArea, state: 'draft' | 'pending' | null, count = 1) {
  const work = useContext(SessionWorkContext);
  useEffect(() => {
    if (work && state && count > 0) return work.track(area, state, count);
  }, [work, area, state, count]);
  return work?.confirm;
}

// Each authorized editor already uses random command IDs for exact retries.
// Keep the IDs in its own lifetime. Only an integer goes to the session summary.
export class ReceiptCounts {
  private readonly waiting = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private readonly confirm: () => void;
  constructor(confirm: () => void) {
    this.confirm = confirm;
  }
  snapshot = () => this.waiting.size;
  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => {
      this.listeners.delete(notify);
    };
  };
  private publish() {
    for (const listener of this.listeners) listener();
  }
  sent(id: string) {
    if (this.waiting.has(id)) return;
    this.waiting.add(id);
    this.publish();
  }
  responded(id: string, status: number | undefined) {
    // An explicit refusal settles this attempt. Disconnects, busy gateways
    // and 200s with unusable receipts stay open for an intentional retry.
    if ([400, 401, 403, 404, 409, 422, 426].includes(status ?? 0) && this.waiting.delete(id))
      this.publish();
  }
  verified(id: string) {
    if (!this.waiting.delete(id)) return;
    this.publish();
    this.confirm();
  }
  reset() {
    if (!this.waiting.size) return;
    this.waiting.clear();
    this.publish();
  }
}

export function useReceiptCounts(area: WorkArea) {
  const confirm = useWorkConfirmation();
  const [counts] = useState(() => new ReceiptCounts(() => confirm?.(area)));
  const waiting = useSyncExternalStore(counts.subscribe, counts.snapshot, counts.snapshot);
  useSessionWork(area, 'pending', waiting);
  return counts;
}

export function useWorkConfirmation() {
  return useContext(SessionWorkContext)?.confirm;
}
