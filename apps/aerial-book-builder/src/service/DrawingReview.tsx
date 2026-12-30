import type { useDrawingReview } from './useDrawingReview';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { changeBomWorkspace } from './engineeringWorkspaceClient';
import { validIndividualPart } from './individualIdentity';
import { drawingReference, sameOriginal, type DrawingAuthority } from './drawingReviewClient';
import type {
  ApproveDrawing,
  DrawingBasis,
  DrawingOriginal,
  DrawingRelease,
  DrawingReviewResult,
  PublishDrawing,
  WithdrawDrawing,
} from './generated/types.gen';

const button = 'workspace-button';

export function PartLookup({
  initial,
  published,
  onCheck,
}: {
  initial: string;
  published?: boolean;
  onCheck: (part: string) => void;
}) {
  const [value, setValue] = useState(initial);
  const part = value.trim().toUpperCase();
  const id = useId();
  return (
    <form
      className="drawing-part-lookup"
      onSubmit={(event) => {
        event.preventDefault();
        if (validIndividualPart(part)) {
          setValue(part);
          onCheck(part);
        }
      }}
    >
      <label htmlFor={id}>{published ? 'Part number' : 'Check part'}</label>
      <input
        id={id}
        placeholder="Part number"
        autoComplete="off"
        spellCheck={false}
        maxLength={256}
        value={value}
        onChange={(event) => {
          setValue(event.target.value);
          if (initial && event.target.value.trim().toUpperCase() !== initial) onCheck('');
        }}
      />
      <button className={button} disabled={!validIndividualPart(part)}>
        {published ? 'Find publication' : 'Check revision'}
      </button>
    </form>
  );
}

const printBasis: Record<DrawingRelease['print_basis'], string> = {
  explicit_exclusion: 'Print Inclusion excludes this part.',
  purchased_raw_material: 'Print Inclusion excludes this purchased raw material.',
  custom_file: 'The configured print file matches this PDF.',
  part_match: 'The part number matches this PDF.',
  multiple_matches: 'Several files match the part number. Verify the selected sheets.',
  different_file: 'The print lookup points to a different file. Check the packet before printing.',
  not_matched: 'The print lookup has no match for this PDF.',
};

export function Scope({ basis }: { basis: DrawingBasis }) {
  return (
    <p>
      {basis.description && basis.description + ' · '}
      {basis.bom_revision ? 'Approved BOM ' + basis.bom_revision : 'Captured part'}
      {' · Source revision ' + (basis.source_revision || 'unspecified')}
      {basis.effective_date && ' · Effective ' + basis.effective_date}
      {basis.serial_scope && ' · Serials ' + basis.serial_scope}
    </p>
  );
}

export function ReleaseFacts({ release }: { release: DrawingRelease }) {
  return (
    <div className="drawing-facts">
      <strong>
        {release.published_at ? 'Published' : 'Approved · unpublished'} · {release.drawing_number} ·
        Rev {release.drawing_revision}
      </strong>
      <Scope basis={release.basis} />
      <p>
        {release.original.filename} · SHA-256 {release.original.sha256.slice(0, 12)}…
      </p>
      <p>
        Approved {new Date(release.approved_at).toLocaleString()}
        {release.published_at && ' · Published ' + new Date(release.published_at).toLocaleString()}
      </p>
      <p>
        {printBasis[release.print_basis]} Document preparation checks Print Inclusion separately.
      </p>
    </div>
  );
}

type Decision = 'approve_drawing' | 'publish_drawing' | 'withdraw_drawing';
const labels: Record<Decision, string> = {
  approve_drawing: 'Approve drawing',
  publish_drawing: 'Publish drawing',
  withdraw_drawing: 'Withdraw drawing',
};
const expected: Record<Decision, string> = {
  approve_drawing: 'approved',
  publish_drawing: 'published',
  withdraw_drawing: 'withdrawn',
};

function DecisionForm({
  owner,
  review,
  candidate,
  refresh,
}: {
  owner: DrawingAuthority;
  review: DrawingReviewResult;
  candidate?: DrawingOriginal;
  refresh: () => void;
}) {
  const [choice, setChoice] = useState<Decision>();
  const [number, setNumber] = useState('');
  const [revision, setRevision] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const { release, review_token: token, part_number: part } = review;
  const canApprove = candidate && (!release || !sameOriginal(candidate, release.original));
  const canPublish = release && !release.published_at && review.attention !== 'future';
  if (!token || !review.basis) return null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!choice || !token || !reason.trim() || pending.current) return;
    const common = { part_number: part, review_token: token, reason: reason.trim() };
    const command: ApproveDrawing | PublishDrawing | WithdrawDrawing | null =
      choice === 'approve_drawing'
        ? canApprove && candidate && number.trim() && revision.trim()
          ? {
              ...common,
              action: choice,
              drawing_number: number.trim(),
              drawing_revision: revision.trim(),
              original: drawingReference(candidate),
            }
          : null
        : choice === 'publish_drawing'
          ? canPublish && release
            ? { ...common, action: choice, original: drawingReference(release.original) }
            : null
          : { ...common, action: choice };
    if (!command) return;
    const stop = new AbortController();
    pending.current = stop;
    setBusy(true);
    try {
      const result = await changeBomWorkspace(owner, command, stop.signal);
      stop.signal.throwIfAborted();
      if (
        result.status !== expected[choice] ||
        result.parents.length !== 1 ||
        result.parents[0] !== part
      )
        throw new Error();
      refresh();
    } catch {
      if (!stop.signal.aborted) setFailed(true);
    } finally {
      if (!stop.signal.aborted) setBusy(false);
      pending.current = null;
    }
  }
  if (failed)
    return (
      <p role="alert">
        Could not confirm this decision. Check the current revision before trying again.{' '}
        <button className={button} onClick={refresh}>
          Check again
        </button>
      </p>
    );
  if (!choice)
    return (
      <div className="drawing-review-actions">
        {canApprove && (
          <button className={button} onClick={() => setChoice('approve_drawing')}>
            Review selected PDF
          </button>
        )}
        {canPublish && (
          <button className={button} onClick={() => setChoice('publish_drawing')}>
            Review publication
          </button>
        )}
        {(release || review.attention === 'recheck') && (
          <button className={button} onClick={() => setChoice('withdraw_drawing')}>
            Review withdrawal
          </button>
        )}
        {!candidate && !release && <p>Select and inspect the PDF to link it to this part.</p>}
      </div>
    );
  return (
    <form className="drawing-decision" onSubmit={submit}>
      <h3>
        {labels[choice]} for {part}
      </h3>
      {choice === 'approve_drawing' && candidate ? (
        <>
          <p>
            {candidate.filename} · {candidate.page_count} pages · SHA-256 {candidate.sha256}
          </p>
          {release && (
            <p>
              This replaces the prior approval and removes its publication. The new approval needs a
              separate publication decision.
            </p>
          )}
          <label>
            Drawing number
            <input
              required
              maxLength={80}
              value={number}
              onChange={(e) => setNumber(e.target.value)}
            />
          </label>
          <label>
            Drawing revision
            <input
              required
              maxLength={80}
              value={revision}
              onChange={(e) => setRevision(e.target.value)}
            />
          </label>
        </>
      ) : choice === 'publish_drawing' ? (
        <p>
          Share only the approved original shown above with authorized Companion readers. This
          grants no Vault access.
        </p>
      ) : (
        <p>
          Remove this part’s drawing approval and publication. Saved PDFs stay on their devices.
        </p>
      )}
      <label>
        Reason
        <input
          required
          value={reason}
          maxLength={512}
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
      <label>
        <input type="checkbox" required /> I checked the part, revision and scope.
      </label>
      <div className="drawing-review-actions">
        <button
          className={button}
          disabled={
            busy ||
            !reason.trim() ||
            (choice === 'approve_drawing' && (!number.trim() || !revision.trim()))
          }
        >
          {busy ? 'Saving…' : labels[choice]}
        </button>
        <button
          className={button}
          type="button"
          disabled={busy}
          onClick={() => {
            setChoice(undefined);
            setReason('');
          }}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

export function ReviewSummary({
  owner,
  read,
  candidate,
  onOpen,
}: {
  owner: DrawingAuthority;
  read: ReturnType<typeof useDrawingReview>;
  candidate?: DrawingOriginal;
  onOpen: (release: DrawingRelease) => void;
}) {
  const { result, loading, failed, refresh } = read;
  if (loading) return <p role="status">Checking approval…</p>;
  if (failed)
    return (
      <p role="status">
        Approval unavailable.{' '}
        <button className={button} onClick={refresh}>
          Check again
        </button>
      </p>
    );
  if (!result) return null;
  const { part_number: part, release, attention } = result;
  const approved = !!candidate && !!release && sameOriginal(candidate, release.original);
  return (
    <details className="drawing-review-summary" key={part}>
      <summary>
        {part} ·{' '}
        {release
          ? (approved ? 'Approved original' : 'Approved drawing') +
            ' · Rev ' +
            release.drawing_revision
          : 'No visible approval'}
        {candidate && !approved && ' · Selected PDF is a candidate'}
      </summary>
      <div>
        {release ? (
          <>
            <ReleaseFacts release={release} />
            {!approved && (
              <button className={button} onClick={() => onOpen(release)}>
                View approved PDF
              </button>
            )}
          </>
        ) : result.basis ? (
          <Scope basis={result.basis} />
        ) : (
          <p>No approved original available to this account.</p>
        )}
        {attention === 'future' && <p>Publication must wait for the effective date.</p>}
        {attention === 'withdrawn' && <p>Engineering withdrew the previous approval.</p>}
        {attention === 'recheck' && (
          <p>The original or part revision has changed. Check it before approving again.</p>
        )}
        <DecisionForm
          key={[result.review_token, candidate?.item_id, candidate?.sha256].join('/')}
          owner={owner}
          review={result}
          candidate={candidate}
          refresh={refresh}
        />
      </div>
    </details>
  );
}
