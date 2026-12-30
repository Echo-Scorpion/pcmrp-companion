import { isContext, record, sameContext } from '../lib/remoteProtocol';
import type { ServiceContext } from './generated/types.gen';

// Only a complete rejection from the expected caller can retire a retained request.
// The Report preparation endpoint has a narrower conflict contract than job endpoints.
export function isProductionRefusal(
  value: unknown,
  context: ServiceContext,
  reportPreparation = false,
): value is { reason: 'stale_basis' | 'changed_command' | 'preparation_unavailable' } {
  return (
    record(value) &&
    Object.keys(value).sort().join() === 'context,contract,reason' &&
    value.contract === 'companion-v1' &&
    isContext(value.context) &&
    sameContext(value.context, context) &&
    (value.reason === 'stale_basis' ||
      value.reason === 'changed_command' ||
      (!reportPreparation && value.reason === 'preparation_unavailable'))
  );
}
