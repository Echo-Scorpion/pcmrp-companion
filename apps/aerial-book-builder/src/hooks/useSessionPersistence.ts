import {
  useState,
  useEffect,
  useCallback,
  useRef,
  useMemo,
  createContext,
  useContext,
} from 'react';
import { useNavigate } from 'react-router-dom';
import { PRINT_SETTINGS_STORAGE_KEYS } from './usePrintSettings';

const STORAGE_KEY = 'pcmrp-session-v1';
const DEBOUNCE_MS = 500;

/** A recent activity entry for the Dashboard quick-resume feature */
export interface RecentActivityEntry {
  aerial_id: string;
  page: string;
  timestamp: string;
}

/** Shape of all persisted session state */
export interface SessionState {
  /** Selected aerial part numbers */
  selectedAerials: string[];
  /** Book Builder section checkbox state */
  sectionCheckboxes: Record<string, boolean>;
  /** Book Builder work order type checkboxes */
  workOrderCheckboxes: Record<string, boolean>;
  /** MRP Report filter state */
  mrpFilter: { status: string };
  /** Production Orders filter state */
  prodOrdersFilter: { needsOnly: boolean; typeFilter: string };
  /** BOM tree expanded node keys */
  bomExpandedKeys: string[];
  /** Print settings */
  printSettings: {
    printerName: string;
    staplePosition: string;
    copies: number;
  };
  /** Admin panel active tab */
  adminActiveTab: string;
  /** Recent activity for Dashboard quick-resume */
  recentActivity: RecentActivityEntry[];
  /** Selected sales order numbers (SO-driven selection) */
  selectedSalesOrders: string[];
  /** Resolved line item part numbers from selected SOs */
  selectedLineItems: string[];
}

const DEFAULT_STATE: SessionState = {
  selectedAerials: [],
  sectionCheckboxes: {
    cover: true,
    checklist: true,
    top_level_bom: true,
    expanded_boms: true,
    shipout: true,
    shortage: true,
    bom_comments: false,
  },
  workOrderCheckboxes: {},
  mrpFilter: { status: 'all' },
  prodOrdersFilter: { needsOnly: true, typeFilter: 'all' },
  bomExpandedKeys: [],
  printSettings: {
    printerName: '',
    staplePosition: 'StapleTopLeft',
    copies: 1,
  },
  adminActiveTab: 'part-types',
  recentActivity: [],
  selectedSalesOrders: [],
  selectedLineItems: [],
};

/** Read persisted state from localStorage, falling back to defaults. */
function loadFromStorage(): SessionState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_STATE;
    const parsed = JSON.parse(raw);
    // Merge with defaults so new fields get default values
    return { ...DEFAULT_STATE, ...parsed };
  } catch {
    return DEFAULT_STATE;
  }
}

/** Write state to localStorage. */
function saveToStorage(state: SessionState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Silently fail if storage is full or unavailable
  }
}

/** Clear all persisted session state, including per-report print settings. */
function clearStorage(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
    for (const key of PRINT_SETTINGS_STORAGE_KEYS) {
      localStorage.removeItem(key);
    }
  } catch {
    // Silently fail
  }
}

/** Context value shape */
export interface SessionContextValue {
  session: SessionState;
  /** Update a top-level field. Debounced save to localStorage. */
  update: <K extends keyof SessionState>(key: K, value: SessionState[K]) => void;
  /** Merge partial updates into the session. Debounced save. */
  merge: (partial: Partial<SessionState>) => void;
  /** Clear all session state and navigate to /. */
  startFresh: () => void;
}

export const SessionContext = createContext<SessionContextValue | null>(null);

/** Access session persistence from any component. */
export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext);
  if (!ctx) {
    throw new Error('useSession must be used within a SessionContext.Provider');
  }
  return ctx;
}

/**
 * Root-level hook that manages session persistence.
 * Call once in AppLayout, then provide via SessionContext.
 */
export function useSessionPersistence(): SessionContextValue {
  const [session, setSession] = useState<SessionState>(loadFromStorage);
  const navigate = useNavigate();
  const saveTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  // Debounced save whenever session changes
  useEffect(() => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      saveToStorage(session);
    }, DEBOUNCE_MS);
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, [session]);

  const update = useCallback(<K extends keyof SessionState>(key: K, value: SessionState[K]) => {
    setSession((prev) => ({ ...prev, [key]: value }));
  }, []);

  const merge = useCallback((partial: Partial<SessionState>) => {
    setSession((prev) => ({ ...prev, ...partial }));
  }, []);

  const startFresh = useCallback(() => {
    clearStorage();
    setSession(DEFAULT_STATE);
    navigate('/', { replace: true });
  }, [navigate]);

  return useMemo(
    () => ({ session, update, merge, startFresh }),
    [session, update, merge, startFresh],
  );
}
