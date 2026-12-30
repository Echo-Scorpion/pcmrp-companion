import { lazy, Suspense, useContext, useState } from 'react';
import {
  BookOpenCheck,
  ClipboardList,
  Clock3,
  Columns3,
  FileCheck2,
  Files,
  PackageCheck,
} from 'lucide-react';
import { CompanyNavigation, assignmentScope, type CompanyTarget } from './companyLinks';
import type { ControlledScope, DispatchJob } from './generated/types.gen';
import type { ControlledSystem } from './controlledClient';
import type { ProcedureLink } from './leanHooks';
import { leanId } from './leanValues';
import './workLinks.css';

const ControlledWorkLinks = lazy(() => import('./ControlledWorkLinks'));

export function InventoryLinks({ part }: { part: string }) {
  const nav = useContext(CompanyNavigation);
  if (!nav || nav.current !== 'inventory') return null;
  const { enabled, open } = nav;
  if (!enabled.some((page) => ['lead-times', 'procedures', 'kanban', 'documents'].includes(page)))
    return null;
  return (
    <div className="inventory-related" role="group" aria-label={'Related work for ' + part}>
      {enabled.includes('lead-times') && (
        <button
          className="inventory-detail-link"
          onClick={() => open({ page: 'lead-times', initialSearch: part })}
        >
          <Clock3 size={15} />
          Lead times
        </button>
      )}
      {enabled.includes('kanban') && (
        <button
          className="inventory-detail-link"
          onClick={() => open({ page: 'kanban', partNumber: part })}
        >
          <Columns3 size={15} />
          Kanban cards
        </button>
      )}
      {enabled.includes('procedures') && (
        <button
          className="inventory-detail-link"
          onClick={() => open({ page: 'procedures', partNumber: part })}
        >
          <BookOpenCheck size={15} />
          Procedures
        </button>
      )}
      {enabled.includes('documents') && (
        <button
          className="inventory-detail-link"
          onClick={() => open({ page: 'documents', target: { part } })}
        >
          <Files size={15} />
          Pinned documents
        </button>
      )}
    </div>
  );
}

export function OpenPickedWork({
  jobId,
  disabled,
  canOpenWork,
}: {
  jobId: string;
  disabled: boolean;
  canOpenWork: boolean;
}) {
  const nav = useContext(CompanyNavigation);
  if (!canOpenWork || nav?.current !== 'picking' || !nav.enabled.includes('dispatch')) return null;
  return (
    <button
      className="workspace-button"
      type="button"
      disabled={disabled}
      onClick={() =>
        nav.open({ page: 'dispatch', initialJobId: jobId }, { page: 'picking', jobId })
      }
    >
      <ClipboardList size={15} aria-hidden />
      Open {jobId} in My Work
    </button>
  );
}

function PinnedWork({
  scope,
  origin,
  system,
}: {
  scope: ControlledScope;
  origin: CompanyTarget;
  system: ControlledSystem;
}) {
  const nav = useContext(CompanyNavigation);
  const [expanded, setExpanded] = useState(false);
  if (!nav?.enabled.includes(system)) return null;
  const forms = system === 'forms';
  if (forms && !scope.serial)
    return <span className="dispatch-muted">Forms need a serial on the released job.</span>;
  return (
    <div>
      <button
        type="button"
        className="workspace-button"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        {forms ? <FileCheck2 size={16} aria-hidden /> : <Files size={16} aria-hidden />}
        {forms ? 'Issued forms' : 'Pinned documents'}
      </button>
      {expanded && (
        <Suspense fallback={<p role="status">Checking assigned revisions…</p>}>
          <ControlledWorkLinks
            active
            session={nav.session}
            target={scope}
            system={system}
            onOpen={(initialSelection) =>
              nav.open({ page: system, target: scope, initialSelection }, origin)
            }
          />
        </Suspense>
      )}
    </div>
  );
}

export function OperationLinks({
  job,
  number,
  name,
}: {
  job: DispatchJob;
  number: number;
  name: string;
}) {
  const nav = useContext(CompanyNavigation);
  // The release dialog embedded in a printed packet has its own focus boundary.
  if (
    !nav ||
    nav.current !== 'dispatch' ||
    !nav.enabled.some((id) => ['forms', 'documents', 'picking', 'procedures'].includes(id))
  )
    return null;
  const { source, job_id } = job;
  const scope = assignmentScope(job_id, source, number, name);
  const origin: CompanyTarget = {
    page: 'dispatch',
    initialJobId: job_id,
    initialOperation: number,
  };
  return (
    <div className="job-work-links" role="group" aria-label={'Related work for ' + scope.operation}>
      {scope.operation === 'Operation ' + number &&
        (nav.enabled.includes('forms') || nav.enabled.includes('documents')) && (
          <span className="dispatch-muted">
            Use {scope.operation} when assigning documents or forms for this job.
          </span>
        )}
      {nav.enabled.includes('picking') && (
        <button
          type="button"
          className="workspace-button"
          onClick={() => nav.open({ page: 'picking', jobId: job_id }, origin)}
        >
          <PackageCheck size={16} aria-hidden />
          Pick materials
        </button>
      )}
      {nav.enabled.includes('procedures') && (
        <button
          type="button"
          className="workspace-button"
          onClick={() =>
            nav.open(
              {
                page: 'procedures',
                job: job_id,
                partNumber: source.part_number,
                serial: source.demand.serial ?? undefined,
                operation: name,
                operationId: number,
              },
              origin,
            )
          }
        >
          <BookOpenCheck size={16} aria-hidden />
          Find procedures
        </button>
      )}
      <PinnedWork scope={scope} system="documents" origin={origin} />
      <PinnedWork scope={scope} system="forms" origin={origin} />
    </div>
  );
}

export function OpenInstruction({ link }: { link: ProcedureLink }) {
  const nav = useContext(CompanyNavigation);
  // A legacy identifier may refer to a binder or an external file. Never substitute the latest SOP.
  if (
    !nav?.enabled.includes('procedures') ||
    !link.procedureId ||
    !leanId.test(link.procedureId) ||
    !link.revision ||
    !/^[1-9][0-9]{0,17}$/.test(link.revision)
  )
    return null;
  return (
    <button
      type="button"
      className="workspace-button"
      onClick={() => nav.open({ page: 'procedures', ...link })}
    >
      <BookOpenCheck size={15} aria-hidden />
      Check SOP {link.procedureId} revision {link.revision}
    </button>
  );
}
