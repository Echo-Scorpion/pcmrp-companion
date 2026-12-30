import { counter, sameContext } from '../lib/remoteProtocol';
import { pause } from '../pilot/lifecycle';
import { checkBookAccess, sameBookBasis } from './bookBasis';
import { readLibraryStatus, readServiceBook } from './client';
import { documentIdentity } from './documentOriginal';
import type { BookWorkResponse, ServiceContext } from './generated/types.gen';
import type { InventorySession, InventorySessionState } from './inventorySession';
import { hasPermission } from './userAccess';

const headers = { 'X-PCMRP-Contract': 'companion-v1' } as const;
type RefreshSession = Pick<InventorySession, 'denyAccess' | 'refreshPolicy'> & {
  getSnapshot: () => Pick<InventorySessionState, 'blocked' | 'online' | 'view' | 'access'>;
};

// A classification receipt already starts an authenticated Inventory refresh.
// Join it before requesting the replacement Book's inputs. Only read operations
// happen here; the journaled Book admission is submitted once, after this returns.
export async function readConfirmedBookSources(
  session: RefreshSession,
  actor: ServiceContext,
  revision: string,
  current: () => boolean,
  signal: AbortSignal,
) {
  const verifiedView = () => {
    signal.throwIfAborted();
    if (!current()) throw new Error('The Book selection changed.');
    const { blocked, online, view, access } = session.getSnapshot();
    if (
      blocked ||
      (view &&
        (!sameContext(view.context, actor) || !hasPermission(view, access, 'assign_part_types')))
    )
      throw new Error('Book access changed.');
    return online && view && BigInt(view.policy_revision) >= BigInt(revision) ? view : null;
  };
  for (const delay of [0, 300, 900]) {
    if (delay) await pause(signal, delay);
    if (!verifiedView()) await session.refreshPolicy('0', revision);
    const view = verifiedView();
    if (!view) continue;
    const library = await readLibraryStatus({ headers, body: {}, signal });
    const currentView = verifiedView();
    checkBookAccess(library, actor, session.denyAccess);
    if (currentView && (library.data || (library.response && library.response.status < 500)))
      return [{ data: currentView }, library] as const;
  }
  throw new Error('The current Book data is unavailable. Retry the preview to check again.');
}

export function requireJob(
  value: BookWorkResponse | undefined,
  context: ServiceContext,
  id?: string,
) {
  if (
    !value ||
    value.contract !== 'companion-v1' ||
    !sameContext(value.context, context) ||
    !documentIdentity.test(value.job_id) ||
    (id && id !== value.job_id)
  )
    throw new Error('The service did not return the selected Book job.');
  return value;
}

type StatusSupport = { wait: boolean; planned: boolean };

// Negotiate older services by dropping only the unsupported read options.
// A transport or authorization failure cannot trigger another admission.
export async function readBookProgress(
  job: BookWorkResponse,
  support: StatusSupport,
  signal: AbortSignal,
  denyAccess: () => void,
) {
  const preparing = job.operation === 'prepare';
  for (;;) {
    signal.throwIfAborted();
    const wait = preparing && support.wait;
    const browse = preparing && support.planned;
    const reply = await readServiceBook({
      headers,
      signal,
      body: {
        job_id: job.job_id,
        ...(preparing && { components: {} }),
        ...(wait && { wait_ms: 750 }),
        ...(browse && { wait_for: job.planned_components ? 'completion' : 'components' }),
      },
    });
    signal.throwIfAborted();
    checkBookAccess(reply, job.context, denyAccess);
    if ([400, 422].includes(reply.response?.status ?? 0)) {
      if (browse) {
        support.planned = false;
        continue;
      }
      if (wait) {
        support.wait = false;
        continue;
      }
    }
    const next = requireJob(reply.data, job.context, job.job_id);
    if (!sameBookBasis(job, next)) throw new Error('The Book basis changed.');
    return next;
  }
}

export function updateBookProgress(current: BookWorkResponse | null, next: BookWorkResponse) {
  // Check status and the long poll can finish in either order. Never roll a
  // terminal outcome back into a live job, or replace a later branch page.
  if (
    !current ||
    !sameBookBasis(current, next) ||
    (current.state !== 'queued' && current.state !== 'running')
  )
    return current;
  if (
    counter(current.state_revision) &&
    counter(next.state_revision) &&
    BigInt(next.state_revision) < BigInt(current.state_revision)
  ) {
    // Keep polling the live revision even when this was its only outstanding read.
    return { ...current };
  }
  return next;
}
