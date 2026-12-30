import { createContext, useContext } from 'react';
import { sameContext } from '../lib/remoteProtocol';
import type { ServiceContext, SourceCheck } from './generated/types.gen';

export type LiveSourceCheck = {
  context: ServiceContext;
  generation: string;
  captured: string | null;
  check: SourceCheck | null;
  unavailable: boolean;
};

export const SourceCheckContext = createContext<LiveSourceCheck | null>(null);
export const RefreshSourceContext = createContext<(() => Promise<void>) | null>(null);

export function useSourceCheck(context?: ServiceContext | null, generation?: string) {
  const current = useContext(SourceCheckContext);
  return current && sameContext(current.context, context) && current.generation === generation
    ? current
    : null;
}

export function sourceCheckText({ check, unavailable }: LiveSourceCheck) {
  if (unavailable) return 'The latest PCMRP check could not be retrieved.';
  if (!check || check.outcome === 'unverified')
    return 'A source check has not been verified for this data.';
  const checked = check.checked_at && new Date(check.checked_at).toLocaleString();
  const lastSuccess = check.last_success_at && new Date(check.last_success_at).toLocaleString();
  const outcome = {
    published: 'New PCMRP data published',
    unchanged: 'PCMRP checked, data unchanged',
    failed: 'PCMRP source check failed',
  }[check.outcome];
  const parts = [checked ? `${outcome} at ${checked}.` : outcome + '.'];
  if (check.outcome === 'failed')
    parts.push(
      lastSuccess
        ? `Last successful check at ${lastSuccess}.`
        : 'No successful check for this data.',
    );
  if (check.overdue) parts.push('Source check overdue.');
  return parts.join(' ');
}
