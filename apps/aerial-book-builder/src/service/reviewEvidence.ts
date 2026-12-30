import { useEffect, useState } from 'react';
import { isContext, record, sameContext } from '../lib/remoteProtocol';
import type { ServiceContext } from './generated/types.gen';
import type { InventorySession } from './inventorySession';

export const reviewHeaders = { 'X-PCMRP-Contract': 'companion-v1' } as const;

export function evidenceEnvelope(
  value: unknown,
  context: ServiceContext,
  keys: string,
): value is Record<string, unknown> {
  return (
    record(value) &&
    Object.keys(value).sort().join() === keys &&
    value.contract === 'companion-v1' &&
    isContext(value.context) &&
    sameContext(context, value.context)
  );
}

type Reply = { response?: { status: number }; data?: unknown };
type Evidence<T> = { data?: T; failed?: boolean };

// Each submitted query mounts a fresh component. Unmounting, switching
// employee or reaching the time limit must also discard any late result.
export function useReviewEvidence<T>(
  session: InventorySession,
  context: ServiceContext,
  request: (context: ServiceContext, signal: AbortSignal) => Promise<Reply>,
  validate: (value: unknown, context: ServiceContext) => T,
) {
  const [state, setState] = useState<Evidence<T>>({});
  const { instance_id, actor_sid } = context;
  useEffect(() => {
    const expected = { instance_id, actor_sid };
    const task = new AbortController();
    const live = () => !task.signal.aborted && sameContext(session.getSource()?.context, expected);
    const timer = setTimeout(() => {
      if (live()) setState({ failed: true });
      task.abort();
    }, 12000);
    async function read() {
      try {
        if (!live()) return;
        const { data, response } = await request(expected, task.signal);
        if (!live()) return;
        if (
          response?.status === 401 ||
          response?.status === 426 ||
          (record(data) && isContext(data.context) && !sameContext(expected, data.context))
        ) {
          session.denyAccess();
          return;
        }
        if (response?.status === 403) void session.refreshAccess();
        if (response?.status !== 200) throw new Error('Unavailable');
        setState({ data: validate(data, expected) });
      } catch {
        if (live()) setState({ failed: true });
      } finally {
        clearTimeout(timer);
      }
    }
    void read();
    return () => {
      clearTimeout(timer);
      task.abort();
    };
  }, [actor_sid, instance_id, request, session, validate]);
  return state;
}
