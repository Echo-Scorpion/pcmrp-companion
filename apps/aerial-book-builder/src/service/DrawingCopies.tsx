import { useEffect, useRef, useState } from 'react';
import { sameContext } from '../lib/remoteProtocol';
import { sidecarCall } from '../hooks/useSidecar';
import { readLibraryStatus } from './client';
import { validLibraryStatus } from './librarySession';
import {
  checkCopies,
  drawingReference,
  sameDrawing,
  type CheckedCopy,
  type CopyCheck,
  type DrawingAuthority,
} from './drawingReviewClient';
import type { DrawingEdition, DrawingReference } from './generated/types.gen';

const outcomes = {
  unchanged: 'Same original',
  changed: 'Library contents changed',
  superseded: 'New publication',
  ambiguous: 'More than one drawing matches. Ask Engineering.',
  missing: 'Missing from the current library',
  unverified: 'The original reference could not be verified',
  no_release: 'No current publication for this drawing',
} as const;

function Edition({
  edition,
  filename,
  original,
}: {
  edition: DrawingEdition | null;
  filename: string | null;
  original: DrawingReference;
}) {
  return (
    <div>
      {edition && (
        <strong>
          {edition.drawing_number} · Rev {edition.drawing_revision}
        </strong>
      )}
      <p>{filename || 'Filename unavailable'}</p>
      {edition && <p>Part {edition.part_number}</p>}
      <small>
        SHA-256 {original.sha256.slice(0, 12)}… · {original.byte_length.toLocaleString()} bytes
      </small>
      <details>
        <summary>File reference</summary>
        <p>Library item {original.item_id}</p>
        <p>Generation {original.generation_id}</p>
        <p>SHA-256 {original.sha256}</p>
      </details>
    </div>
  );
}

function sameComparison(a: CheckedCopy, b: CheckedCopy) {
  return (
    b.verified &&
    a.outcome === b.outcome &&
    a.current &&
    b.current &&
    sameDrawing(a.current, b.current) &&
    a.replacement?.part_number === b.replacement?.part_number &&
    a.replacement?.drawing_number === b.replacement?.drawing_number &&
    a.replacement?.drawing_revision === b.replacement?.drawing_revision
  );
}

export default function DrawingCopies({
  owner,
  active,
  lastCheck,
  onChecked,
}: {
  owner: DrawingAuthority;
  active: boolean;
  lastCheck: string;
  onChecked: (time: string) => void;
}) {
  const [attempt, setAttempt] = useState(0);
  const [checked, setChecked] = useState<CopyCheck>();
  const [message, setMessage] = useState('');
  const [failure, setFailure] = useState('');
  const [working, setWorking] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const { context, onAccessLost } = owner;
  const [visible, setVisible] = useState(!document.hidden);
  useEffect(() => {
    const visibility = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', visibility);
    return () => document.removeEventListener('visibilitychange', visibility);
  }, []);
  useEffect(() => {
    if (!active || !visible) return;
    const stop = new AbortController();
    pending.current = stop;
    const { signal } = stop;
    async function load() {
      setChecked(undefined);
      setFailure('');
      setWorking(false);
      try {
        const { data, response } = await readLibraryStatus({
          headers: { 'X-PCMRP-Contract': 'companion-v1' },
          body: {},
          signal,
        });
        signal.throwIfAborted();
        if (
          [401, 403, 426].includes(response?.status ?? 0) ||
          (data &&
            (!validLibraryStatus(data, context.instance_id) || !sameContext(context, data.context)))
        ) {
          onAccessLost();
          return;
        }
        if (!data?.configured || !data.generation_id || !data.resource_id) throw new Error();
        const next = await checkCopies(
          { context, onAccessLost },
          { resource_id: data.resource_id, generation_id: data.generation_id },
          signal,
        );
        signal.throwIfAborted();
        if (next.checked_at) onChecked(next.checked_at);
        setChecked(next);
      } catch {
        if (!signal.aborted)
          setFailure(
            'Could not check this device against the shared library. Reconnect and check again. Saved originals stay on this device.',
          );
      }
    }
    void load();
    return () => {
      stop.abort();
      pending.current = null;
      setChecked(undefined);
      setFailure('');
    };
  }, [active, visible, attempt, context, onAccessLost, onChecked]);

  async function act(row: CheckedCopy, action: 'open' | 'folder' | 'download') {
    const signal = pending.current?.signal;
    if (working || !signal || signal.aborted || !checked || !row.verified) return;
    setWorking(true);
    setMessage('');
    try {
      if (action === 'download') {
        if (!row.current || !['superseded', 'changed'].includes(row.outcome)) return;
        const check = await checkCopies(owner, checked, signal, [row.saved]);
        signal.throwIfAborted();
        if (!sameComparison(row, check.rows[0])) throw new Error();
        const result = await sidecarCall<{ available: boolean }>('service.drawing.download', {
          context,
          ...drawingReference(row.current),
        });
        signal.throwIfAborted();
        if (result.available !== true) throw new Error();
        setMessage('Saved the reviewed original separately. The earlier copy is still here.');
        setAttempt((value) => value + 1);
      } else {
        await sidecarCall('service.drawing.' + action, { context, ...drawingReference(row.saved) });
        signal.throwIfAborted();
        setMessage(action === 'open' ? 'Opened the saved original.' : 'Opened the device folder.');
      }
    } catch (err) {
      if (signal.aborted) return;
      if (String(err) === 'Shared drawing access unavailable') return onAccessLost();
      setChecked(undefined);
      setFailure(
        'The library or saved copy may have changed. Check again before using the drawing.',
      );
    } finally {
      if (!signal.aborted) setWorking(false);
    }
  }
  if (!active || !visible) return null;
  const busy = working || (!checked && !failure);
  return (
    <section className="drawing-copies" aria-label="Saved drawing review">
      <div className="drawing-review-toolbar">
        <div>
          <h2>Saved on this device</h2>
          {lastCheck && <p>Last successful check · {new Date(lastCheck).toLocaleString()}</p>}
          {checked?.observed_at && (
            <p>Library received · {new Date(checked.observed_at).toLocaleString()}</p>
          )}
        </div>
        <button
          className="workspace-button"
          disabled={busy}
          onClick={() => {
            setMessage('');
            setAttempt((value) => value + 1);
          }}
        >
          Check again
        </button>
      </div>
      <p>
        A saved original can be out of date. Keeping another revision leaves both files on this
        device.
      </p>
      {failure && <p role="alert">{failure}</p>}
      {message && <p role="status">{message}</p>}
      {busy && (
        <p role="status">
          {working ? 'Verifying the selected original…' : 'Checking saved originals…'}
        </p>
      )}
      {checked?.rows.length === 0 && (
        <p role="status">No saved copies for this account and library.</p>
      )}
      {checked?.rows.map((row) => {
        const alreadySaved =
          row.current &&
          checked.rows.some((other) => other.verified && sameDrawing(other.saved, row.current!));
        return (
          <article key={JSON.stringify(row.saved)} className="drawing-copy">
            <h3>{row.verified ? outcomes[row.outcome] : 'The saved PDF is missing or changed'}</h3>
            <section>
              <h4>Saved reference</h4>
              <Edition edition={row.edition} filename={row.filename} original={row.saved} />
              {row.verified && (
                <div className="drawing-review-actions">
                  <button
                    className="workspace-button"
                    disabled={busy}
                    onClick={() => void act(row, 'open')}
                  >
                    Open saved original
                  </button>
                  <button
                    className="workspace-button"
                    disabled={busy}
                    onClick={() => void act(row, 'folder')}
                  >
                    Show in folder
                  </button>
                </div>
              )}
            </section>
            {row.verified && row.current && (
              <section>
                <h4>{row.replacement ? 'Published drawing' : 'Shared library file'}</h4>
                <Edition
                  edition={row.replacement}
                  filename={row.current.filename}
                  original={row.current}
                />
                {!row.replacement && (
                  <p>Library comparison only. Check print approval separately.</p>
                )}
                {['changed', 'superseded'].includes(row.outcome) &&
                  (alreadySaved ? (
                    <p>Already saved on this device</p>
                  ) : (
                    <button
                      className="workspace-button"
                      disabled={busy}
                      onClick={() => void act(row, 'download')}
                    >
                      {row.replacement
                        ? 'Keep revision ' + row.replacement.drawing_revision
                        : 'Keep this file separately'}
                    </button>
                  ))}
              </section>
            )}
          </article>
        );
      })}
    </section>
  );
}
