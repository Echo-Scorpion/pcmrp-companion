import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { validIndividualPart } from './individualIdentity';
import { reviewDrawing, type DrawingAuthority } from './drawingReviewClient';
import { compareVaultDrawing, type VaultMatch } from './vaultDrawing';
import type { DrawingRelease } from './generated/types.gen';
import type { VaultDetail } from './vaultDetail';
import type { VaultBrowserSession } from './vaultSession';

const outcome: Record<VaultMatch, string> = {
  matches: 'Revision matches the Companion drawing',
  different: 'Different revision',
  unknown: 'Vault revision unavailable',
  incomplete: 'Load all readable properties before comparing.',
  unlinked: 'Unlinked file. The part and drawing properties do not establish a unique match.',
};

export default function VaultDrawingComparison({
  detail,
  owner,
  session,
  initialPart,
  remember,
  busy,
}: {
  detail: VaultDetail;
  owner: DrawingAuthority;
  session: VaultBrowserSession;
  initialPart: string;
  remember: (part: string) => void;
  busy: boolean;
}) {
  const field = useId();
  const [value, setValue] = useState(initialPart);
  const [release, setRelease] = useState<DrawingRelease>();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const request = useRef<AbortController | null>(null);
  const part = value.trim().toUpperCase();
  const complete = detail.coverage === 'complete' && !detail.more;
  const { subject } = detail;
  useEffect(() => () => request.current?.abort(), [detail]);
  async function compare(event: FormEvent) {
    event.preventDefault();
    if (busy || pending || !complete || !validIndividualPart(part)) return;
    request.current?.abort();
    const stop = new AbortController();
    request.current = stop;
    setRelease(undefined);
    setMessage('');
    setPending(true);
    function current() {
      const state = session.get();
      return (
        !stop.signal.aborted &&
        !state.busy &&
        !state.masked &&
        state.status === 'ready' &&
        state.inspection?.detail === detail
      );
    }
    try {
      const checked = session.check();
      if (!checked) return;
      await checked;
      if (!current()) return;
      // Only the number typed into the Companion field leaves the comparison.
      // Never send Vault properties, revision, file, folder or sign-in to the service.
      const result = await reviewDrawing(owner, part, stop.signal, false);
      if (!current()) return;
      remember(part);
      if (result.release) setRelease(result.release);
      else setMessage('No approved drawing visible for this part.');
    } catch {
      if (current())
        setMessage('Could not verify the Companion approval. Check access and try again.');
    } finally {
      if (!stop.signal.aborted) setPending(false);
    }
  }
  return (
    <details className="vault-comparison">
      <summary>Compare with Companion</summary>
      <p>
        Enter a Companion part number. The comparison uses the exact Part Number and Drawing Number
        text properties on this version.
      </p>
      {complete ? (
        <form onSubmit={compare}>
          <label htmlFor={field}>Companion part number</label>
          <div>
            <input
              id={field}
              value={value}
              autoComplete="off"
              spellCheck={false}
              maxLength={256}
              onChange={(e) => {
                request.current?.abort();
                setValue(e.target.value);
                setRelease(undefined);
                setMessage('');
                setPending(false);
              }}
            />
            <button type="submit" disabled={busy || pending || !validIndividualPart(part)}>
              {pending ? 'Checking…' : 'Compare'}
            </button>
          </div>
        </form>
      ) : (
        <p>
          {detail.more
            ? outcome.incomplete
            : 'Comparison unavailable because Vault could not return all properties.'}
        </p>
      )}
      {message && <p role="status">{message}</p>}
      {release && complete && (
        <div role="status">
          <strong>{outcome[compareVaultDrawing(detail, release)]}</strong>
          <dl>
            <div>
              <dt>Vault · Version {subject.version}</dt>
              <dd>
                Rev {subject.revision || 'unknown'} · {subject.state || 'Unknown lifecycle'}
              </dd>
            </div>
            <div>
              <dt>Companion · {release.part_number}</dt>
              <dd>
                {release.drawing_number} · Rev {release.drawing_revision} ·{' '}
                {release.published_at ? 'Published' : 'Approved, unpublished'}
              </dd>
            </div>
          </dl>
          <small>
            A revision match does not authorize printing or verify identical file contents.
          </small>
        </div>
      )}
    </details>
  );
}
