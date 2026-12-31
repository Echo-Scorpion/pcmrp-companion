import type { ChangeSetParent, ProposalSummary } from './generated/types.gen';
import { EcnCorrections } from './EcnCorrections';
import { statusName, type WorkflowProps } from './bomWorkflowShared';

type Open = WorkflowProps['onOpenProposals'];

function EcnLink({ row, later, onOpen }: { row: ChangeSetParent; later?: boolean; onOpen?: Open }) {
  const id = later ? row.later_submission_id : row.submission_id;
  const revision = later ? row.later_revision : row.applied_revision;
  const status = later ? row.later_status : row.status;
  const label = later ? row.later_label : row.revision_label;
  const source = later ? (row.later_source_revision ?? row.source_revision) : row.source_revision;
  const returned = later ? row.later_returned : row.returned;
  if (!status) return null;
  const description =
    status === 'returned'
      ? 'Returned for correction'
      : status === 'superseded'
        ? 'Superseded by a later approval'
        : statusName(status);
  const text = [
    source !== row.source_revision && 'Source ' + (source || 'New'),
    label && 'Revision ' + label,
    description,
  ]
    .filter(Boolean)
    .join(' · ');
  if (status === 'returned' && returned && id)
    return (
      <details>
        <summary>
          {text} · ECN {id.slice(0, 8)}
        </summary>
        <p>{returned.reason}</p>
        <small>As recorded when this submission was returned</small>
        <EcnCorrections rows={returned.corrections} />
      </details>
    );
  const canOpen =
    ['submitted', 'approved', 'verified', 'declined'].includes(status) ||
    (!later && row.verified_at);
  if (!id || !onOpen || !revision || !canOpen)
    return (
      <>
        {text}
        {id && ' · ECN ' + id.slice(0, 8)}
      </>
    );
  return (
    <button
      type="button"
      className="bom-link"
      onClick={() => onOpen(row.parent_part_number, revision, source)}
      aria-label={'Open ECN for ' + row.parent_part_number + ' · ' + text}
    >
      {text} · ECN {id.slice(0, 8)}
    </button>
  );
}

export function ChangeSetTimeline({
  proposal,
  onOpen,
}: {
  proposal: ProposalSummary;
  onOpen?: Open;
}) {
  const parents = proposal.parent_progress ?? [];
  const decisions = proposal.decisions ?? [];
  if (!parents.length) return null;
  const verified = parents.filter((row) => row.verified_at);
  const planned = verified.filter((row) => row.planning_capture).length;
  const returned = parents.filter((row) => row.status === 'returned').length;
  return (
    <>
      <details>
        <summary>Change set {proposal.proposal_id} · decision history</summary>
        <ol>
          {decisions.map((event) => (
            <li key={event.state}>
              <strong>{statusName(event.state)}</strong> · {new Date(event.at).toLocaleString()} ·{' '}
              {event.actor} · {event.reason}
            </li>
          ))}
        </ol>
      </details>
      {proposal.state !== 'staged' && (
        <>
          <h4>
            {verified.length} of {parents.length} applied revisions verified in pc/MRP
          </h4>
          <p>
            {planned} confirmed in planning · {verified.length - planned} awaiting capture ·{' '}
            {returned} returned for correction
          </p>
          <div
            className="bom-workflow-scroll"
            tabIndex={0}
            role="region"
            aria-label="Release progress by parent"
          >
            <table>
              <thead>
                <tr>
                  <th>Parent BOM</th>
                  <th>Applied revision and ECN</th>
                  <th>Verification</th>
                  <th>Later work</th>
                </tr>
              </thead>
              <tbody>
                {parents.map((row) => (
                  <tr key={row.parent_part_number}>
                    <th scope="row">
                      {row.parent_part_number} · {row.source_revision || 'New'}
                    </th>
                    <td>
                      <EcnLink row={row} onOpen={onOpen} />
                    </td>
                    <td>
                      {row.verified_at ? (
                        <>
                          {new Date(row.verified_at).toLocaleString()}
                          <div>
                            {row.planning_capture
                              ? 'First plan · ' + row.planning_capture.planning_as_of
                              : 'Awaiting matching planning capture'}
                          </div>
                        </>
                      ) : row.release_outcome ? (
                        statusName(row.release_outcome)
                      ) : (
                        'Not verified'
                      )}
                    </td>
                    <td>
                      {row.reversed_revision && <strong>Preliminary reversed. </strong>}
                      {row.diverged && !row.reversed_revision && (
                        <strong>Differs from this set. </strong>
                      )}
                      {row.later_revision ? <EcnLink later row={row} onOpen={onOpen} /> : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}
