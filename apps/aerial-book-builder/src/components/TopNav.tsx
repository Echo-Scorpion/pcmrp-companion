import { useState, useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { RefreshCw, Sparkles, Settings, History, UserCircle2 } from 'lucide-react';
import { Loading } from './Loading';
import type { UserProfile } from '../types';
import utemLogo from '../assets/UTEM-Badge-Black.svg';

import { departmentIndex, menuKey } from '../service/workspaceMenuKeys';
import { CORE_HOME, CORE_NAVIGATION, coreTabId } from '../lib/coreNavigation';

/** Compute relative time label and freshness level from an ISO timestamp. */
function getRelativeTime(isoTimestamp: string): {
  label: string;
  level: 'fresh' | 'stale' | 'old';
  absoluteTime: string;
} {
  const then = new Date(isoTimestamp);
  const now = Date.now();
  const diffMs = now - then.getTime();
  const diffMin = Math.floor(diffMs / 60_000);
  const diffHrs = Math.floor(diffMs / 3_600_000);

  const absoluteTime = then.toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  });

  if (diffMin < 1) return { label: 'Just now', level: 'fresh', absoluteTime };
  if (diffMin < 60) return { label: `${diffMin} min ago`, level: 'fresh', absoluteTime };
  if (diffHrs < 8)
    return { label: `${diffHrs} hr${diffHrs !== 1 ? 's' : ''} ago`, level: 'stale', absoluteTime };
  return { label: `${diffHrs} hr${diffHrs !== 1 ? 's' : ''} ago`, level: 'old', absoluteTime };
}

const FRESHNESS_STYLES = {
  fresh: { dot: 'bg-success', text: 'text-steel' },
  stale: { dot: 'bg-warning', text: 'text-warning' },
  old: { dot: 'bg-error', text: 'text-error' },
} as const;

interface TopNavProps {
  dataFreshness?: string | null;
  isOffline?: boolean;
  isRefreshing?: boolean;
  onRefresh?: () => void;
  onOpenAdmin?: () => void;
  onStartFresh?: () => void;
  onOpenPrintHistory?: () => void;
  currentUser?: UserProfile | null;
  onSwitchUser?: () => void;
}

export function TopNav({
  dataFreshness,
  isOffline,
  isRefreshing,
  onRefresh,
  onOpenAdmin,
  onStartFresh,
  onOpenPrintHistory,
  currentUser,
  onSwitchUser,
}: TopNavProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const [focusedTab, setFocusedTab] = useState<{ route: string; id: string } | null>(null);
  const tabStop = focusedTab?.route === location.key ? focusedTab.id : coreTabId(location.pathname);

  // Re-render every 60s to update relative time display
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!dataFreshness) return;
    const id = setInterval(() => setTick((t) => t + 1), 60_000);
    return () => clearInterval(id);
  }, [dataFreshness]);

  return (
    <nav className="bg-surface-1 border-b border-surface-3">
      <div className="flex flex-wrap items-center min-h-12 px-4 gap-y-1">
        {/* Logo / Home */}
        <button
          onClick={() => navigate(CORE_HOME)}
          className="mr-4 shrink-0 cursor-pointer hover:opacity-80 transition-opacity duration-150"
          title="Home"
          aria-label="Go to Book Builder"
        >
          <img src={utemLogo} alt="UTEM" className="h-6" />
        </button>

        {/* Module tabs */}
        <div
          className="order-3 w-full min-w-0 flex items-center gap-1 overflow-x-auto 2xl:order-none 2xl:w-auto"
          role="tablist"
          aria-label="Application modules"
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setFocusedTab(null);
          }}
          onKeyDown={(event) => {
            const buttons = Array.from(
              event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
            );
            const current = buttons.indexOf(event.target as HTMLButtonElement);
            if (current < 0) return;
            const next = departmentIndex(
              menuKey(event.nativeEvent),
              current,
              buttons.length,
              getComputedStyle(event.currentTarget).direction === 'rtl',
            );
            if (next === undefined) return;
            event.preventDefault();
            buttons[next].focus();
          }}
        >
          {CORE_NAVIGATION.map((mod) => {
            const isActive = location.pathname === mod.path;
            return (
              <button
                key={mod.id}
                role="tab"
                id={coreTabId(mod.path)}
                aria-selected={isActive}
                aria-controls="core-module-panel"
                tabIndex={tabStop === coreTabId(mod.path) ? 0 : -1}
                onFocus={() => setFocusedTab({ route: location.key, id: coreTabId(mod.path) })}
                onClick={() => {
                  setFocusedTab(null);
                  navigate(mod.path);
                }}
                aria-label={mod.label}
                className={`relative shrink-0 whitespace-nowrap px-3 py-3 text-sm cursor-pointer transition-colors
                           duration-150
                           ${isActive ? 'text-lift font-medium' : 'text-steel hover:text-lift'}`}
              >
                {mod.label}
                {isActive && (
                  <span className="absolute bottom-0 left-0 right-0 h-[3px] bg-bucket" />
                )}
              </button>
            );
          })}
        </div>

        {/* Spacer */}
        <div className="flex-1" />

        {/* Right-side actions */}
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
          {/* Data freshness badge */}
          {dataFreshness &&
            (() => {
              if (isOffline) {
                return (
                  <span className="text-xs px-2 py-0.5 rounded text-warning bg-warning/15">
                    Offline
                  </span>
                );
              }
              const rel = getRelativeTime(dataFreshness);
              const styles = FRESHNESS_STYLES[rel.level];
              return (
                <span
                  className={`inline-flex items-center gap-1.5 text-xs px-2 py-0.5 rounded ${styles.text}`}
                  title={`Last refreshed at ${rel.absoluteTime}`}
                >
                  <span className={`w-1.5 h-1.5 rounded-full ${styles.dot}`} />
                  Data: {rel.label}
                  {rel.level === 'old' && (
                    <span className="text-[10px] text-error/70 ml-0.5">Refresh recommended</span>
                  )}
                </span>
              );
            })()}

          {/* Refresh */}
          <button
            onClick={onRefresh}
            className={`btn-sm flex items-center gap-1.5 rounded transition-colors duration-150
                       ${
                         isOffline
                           ? 'text-off cursor-not-allowed opacity-50'
                           : 'text-steel hover:text-lift cursor-pointer hover:bg-surface-3'
                       }`}
            title={isOffline ? 'Network drive unavailable' : 'Refresh data (Ctrl+R)'}
            disabled={isOffline}
            aria-label="Refresh data"
          >
            {isRefreshing ? <Loading size="sm" icon={RefreshCw} /> : <RefreshCw size={16} />}
            <span className="hidden sm:inline">Refresh</span>
          </button>

          {/* Start Fresh */}
          <button
            onClick={onStartFresh}
            className="btn-sm flex items-center gap-1.5 text-steel hover:text-lift cursor-pointer rounded
                       hover:bg-surface-3 transition-colors duration-150"
            title="Start Fresh (Ctrl+Shift+N)"
            aria-label="Start fresh session"
          >
            <Sparkles size={16} />
            <span className="hidden sm:inline">Start Fresh</span>
          </button>

          {/* Print History */}
          <button
            onClick={onOpenPrintHistory}
            className="relative p-2 text-steel hover:text-lift cursor-pointer rounded
                       hover:bg-surface-3 transition-colors duration-150"
            title="Print History — View recent print jobs and their status"
            aria-label="Open print history"
          >
            <History size={18} />
          </button>

          {/* Current user indicator + switch */}
          {currentUser && (
            <button
              onClick={onSwitchUser}
              className="flex items-center gap-1.5 px-2 py-1.5 text-steel hover:text-lift
                         cursor-pointer rounded hover:bg-surface-3 transition-colors duration-150"
              title={`Signed in as ${currentUser.display_name} — Click to switch user`}
              aria-label={`Switch user (current: ${currentUser.display_name})`}
            >
              <UserCircle2 size={18} />
              <span className="text-xs font-medium hidden sm:inline">
                {currentUser.display_name}
              </span>
            </button>
          )}

          {/* Admin gear */}
          <button
            onClick={onOpenAdmin}
            className="p-2 text-steel hover:text-lift cursor-pointer rounded
                       hover:bg-surface-3 transition-colors duration-150"
            title="Admin settings"
            aria-label="Open admin panel"
          >
            <Settings size={18} />
          </button>
        </div>
      </div>
    </nav>
  );
}
