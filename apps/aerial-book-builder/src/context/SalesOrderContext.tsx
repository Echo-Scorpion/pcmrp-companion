import { createContext, useContext, useCallback, useMemo, type ReactNode } from 'react';
import { useSession } from '../hooks/useSessionPersistence';

interface SalesOrderContextValue {
  /** Currently selected sales order numbers */
  selectedSalesOrders: string[];
  /** Update the shared SO selection */
  setSelectedSalesOrders: (soNos: string[]) => void;
  /** Resolved line item part numbers from selected SOs */
  selectedLineItems: string[];
  /** Update the resolved line items */
  setSelectedLineItems: (partNos: string[]) => void;
}

const SalesOrderContext = createContext<SalesOrderContextValue | null>(null);

/**
 * Access shared sales order selection from any component.
 * Selection is unified across Book Builder and Production Orders.
 */
export function useSalesOrderContext(): SalesOrderContextValue {
  const ctx = useContext(SalesOrderContext);
  if (!ctx) {
    throw new Error('useSalesOrderContext must be used within a SalesOrderProvider');
  }
  return ctx;
}

/**
 * Provider that bridges SO selection to session persistence.
 * Place inside SessionContext.Provider (in AppLayout), alongside AerialProvider.
 */
export function SalesOrderProvider({ children }: { children: ReactNode }) {
  const { session, update } = useSession();

  const setSelectedSalesOrders = useCallback(
    (soNos: string[]) => {
      update('selectedSalesOrders', soNos);
    },
    [update],
  );

  const setSelectedLineItems = useCallback(
    (partNos: string[]) => {
      update('selectedLineItems', partNos);
    },
    [update],
  );

  const value = useMemo(
    () => ({
      selectedSalesOrders: session.selectedSalesOrders,
      setSelectedSalesOrders,
      selectedLineItems: session.selectedLineItems,
      setSelectedLineItems,
    }),
    [
      session.selectedSalesOrders,
      setSelectedSalesOrders,
      session.selectedLineItems,
      setSelectedLineItems,
    ],
  );

  return <SalesOrderContext value={value}>{children}</SalesOrderContext>;
}
