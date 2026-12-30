import { useState } from 'react';
import type {
  PickCommand,
  PickProgress,
  PickTicket,
  UserAccessResponse,
} from './generated/types.gen';
import type { Selection } from './pickingClient';
import type { CompanyLink } from './companyLinks';

type Destination = { jobId?: string; workOrders?: PickTicket[]; link?: CompanyLink };
export type PickVisit = {
  key: string | CompanyLink;
  selection: Selection | null;
  workOrders?: PickTicket[];
  deferred?: Destination;
};

export type PickWorkAccess = 'employee' | 'supervisor' | undefined;

export function pickWorkAccess(systems: UserAccessResponse['systems']): PickWorkAccess {
  if (!systems?.enabled.includes('dispatch')) return undefined;
  return systems.supervised.includes('dispatch') ? 'supervisor' : 'employee';
}

// An initial sheet is already authorized. On return, null means the new
// check is pending or failed. Never fall back to the old assignment then.
export function pickWorkLink(
  job: PickProgress,
  loaded: PickWorkAccess,
  current: PickWorkAccess,
  review?: ReadonlyMap<string, string> | null,
) {
  const canOpenWork =
    !!current &&
    !!job.released_at &&
    (review === undefined
      ? loaded === current && job.can_open_work === true
      : !!job.job_digest && review?.get(job.job_id) === job.job_digest);
  return { jobId: job.job_id, canOpenWork };
}

export function pickingScope(access: UserAccessResponse, generation: string) {
  const systems = access.systems;
  if (!systems?.enabled.includes('picking')) return null;
  // A rollout edit for a different department does not change this employee's authority.
  return JSON.stringify([
    access.context.instance_id,
    access.context.actor_sid,
    access.role,
    generation,
    systems.enabled.includes('dispatch'),
    systems.supervised.includes('picking'),
  ]);
}

// Back keeps the original link object. A new My Work click creates another
// link, even when an operator originally entered via that same job number.
const keyFor = ({ jobId, workOrders, link }: Destination) =>
  jobId && link?.target.page === 'picking' && link.target.jobId === jobId
    ? link
    : JSON.stringify([jobId, workOrders]);

// ServiceApp omits link props while another page is visible. A plain menu visit
// resumes the current route. An explicit link can request a different job.
export function resumePick(
  current: PickVisit | null,
  active: boolean,
  destination: Destination,
  pending?: PickCommand,
  displayedJob?: string,
): PickVisit | null {
  if (!active) return current;
  const { jobId, workOrders } = destination;
  const key = keyFor(destination);
  if (current) {
    if ((!jobId && !workOrders?.length) || current.key === key)
      return current.deferred ? { ...current, deferred: undefined } : current;
    if (current.deferred && keyFor(current.deferred) === key) return current;
    // Back from My Work must leave the entire multi-job sheet intact.
    if (
      jobId &&
      jobId === (pending?.job_id ?? displayedJob) &&
      current.selection?.job_ids?.includes(jobId)
    )
      return { ...current, key, deferred: undefined };
    if (pending) return { ...current, deferred: destination };
  }
  return { key, workOrders, selection: jobId ? { job_ids: [jobId] } : null };
}

// Keep the last issued request stable across visibility changes. An explicit
// reload queued by a completed write starts only once the sheet is visible.
export function useVisiblePickRequest<T extends object>(active: boolean, requested: T) {
  const [issued, setIssued] = useState<T | undefined>(() => (active ? requested : undefined));
  if (active && requested !== issued) setIssued(requested);
  return issued;
}
