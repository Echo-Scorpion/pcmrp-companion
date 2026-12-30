import { createContext, useContext, useCallback, useMemo, type ReactNode } from 'react';
import { useSession } from './useSessionPersistence';
import { schedulePreload } from '../lib/preloader';

interface AerialContextValue {
  /** Currently selected aerial part numbers (shared across all modules) */
  selectedAerials: string[];
  /** Update the shared aerial selection */
  setSelectedAerials: (ids: string[]) => void;
}

const AerialContext = createContext<AerialContextValue | null>(null);

/**
 * Access shared aerial selection from any component.
 * Selection is unified across all modules (BookBuilder, ProductionOrders, MrpReport)
 * and persists via useSessionPersistence (localStorage).
 */
export function useAerialContext(): AerialContextValue {
  const ctx = useContext(AerialContext);
  if (!ctx) {
    throw new Error('useAerialContext must be used within an AerialProvider');
  }
  return ctx;
}

/**
 * Provider that bridges aerial selection to session persistence.
 * Place inside SessionContext.Provider (in AppLayout).
 */
export function AerialProvider({ children }: { children: ReactNode }) {
  const { session, update } = useSession();

  const setSelectedAerials = useCallback(
    (ids: string[]) => {
      update('selectedAerials', ids);
      schedulePreload(500);
    },
    [update],
  );

  const value = useMemo(
    () => ({ selectedAerials: session.selectedAerials, setSelectedAerials }),
    [session.selectedAerials, setSelectedAerials],
  );

  return <AerialContext value={value}>{children}</AerialContext>;
}
