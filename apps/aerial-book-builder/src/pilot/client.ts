import { subscribePolicy as generatedSubscribePolicy } from './generated/sdk.gen';
import type { ChangeNotice, PolicyView, ResyncNotice } from './generated/types.gen';

import { counter, record, ownedEvents } from '../lib/remoteProtocol';
export { counter, isContext, sameContext } from '../lib/remoteProtocol';

export function isPolicy(value: unknown): value is PolicyView {
  return (
    record(value) &&
    Object.keys(value).sort().join() === 'classification,cursor,days,revision' &&
    value.classification === 'PILOT_FAB' &&
    counter(value.cursor, true) &&
    counter(value.revision) &&
    typeof value.days === 'number' &&
    Number.isInteger(value.days) &&
    value.days >= 0 &&
    value.days <= 3650
  );
}

function notice(value: unknown): ChangeNotice | ResyncNotice {
  if (record(value)) {
    if (
      Object.keys(value).sort().join() === 'cursor,revision' &&
      counter(value.cursor, true) &&
      counter(value.revision)
    ) {
      return { cursor: value.cursor, revision: value.revision };
    }
    const policy = value.policy;
    if (Object.keys(value).join() === 'policy' && isPolicy(policy)) {
      return {
        policy: {
          classification: policy.classification,
          cursor: policy.cursor,
          revision: policy.revision,
          days: policy.days,
        },
      };
    }
  }
  throw new Error('Invalid pilot event payload');
}

export {
  changePolicy,
  downloadReport,
  postAreaCommand,
  prepareReport,
  readAreaHistory,
  readInventoryAreas,
  readPolicy,
  readReport,
  retryReport,
} from './generated/sdk.gen';

// The generated iterator releases its reader lock but does not cancel it.
export async function subscribePolicy(options: Parameters<typeof generatedSubscribePolicy>[0]) {
  return ownedEvents(
    (signal) => generatedSubscribePolicy({ ...options, signal }),
    notice,
    options.signal,
  );
}
