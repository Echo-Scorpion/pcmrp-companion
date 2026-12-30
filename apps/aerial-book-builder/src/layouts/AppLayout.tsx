import { useState, useCallback, useEffect, useRef } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { listen } from '@tauri-apps/api/event';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { coreTabId } from '../lib/coreNavigation';
import { TopNav } from '../components/TopNav';
import { AdminPanel, type AdminTab } from '../components/AdminPanel';
import { PrintHistory } from '../components/PrintHistory';
import { SidecarBanner } from '../components/SidecarBanner';
import { sidecarCall } from '../hooks/useSidecar';
import { cacheMarkStale } from '../lib/sidecarCache';
import { createSourceRefreshScheduler, observationWarning, refreshData } from '../lib/refreshData';
import type { ObservationStatus } from '../types';
import { useToast } from '../hooks/useToast';
import { useSessionPersistence, SessionContext } from '../hooks/useSessionPersistence';
import { PartTypesProvider } from '../hooks/usePartTypes';
import { AerialProvider } from '../hooks/useAerialContext';
import { SalesOrderProvider } from '../context/SalesOrderContext';
import { useCurrentUserState, CurrentUserContext } from '../hooks/useCurrentUser';
import { UserPicker } from '../components/UserPicker';

/**
 * Production Core shell with navigation, settings, print history,
 * and content area. Provides SessionContext to all child routes.
 */
export function AppLayout() {
  const location = useLocation();
  const [adminOpen, setAdminOpen] = useState(false);
  const [adminInitialTab, setAdminInitialTab] = useState<AdminTab>('part-types');
  const [printHistoryOpen, setPrintHistoryOpen] = useState(false);
  const [dataFreshness, setDataFreshness] = useState<string | null>(null);
  const [isOffline, setIsOffline] = useState(false);
  const [historyWarning, setHistoryWarning] = useState<string | null>(null);
  const [isDbOffline, setIsDbOffline] = useState(false);
  const [dbQueueCount, setDbQueueCount] = useState(0);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const refreshCooldownRef = useRef(false);
  const dbChangeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingDbChangeTablesRef = useRef<Set<string>>(new Set());
  const pendingDbChangeDetailRef = useRef<unknown>(null);
  const isDbOfflineRef = useRef(isDbOffline);
  useEffect(() => {
    isDbOfflineRef.current = isDbOffline;
  }, [isDbOffline]);

  const sessionCtx = useSessionPersistence();
  const userCtx = useCurrentUserState();
  const { addToast } = useToast();

  const openAdmin = useCallback(() => {
    setAdminInitialTab('part-types');
    setAdminOpen(true);
  }, []);
  const closeAdmin = useCallback(() => setAdminOpen(false), []);
  const openPrintHistory = useCallback(() => setPrintHistoryOpen(true), []);
  const closePrintHistory = useCallback(() => setPrintHistoryOpen(false), []);

  // Listen for custom event from child components that need to open admin panel
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ tab?: AdminTab }>).detail;
      setAdminInitialTab(detail?.tab ?? 'part-types');
      setAdminOpen(true);
    };
    window.addEventListener('open-admin-panel', handler);
    return () => window.removeEventListener('open-admin-panel', handler);
  }, []);

  // Listen for custom "show-toast" events (used by UserPicker bootstrap)
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      if (detail?.message) {
        addToast(detail);
      }
    };
    window.addEventListener('show-toast', handler);
    return () => window.removeEventListener('show-toast', handler);
  }, [addToast]);

  // Combined app status: badges + snapshot freshness in one IPC call
  interface AppStatusResponse {
    snapshot: ObservationStatus & { last_load: string | null; offline: boolean };
  }

  const refreshAppStatus = useCallback(() => {
    sidecarCall<AppStatusResponse>('get_app_status')
      .then((res) => {
        setIsOffline(res.snapshot.offline);
        setHistoryWarning(observationWarning(res.snapshot));
        if (res.snapshot.last_load) {
          setDataFreshness(res.snapshot.last_load);
        }
      })
      .catch(() => {});
  }, []);

  const emitDataChanged = useCallback((detail?: unknown) => {
    if (detail === undefined) {
      window.dispatchEvent(new CustomEvent('data-changed'));
      return;
    }
    window.dispatchEvent(new CustomEvent('data-changed', { detail }));
  }, []);

  useEffect(() => {
    refreshAppStatus();
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') refreshAppStatus();
    }, 60000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') refreshAppStatus();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refreshAppStatus]);

  // Refresh data handler with 2-second cooldown (Story 10.8)
  const handleRefresh = useCallback(
    async ({
      broadcast = true,
      detail,
      silentToast = false,
    }: {
      broadcast?: boolean;
      detail?: unknown;
      silentToast?: boolean;
    } = {}) => {
      if (refreshCooldownRef.current) return false;
      refreshCooldownRef.current = true;
      setIsRefreshing(true);
      try {
        const result = await refreshData();
        refreshAppStatus();
        if (!silentToast) {
          addToast({ type: 'info', message: observationWarning(result) ?? 'Data refreshed' });
        }
        if (broadcast) {
          emitDataChanged(detail);
        }
        return true;
      } catch (err) {
        refreshAppStatus();
        if (!silentToast) {
          addToast({ type: 'error', message: err instanceof Error ? err.message : String(err) });
        }
        return false;
      } finally {
        setIsRefreshing(false);
        setTimeout(() => {
          refreshCooldownRef.current = false;
        }, 2000);
      }
    },
    [refreshAppStatus, addToast, emitDataChanged],
  );

  const flushDbChangeBatch = useCallback(() => {
    dbChangeTimerRef.current = null;
    if (document.visibilityState !== 'visible') return;
    const tables = Array.from(pendingDbChangeTablesRef.current).filter(Boolean);
    const detail = pendingDbChangeDetailRef.current;
    pendingDbChangeTablesRef.current = new Set();
    pendingDbChangeDetailRef.current = null;
    if (!tables.length && detail == null) return;

    const message =
      tables.length === 0
        ? 'Data updated'
        : tables.length === 1
          ? `Data updated (${tables[0]})`
          : `Data updated (${tables[0]} + ${tables.length - 1} more)`;

    addToast({ message, type: 'info', duration: 3000 });
    refreshAppStatus();
    emitDataChanged({
      source: 'db-change',
      tables,
      change: detail,
    });
  }, [addToast, refreshAppStatus, emitDataChanged]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') flushDbChangeBatch();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      if (dbChangeTimerRef.current) {
        clearTimeout(dbChangeTimerRef.current);
      }
    };
  }, [flushDbChangeBatch]);

  // Database server status listener (E10-S5)
  // Listens for "db-status" Tauri events emitted when PostgreSQL connectivity changes.
  // payload: { status: "connected" | "disconnected" | "reconnected", queue_count?: number }
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let active = true;
    listen<{ status: string; queue_count?: number }>('db-status', (event) => {
      if (!active) return;
      const { status, queue_count } = event.payload;
      if (status === 'disconnected') {
        setIsDbOffline(true);
        if (queue_count != null) setDbQueueCount(queue_count);
      } else if (status === 'connected' || status === 'reconnected') {
        if (isDbOfflineRef.current) {
          addToast({ message: 'Database server reconnected', type: 'success', duration: 4000 });
          // Trigger data refresh on reconnection
          void handleRefresh();
        }
        setIsDbOffline(false);
        setDbQueueCount(0);
      }
      if (queue_count != null) setDbQueueCount(queue_count);
    }).then((fn) => {
      if (active) unlisten = fn;
      else fn();
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, [addToast, handleRefresh]);

  // A timer or another window may finish a refresh without this window requesting it.
  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    const scheduler = createSourceRefreshScheduler(
      () => false,
      () => {
        refreshAppStatus();
        emitDataChanged();
      },
    );
    listen('snapshot-updated', () => {
      if (!active) return;
      cacheMarkStale();
      scheduler.request();
    }).then((fn) => {
      if (active) unlisten = fn;
      else fn();
    });
    return () => {
      active = false;
      scheduler.dispose();
      unlisten?.();
    };
  }, [refreshAppStatus, emitDataChanged]);

  // Auto-refresh on .dbf file changes (E9-S19)
  // Listens for Tauri "data-changed" event from Rust file watcher.
  // Only refreshes when tab is visible; dispatches DOM event for page-level hooks.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let active = true;
    const scheduler = createSourceRefreshScheduler(
      () => refreshCooldownRef.current,
      () => {
        void handleRefresh({ broadcast: true, silentToast: true }).then((refreshed) => {
          if (active && refreshed)
            addToast({ message: 'Data updated', type: 'info', duration: 3000 });
        });
      },
    );
    listen('data-changed', () => {
      cacheMarkStale();
      scheduler.request();
    }).then((fn) => {
      if (active) unlisten = fn;
      else fn();
    });
    return () => {
      active = false;
      scheduler.dispose();
      unlisten?.();
    };
  }, [addToast, handleRefresh]);

  // Real-time cross-user sync via LISTEN/NOTIFY (E10-S6)
  // Listens for "db-change" events from PostgreSQL NOTIFY, forwarded through
  // the sidecar stderr JSON stream -> Rust -> Tauri event.
  // These already reflect shared Postgres writes, so batch them into a single
  // UI invalidation instead of kicking off a full snapshot reload.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let active = true;
    listen<{
      channel?: string;
      payload?: { table?: string; user?: string; summary?: string };
      table?: string;
      user?: string;
      summary?: string;
    }>('db-change', (event) => {
      if (!active) return;
      cacheMarkStale();
      const payload =
        'payload' in event.payload && event.payload.payload ? event.payload.payload : event.payload;
      if (payload.table) {
        pendingDbChangeTablesRef.current.add(payload.table);
      }
      pendingDbChangeDetailRef.current = event.payload;
      if (dbChangeTimerRef.current) {
        clearTimeout(dbChangeTimerRef.current);
      }
      dbChangeTimerRef.current = setTimeout(flushDbChangeBatch, 300);
    }).then((fn) => {
      if (active) unlisten = fn;
      else fn();
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, [flushDbChangeBatch]);

  // Global keyboard shortcuts
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      // Ctrl+P — Dispatch print event for current page
      if ((e.ctrlKey || e.metaKey) && e.key === 'p') {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('shortcut-print'));
        return;
      }

      // Ctrl+F — Focus search input on current page
      if ((e.ctrlKey || e.metaKey) && e.key === 'f') {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('shortcut-focus-search'));
        return;
      }

      // Ctrl+R — Refresh data
      if ((e.ctrlKey || e.metaKey) && e.key === 'r') {
        e.preventDefault();
        if (!isOffline) handleRefresh();
        return;
      }

      // Ctrl+Shift+N — Start Fresh
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === 'N') {
        e.preventDefault();
        sessionCtx.startFresh();
        return;
      }

      // Escape — Close any open panel/modal/palette
      if (e.key === 'Escape') {
        if (printHistoryOpen) {
          setPrintHistoryOpen(false);
          return;
        }
        if (adminOpen) {
          setAdminOpen(false);
          return;
        }
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOffline, handleRefresh, sessionCtx, adminOpen, printHistoryOpen]);

  return (
    <CurrentUserContext.Provider value={userCtx}>
      {/* User picker gate — show picker if no user selected */}
      {!userCtx.currentUser && <UserPicker onSelect={userCtx.selectUser} />}

      {userCtx.currentUser && (
        <SessionContext.Provider value={sessionCtx}>
          <div className="h-screen bg-graphite text-lift flex flex-col overflow-hidden">
            <ErrorBoundary
              fallback={<div className="h-12 bg-surface-1 border-b border-surface-3" />}
            >
              <TopNav
                dataFreshness={dataFreshness}
                isOffline={isOffline}
                isRefreshing={isRefreshing}
                onRefresh={handleRefresh}
                onOpenAdmin={openAdmin}
                onStartFresh={sessionCtx.startFresh}
                onOpenPrintHistory={openPrintHistory}
                currentUser={userCtx.currentUser}
                onSwitchUser={userCtx.switchUser}
              />
            </ErrorBoundary>

            {/* Offline warning banner */}
            {historyWarning && (
              <div
                role="status"
                className="px-4 py-2 bg-warning/10 text-warning text-sm text-center"
              >
                {historyWarning}
              </div>
            )}
            {isOffline && (
              <div className="px-4 py-2 bg-warning/10 text-warning text-sm text-center">
                Working offline — data may not reflect recent changes
              </div>
            )}

            {/* Database server offline persistent banner (E10-S5) */}
            {isDbOffline && (
              <div className="px-4 py-2 bg-error/10 text-error text-sm text-center flex items-center justify-center gap-2">
                <span>Database server unavailable. Working in read-only mode.</span>
                {dbQueueCount > 0 && (
                  <span className="text-xs text-error/70">
                    ({dbQueueCount} queued write{dbQueueCount !== 1 ? 's' : ''})
                  </span>
                )}
              </div>
            )}

            {/* Sidecar crash recovery banner (E9-S20) */}
            <SidecarBanner />

            <main className="flex-1 overflow-hidden min-h-0">
              <AerialProvider>
                <SalesOrderProvider>
                  <PartTypesProvider>
                    <ErrorBoundary key={location.pathname}>
                      <div
                        className="h-full animate-fade-in"
                        id="core-module-panel"
                        role="tabpanel"
                        aria-labelledby={coreTabId(location.pathname)}
                      >
                        <Outlet />
                      </div>
                    </ErrorBoundary>
                  </PartTypesProvider>
                </SalesOrderProvider>
              </AerialProvider>
            </main>
            <ErrorBoundary>
              <AdminPanel open={adminOpen} onClose={closeAdmin} initialTab={adminInitialTab} />
            </ErrorBoundary>
            <ErrorBoundary>
              <PrintHistory open={printHistoryOpen} onClose={closePrintHistory} />
            </ErrorBoundary>
          </div>
        </SessionContext.Provider>
      )}
    </CurrentUserContext.Provider>
  );
}
