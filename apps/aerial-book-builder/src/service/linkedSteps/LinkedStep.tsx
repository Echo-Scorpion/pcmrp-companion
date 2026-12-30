import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronUp, Maximize } from 'lucide-react';
import type { SopLink } from '../generated/types.gen';
import type { LeanOwner } from '../leanClient';
import { instructionLabels } from '../instructionLabels';
import { changedRevision } from '../sopCoverWork';
import { ReferenceReader, type ReferenceParent } from '../SopLinked';
import { linkLabels } from './labels';

type Props = {
  owner: LeanOwner;
  parent: ReferenceParent;
  source: SopLink;
  language: string;
  changed?: SopLink[];
  disabled: boolean;
};

function FullScreen({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="sop-reference-screen"
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      {children}
    </dialog>
  );
}

export function LinkedStep({ owner, parent, source, language, changed, disabled }: Props) {
  const id = useId();
  const labels = instructionLabels(language);
  const words = linkLabels(labels.locale);
  const changedTo = changedRevision(source, changed);
  const [mode, show] = useState<'inline' | 'full' | 'enlarged'>();
  // Keep only the requested keys and language while switching views. Each
  // reader fetches its own approved copy with current access.
  const [trail, follow] = useState([{ link: source, requested: language }]);
  const trigger = useRef<HTMLButtonElement>(null);
  const full = useRef<HTMLButtonElement>(null);
  const summary = source.procedure_id + ' · ' + labels.revision + ' ' + source.revision;
  const expanded = mode === 'inline';
  function close() {
    const opener = expanded ? trigger.current : full.current;
    if (mode === 'enlarged') show('inline');
    else {
      show(undefined);
      follow([{ link: source, requested: language }]);
    }
    requestAnimationFrame(() => opener?.focus());
  }
  const reading = mode && (
    <ReferenceReader
      owner={owner}
      parent={parent}
      trail={trail}
      follow={follow}
      language={language}
      inline={expanded}
      back={close}
    />
  );
  return (
    <div
      className="sop-linked-step lean-stack tight"
      onKeyDown={(event) => {
        if (
          expanded &&
          event.key === 'Escape' &&
          !event.defaultPrevented &&
          event.target instanceof HTMLElement &&
          !event.target.closest('dialog')
        ) {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
      }}
    >
      <div className="lean-line">
        <strong>{summary}</strong>
        <div className="lean-actions">
          <button
            type="button"
            ref={trigger}
            aria-expanded={expanded}
            aria-controls={expanded ? id : undefined}
            aria-label={(expanded ? words.close : words.read) + ' · ' + summary}
            disabled={!expanded && disabled}
            onClick={() => (expanded ? close() : show('inline'))}
          >
            {expanded ? <ChevronUp size={16} aria-hidden /> : <ChevronDown size={16} aria-hidden />}
            {expanded ? words.close : words.read}
          </button>
          <button
            type="button"
            ref={full}
            aria-haspopup="dialog"
            disabled={disabled}
            aria-label={labels.link + ' · ' + summary}
            onClick={() => show(expanded ? 'enlarged' : 'full')}
          >
            <Maximize size={15} aria-hidden />
            {labels.link}
          </button>
        </div>
      </div>
      {changedTo && (
        <p className="sop-warning">
          {labels.changed} {labels.revision} {changedTo.revision}
        </p>
      )}
      {expanded && <div id={id}>{reading}</div>}
      {(mode === 'full' || mode === 'enlarged') && (
        <FullScreen title={words.reference + ' · ' + summary} close={close}>
          {reading}
        </FullScreen>
      )}
    </div>
  );
}
