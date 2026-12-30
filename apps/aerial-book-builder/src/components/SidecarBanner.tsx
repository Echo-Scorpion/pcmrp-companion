import { useState, useEffect, useCallback } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { listen } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { Loading } from './Loading';

type SidecarStatus = 'connected' | 'disconnected' | 'reconnecting' | 'failed';

interface SidecarStatusPayload {
  status: SidecarStatus;
  restart_count: number;
}

/**
 * Banner shown when the Python sidecar process crashes or disconnects.
 * Listens for `sidecar-status` Tauri events from the Rust backend.
 * Shows a warning banner with a "Restart" button.
 */
export function SidecarBanner() {
  const [status, setStatus] = useState<SidecarStatus>('connected');
  const [isRestarting, setIsRestarting] = useState(false);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    listen<SidecarStatusPayload>('sidecar-status', (event) => {
      setStatus(event.payload.status);
      if (event.payload.status === 'connected') {
        setIsRestarting(false);
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => unlisten?.();
  }, []);

  const handleRestart = useCallback(() => {
    setIsRestarting(true);
    setStatus('reconnecting');
    invoke('restart_sidecar').catch(() => {
      setIsRestarting(false);
    });
  }, []);

  if (status === 'connected') return null;

  const isFailed = status === 'failed';
  const isReconnecting = status === 'reconnecting' || isRestarting;

  return (
    <div
      role="alert"
      className={`px-4 py-2 text-sm text-center flex items-center justify-center gap-2 ${
        isFailed ? 'bg-error/10 text-error' : 'bg-warning/10 text-warning'
      }`}
    >
      <AlertTriangle size={16} className="shrink-0" />
      <span>
        {isFailed
          ? 'Sidecar failed to restart. Manual restart required.'
          : isReconnecting
            ? 'Reconnecting to sidecar...'
            : 'Sidecar disconnected'}
      </span>
      {!isReconnecting && (
        <button
          onClick={handleRestart}
          className="ml-2 inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-semibold
                     bg-surface-3 hover:bg-surface-4 text-lift cursor-pointer transition-colors"
          aria-label="Restart sidecar"
          title="Restart sidecar"
        >
          <RefreshCw size={12} />
          Restart
        </button>
      )}
      {isReconnecting && <Loading size="sm" icon={RefreshCw} />}
    </div>
  );
}
