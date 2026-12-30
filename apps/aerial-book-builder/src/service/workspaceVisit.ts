import { createContext, useContext, useLayoutEffect, type RefObject } from 'react';
import type { CompanyLink } from './companyLinks';
import type { PurchaseVisit } from './purchaseNavigation';
import type { PrintReference } from './printFollowUp';
import type { SupplierQuoteSeed } from './supplierQuoteSeed';
import type { ServiceContext } from './generated/types.gen';

export type VisitSelection = { scope: string; selected: Map<string, string> };

// Bookmarks live only in this enrolled window. Domain rows and editable drafts are loaded by their owners.
export type WorkspaceVisit = {
  company?: CompanyLink;
  recovery?: {
    context: ServiceContext;
    workflow: 'books' | 'reports' | 'work-orders';
    jobId?: string;
    print?: PrintReference;
  };
  partEcnFocus?: { part?: string; proposalId?: string };
  proposalFocus?: { part: string; id: number; sourceRevision?: string };
  partRequest?: { part: string; request: number; warnings?: string[] };
  quoteSeed?: SupplierQuoteSeed;
  quoteRequest?: { id: string; request: number };
  bookSearch?: { number: string; request: number };
  ecnStage?: { stage: 'approved' | 'submitted'; request: number };
  board?: { page: 'mrp' | 'shortages'; types: string[]; request: number };
  purchase?: PurchaseVisit;
  selection?: VisitSelection;
  restoreSelection?: VisitSelection;
  scroll?: { key: string; top: number; left: number };
};
export const WorkspaceVisitContext = createContext<WorkspaceVisit | null>(null);

export function useVisitScroll(ref: RefObject<HTMLElement | null>, key: string, active: boolean) {
  const visit = useContext(WorkspaceVisitContext);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!visit || !active || !node) return;
    const bookmark = visit.scroll?.key === key ? visit.scroll : undefined;
    let restoring = !!bookmark;
    let frame = 0;
    const finish = () => {
      restoring = false;
      cancelAnimationFrame(frame);
    };
    const restore = () => {
      if (!bookmark || !restoring) return;
      node.scrollTop = bookmark.top;
      node.scrollLeft = bookmark.left;
    };
    if (bookmark) {
      restore();
      // A returning virtual table can briefly fit fewer rows until ResizeObserver
      // measures it. Keep the bookmark through that layout and yield to manual input.
      frame = requestAnimationFrame(() => {
        restore();
        frame = requestAnimationFrame(() => {
          restore();
          finish();
        });
      });
    }
    const remember = () => {
      if (!restoring && node.getClientRects().length)
        visit.scroll = { key, top: node.scrollTop, left: node.scrollLeft };
    };
    const inputs = ['wheel', 'pointerdown', 'keydown'];
    for (const event of inputs) node.addEventListener(event, finish, { passive: true });
    node.addEventListener('scroll', remember);
    return () => {
      finish();
      node.removeEventListener('scroll', remember);
      for (const event of inputs) node.removeEventListener(event, finish);
    };
  }, [visit, key, active, ref]);
}
