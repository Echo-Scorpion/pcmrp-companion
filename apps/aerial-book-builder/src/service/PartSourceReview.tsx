import { useEffect, useState } from 'react';
import type { PartEcn, PartMasterFields } from './generated/types.gen';
import { readBomWorkspace } from './engineeringWorkspaceClient';
import { partFieldLabels, partFieldNames, partFieldValue } from './partMasterChanges';
import { PartReviewEvidence } from './PartReviewEvidence';

export function PartSourceReview({
  prior,
  current,
  onReview,
  reviewing,
}: {
  prior: PartEcn;
  current: PartMasterFields;
  onReview?: () => void;
  reviewing?: boolean;
}) {
  const { before, proposed } = prior;
  if (!before) return null;
  const changed = partFieldNames.filter((name) => before[name] !== current[name]);
  const conflicts = changed.filter(
    (name) => before[name] !== proposed[name] && proposed[name] !== current[name],
  );
  return (
    <section className="part-evidence" aria-label="Master comparison">
      <h3>Master changed since Preliminary {prior.revision}</h3>
      <table className="part-master-comparison">
        <thead>
          <tr>
            <th scope="col">Field</th>
            <th scope="col">Original</th>
            <th scope="col">Preliminary</th>
            <th scope="col">Current master</th>
          </tr>
        </thead>
        <tbody>
          {partFieldNames.map((key) => (
            <tr key={key}>
              <th scope="row">{partFieldLabels[key]}</th>
              <td>{partFieldValue(key, before[key])}</td>
              <td>{partFieldValue(key, proposed[key])}</td>
              <td>
                {changed.includes(key) ? (
                  <strong>{partFieldValue(key, current[key])}</strong>
                ) : (
                  partFieldValue(key, current[key])
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!changed.length && (
        <p>The source revision changed. The displayed master fields stayed the same.</p>
      )}
      {!!conflicts.length && (
        <p>
          Both records changed {conflicts.map((key) => partFieldLabels[key]).join(', ')}.
          {onReview && ' The current master value is kept unless you edit it again.'}
        </p>
      )}
      {prior.review && (prior.review.total_matches > 0 || prior.review.impacts.length > 0) && (
        <details>
          <summary>Original review and quantities</summary>
          <PartReviewEvidence review={prior.review} before={before} proposed={proposed} />
        </details>
      )}
      {onReview &&
        (reviewing ? (
          <p role="status">
            Reviewing the current master. Check the fields and any updated quantities before saving.
          </p>
        ) : (
          <>
            <p>
              Keep the latest master values and carry over your other edits. The original review
              stays on file.
            </p>
            <button type="button" data-part-start className="settings-button" onClick={onReview}>
              Review current master
            </button>
          </>
        ))}
    </section>
  );
}

export function PriorPartReview({
  authority,
  draft,
}: {
  authority: Parameters<typeof readBomWorkspace>[0];
  draft: PartEcn;
}) {
  const [open, setOpen] = useState(false);
  const [prior, setPrior] = useState<PartEcn>();
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!open || !draft.rebased_from) return;
    const task = new AbortController();
    void readBomWorkspace(
      authority,
      {
        action: 'part_detail',
        part_number: draft.part_number,
        proposal_id: draft.rebased_from,
      },
      task.signal,
    )
      .then(({ draft: original }) => {
        if (task.signal.aborted) return;
        if (
          !original?.before ||
          original.proposal_id !== draft.rebased_from ||
          original.part_number !== draft.part_number ||
          original.revision >= draft.revision
        ) {
          setError(true);
        } else {
          setPrior(original);
        }
      })
      .catch(() => {
        if (!task.signal.aborted) setError(true);
      });
    return () => task.abort();
  }, [authority, draft.part_number, draft.rebased_from, draft.revision, open]);
  if (!draft.before || !draft.rebased_from) return null;
  return (
    <details
      onToggle={(event) => {
        setError(false);
        setOpen(event.currentTarget.open);
      }}
    >
      <summary>Master changed during this ECN · review previous Preliminary</summary>
      {open &&
        (error ? (
          <p role="alert">
            Could not open the earlier Preliminary. Close and reopen this section to try again.
          </p>
        ) : prior?.proposal_id === draft.rebased_from ? (
          <PartSourceReview prior={prior} current={draft.before} />
        ) : (
          <p role="status">Opening original review…</p>
        ))}
    </details>
  );
}
