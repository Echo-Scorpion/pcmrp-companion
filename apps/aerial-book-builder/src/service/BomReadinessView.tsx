import { useState, type ReactNode } from 'react';
import { revisionName } from './bomRevisionLabel';
import { PlacementPage } from './BomPlacementPage';
import type {
  BomBuildDate,
  BomComponentTrace,
  BomComponentBlocker,
  DatedBomVersion,
} from './generated/types.gen';

const notices: Record<BomBuildDate['warnings'][number], string> = {
  pending_due: 'The proposed change is due by the build date and still needs approval.',
  source_changed:
    'The capture changed after the revision was saved. Compare it before choosing a structure.',
  serial_scope: 'Approval is limited to a serial. Check the assignment with Engineering.',
  approval_overlap:
    'Approval dates coincide or are out of order. Engineering must resolve the interval.',
  unknown_dates: 'Some line dates cannot be read or run backwards. Check the affected lines.',
  retired: 'The latest revision is retired. Check the revision history before use.',
  prior_approval: 'An earlier approval was superseded. Check its interval against the capture.',
};

function DatedVersion({ version, title }: { version: DatedBomVersion; title: string }) {
  const [expanded, setExpanded] = useState(false);
  const included = version.lines.filter((line) => line.effect === 'included').length;
  const { status, serial_scope, effective_date } = version;
  const scope = !version.revision_label
    ? 'Revision unrecorded'
    : status === 'source'
      ? version.revision_label
      : revisionName(version.revision_label);
  const statusText = {
    included: 'Included',
    expired: 'Expired',
    upcoming: 'Starts later',
    unknown: 'Check dates',
  };
  return (
    <section className="br-version" aria-label={title}>
      <div className="br-head">
        <h3>{title}</h3>
        <strong>{scope}</strong>
      </div>
      {status !== 'source' && (
        <p>
          {effective_date
            ? (status === 'submitted' ? 'Proposed for ' : 'Effective from ') + effective_date
            : 'No effective date'}
          {serial_scope && ' · Serial scope ' + serial_scope}
          {version.source_changed && ' · Source changed since save'}
        </p>
      )}
      <details onToggle={(event) => setExpanded(event.currentTarget.open)}>
        <summary>
          {included} of {version.lines.length} direct placements in date
        </summary>
        {expanded && (
          <PlacementPage rows={version.lines}>
            {(line, i) => (
              <div className="br-dated" key={line.line_id}>
                <div>
                  <b>
                    {i + 1} · {line.part_number}
                  </b>
                  <small>{line.description}</small>
                  <small>
                    Item {line.item_number || '—'}
                    {line.reference && ' · ' + line.reference}
                  </small>
                </div>
                <span>
                  {line.quantity} {line.unit}
                </span>
                <div>
                  <b>{statusText[line.effect]}</b>
                  <small>
                    {line.effective_from && 'From ' + line.effective_from + ' '}
                    {line.effective_to && 'Through ' + line.effective_to}
                    {!line.effective_from && !line.effective_to && 'No date limits'}
                  </small>
                </div>
              </div>
            )}
          </PlacementPage>
        )}
      </details>
    </section>
  );
}

export function BomBuildDateResults({ report }: { report: BomBuildDate }) {
  const { captured, approval, pending } = report;
  const outcome = {
    captured: 'Captured pc/MRP structure',
    approval: 'Approved Companion revision ' + (approval?.revision_label || '(unrecorded)'),
    unresolved: 'Unresolved revision',
    none: 'No captured or effective approved BOM',
  };
  return (
    <div className="br-results">
      <div className="br-outcome" role="status">
        <strong>
          {report.as_of} · {outcome[report.effective]}
        </strong>
        <p>
          Both date boundaries count. This check leaves production, Planning and serial assignments
          unchanged.
        </p>
      </div>
      {!!report.warnings.length && (
        <ul className="br-notices">
          {report.warnings.map((reason) => (
            <li key={reason}>{notices[reason]}</li>
          ))}
        </ul>
      )}
      {captured && <DatedVersion version={captured} title="Captured pc/MRP" />}
      {approval && (
        <DatedVersion
          version={approval}
          title={approval.status === 'verified' ? 'Verified release' : 'Approved in Companion'}
        />
      )}
      {pending && (
        <DatedVersion
          version={pending}
          title={
            pending.status === 'submitted'
              ? 'Submitted for approval'
              : pending.status === 'retired'
                ? 'Retired'
                : 'Unsubmitted changes'
          }
        />
      )}
    </div>
  );
}

const nextStep = {
  submit: 'Ready to submit',
  finish: 'Add components before submitting',
  review: 'Ready for review',
  dependencies: 'Waiting on components',
  release: 'Approved · awaiting release',
  capture: 'Verified · awaiting capture',
  check: 'Changed · check the selected component',
};
const stages = {
  preliminary: 'Preliminary',
  submitted: 'Submitted',
  approved: 'Approved',
  capture: 'Awaiting capture',
  changed: 'Selected component changed',
};

export function BomBlockerResults({
  report,
  action,
}: {
  report: BomComponentTrace;
  action?: (item: BomComponentBlocker) => ReactNode;
}) {
  const { complete, rows } = report;
  const ready = rows.find((item) => item.next_step === 'review');
  return (
    <div className="br-results">
      {!complete ? (
        <p role="alert">
          Incomplete dependency trace. Check each affected BOM for a cycle or a large branch before
          proceeding.
        </p>
      ) : (
        <div role="status" className="br-outcome">
          <strong>
            {!rows.length
              ? 'No outstanding component requests'
              : ready
                ? 'Ready for review · ' + ready.part_number
                : 'No submitted dependency is ready for review'}
          </strong>
          <p>
            Each component needs its own ECN. Submitting this BOM checks the dependencies again.
          </p>
        </div>
      )}
      <PlacementPage rows={rows}>
        {(row) => (
          <section
            className="br-version"
            key={JSON.stringify([row.part_number, row.request.kind, row.request.proposal_id])}
            aria-label={'Paths to ' + row.part_number}
          >
            <div className="br-head">
              <h3>
                {row.request.kind === 'bom' ? 'BOM' : 'Part'} · {row.part_number}
              </h3>
              <strong>{complete ? nextStep[row.next_step] : stages[row.stage]}</strong>
              {complete && row.stage !== 'capture' && row.stage !== 'changed' && action?.(row)}
            </div>
            <p>
              {stages[row.stage]} · {row.paths.length}{' '}
              {row.paths.length === 1 ? 'placement' : 'placements'}
            </p>
            <PlacementPage rows={row.paths}>
              {(path) => (
                <div className="br-path" key={JSON.stringify(path.line_ids)}>
                  <b>Position {path.positions.join('.')}</b> <span>{path.numbers.join(' › ')}</span>
                </div>
              )}
            </PlacementPage>
          </section>
        )}
      </PlacementPage>
    </div>
  );
}
