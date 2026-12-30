import { useEffect, useRef, useState } from 'react';
import { sidecarCall } from '../hooks/useSidecar';

export type Policy = { mode: 'off' | 'optional' | 'required_mfa'; provider: string | null };
export function useCompanyPolicy(open: boolean) {
  const [policy, setPolicy] = useState<Policy | 'failed' | null>(null);
  const [epoch, retry] = useState(0);
  const attempt = useRef('');
  useEffect(() => {
    if (!open) return;
    let active = true;
    // Read the latest browser request when the chooser closes, including one started after mount.
    const pending = attempt;
    void sidecarCall<Policy>('service.employee.account', { action: 'company-policy' })
      .then((result) => {
        if (active) setPolicy(result);
      })
      .catch(() => {
        if (active) setPolicy('failed');
      });
    return () => {
      active = false;
      const current = pending.current;
      if (current) {
        void sidecarCall('service.employee.account', {
          action: 'cancel-company',
          attempt: current,
        }).catch(() => {});
      }
    };
  }, [open, epoch]);
  return {
    policy,
    attempt,
    reset: () => setPolicy(null),
    check: () => {
      setPolicy(null);
      retry((n) => n + 1);
    },
  };
}
