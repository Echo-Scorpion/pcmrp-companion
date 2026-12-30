import { useLayoutEffect, useRef, useState } from 'react';
import { FilePlus2 } from 'lucide-react';
import { ControlledProblem } from '../controlledClient';
import type { LibraryClient, LibraryItem, LibraryPreview, LibraryScope } from '../linkedLibrary';
import { useControlledTask } from '../useControlledTask';
import { bindCopy, identifyCopy, type CheckAccess, type LinkedCopy } from './linkedFile';

type Start = (copy: LinkedCopy) => void;
export type CopyOffer = { check: CheckAccess; start: Start } | string;
type Location = { practice: boolean; folder: string; onDenied: () => void };

export function CopyConfirmation({
  copy,
  practice,
  folder,
  start,
  cancel,
  onDenied,
}: Location & { copy: LinkedCopy; start: Start; cancel: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [confirmed, confirm] = useState(false);
  const { run, busy, error } = useControlledTask();
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  function proceed() {
    if (!confirmed || busy || error) return;
    void run(async (signal) => {
      try {
        await copy.read(signal);
        signal.throwIfAborted();
        start(copy);
      } catch (problem) {
        if (
          !signal.aborted &&
          problem instanceof ControlledProblem &&
          problem.code === 'library-denied'
        )
          onDenied();
        else throw problem;
      }
    });
  }
  return (
    <dialog
      ref={dialog}
      onCancel={cancel}
      className="lk-decision lk-copy"
      aria-labelledby="lk-copy-title"
    >
      <h2 id="lk-copy-title">Start a controlled copy?</h2>
      <p>{folder}</p>
      <strong>{copy.name}</strong>
      <details>
        <summary>Verify file details</summary>
        <p>{copy.file.byte_length.toLocaleString()} bytes · SHA-256</p>
        <code>{copy.file.sha256}</code>
      </details>
      <p>
        {practice
          ? 'Review sends a private copy of this real file to UTEM-Practice.'
          : 'Review sends a private copy to Documents.'}{' '}
        Approval is separate. The original stays unchanged.
      </p>
      <label>
        <input
          type="checkbox"
          checked={confirmed}
          disabled={busy || !!error}
          onChange={(event) => confirm(event.target.checked)}
        />
        I checked this file and may keep a copy with this filename.
      </label>
      {error && <p role="alert">{error}</p>}
      <footer>
        <button type="button" className="workspace-button" onClick={cancel}>
          Cancel
        </button>
        <button
          type="button"
          className="workspace-button lk-primary"
          disabled={!confirmed || busy || !!error}
          onClick={proceed}
        >
          {busy ? 'Checking file…' : 'Continue to new document'}
        </button>
      </footer>
    </dialog>
  );
}

export function ControlledCopy({
  client,
  item,
  scope,
  preview,
  offer,
  disabled,
  ...location
}: Location & {
  client: LibraryClient;
  scope: LibraryScope;
  item: LibraryItem;
  preview: LibraryPreview;
  offer: CopyOffer;
  disabled: boolean;
}) {
  const [copy, select] = useState<LinkedCopy>();
  const trigger = useRef<HTMLButtonElement>(null);
  const { run, busy, error } = useControlledTask();
  if (typeof offer === 'string') return <small>{offer}</small>;
  function prepare(check: CheckAccess) {
    void run(async (signal) => {
      const identity = await identifyCopy(item, preview);
      signal.throwIfAborted();
      select(bindCopy(identity, scope, item, client.preview, check));
    });
  }
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="workspace-button"
        disabled={busy || disabled}
        onClick={() => prepare(offer.check)}
      >
        <FilePlus2 size={16} />
        {busy ? 'Checking file…' : 'Start controlled copy'}
      </button>
      {error && <small role="alert">{error}</small>}
      {copy && (
        <CopyConfirmation
          {...location}
          start={offer.start}
          copy={copy}
          cancel={() => {
            select(undefined);
            requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
          }}
        />
      )}
    </>
  );
}
