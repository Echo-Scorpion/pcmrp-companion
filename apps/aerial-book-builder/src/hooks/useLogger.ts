import { useCallback, useRef } from 'react';
import { sidecarCall } from './useSidecar.ts';

const SESSION_ID = crypto.randomUUID();

interface LogEvent {
  action: string;
  page: string;
  [key: string]: unknown;
}

export function useLogger(page: string) {
  const pageRef = useRef(page);

  const logAction = useCallback((action: string, context?: Record<string, unknown>) => {
    const event: LogEvent = {
      event: 'user_action',
      action,
      page: pageRef.current,
      session_id: SESSION_ID,
      timestamp: new Date().toISOString(),
      ...context,
    };
    // Fire-and-forget — don't block UI on logging
    void sidecarCall('log_event', event).catch(() => {});
  }, []);

  return { logAction };
}
