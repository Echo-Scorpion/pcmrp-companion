import { issueText, UiFailure } from '../interfaceLanguage/issue';
import { useUiText } from '../interfaceLanguage';
import { X } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { ProcedureWritingProps } from './index';
import { reviewNotes, reviewStep, type WritingReview } from './writing';
import { WritingComparison } from './WritingComparison';
import './writing.css';

type DialogProps = ProcedureWritingProps & { close: () => void };

export function WritingDialog({ draft, files, active, close, disabled, apply }: DialogProps) {
  const t = useUiText();
  const name = useId();
  const help = useId();
  const modal = useRef<HTMLDialogElement>(null);
  const notesInput = useRef<HTMLTextAreaElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<Error>();
  const [discard, setDiscard] = useState(false);
  const hasText = !!draft.steps[active]?.instruction.trim();
  const [review, setReview] = useState<WritingReview | undefined>(() =>
    hasText ? reviewStep(draft, active) : undefined,
  );

  useLayoutEffect(() => {
    const dialog = modal.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  useLayoutEffect(() => {
    const target = discard ? keep.current : review ? heading.current : notesInput.current;
    target?.focus();
  }, [discard, review]);

  function exit() {
    if (!notes.trim()) close();
    else setDiscard(!discard);
  }

  function readNotes() {
    try {
      setReview(reviewNotes(draft, active, notes));
      setError(undefined);
    } catch (problem) {
      setError(
        problem instanceof Error ? problem : new UiFailure('Check the notes and try again.'),
      );
      notesInput.current?.focus();
    }
  }

  return (
    <dialog
      ref={modal}
      aria-labelledby={name}
      className="pw-dialog"
      onKeyDown={(event) => {
        // Radios and checkboxes are inside the editor's Save form.
        if (event.key === 'Enter' && event.target instanceof HTMLInputElement)
          event.preventDefault();
      }}
      onCancel={(event) => {
        event.preventDefault();
        exit();
      }}
    >
      <header className="lean-heading">
        <h2 ref={heading} tabIndex={-1} id={name}>
          {t('Writing assistant')}
        </h2>
        {!discard && (
          <button type="button" onClick={exit}>
            <X size={16} aria-hidden /> {t('Close')}
          </button>
        )}
      </header>
      {discard && (
        <div className="lean-body lean-stack">
          <p role="alert">{t('Discard these notes? They have not been added to the draft.')}</p>
          <div className="lean-actions">
            <button type="button" ref={keep} onClick={() => setDiscard(false)}>
              {t('Keep editing')}
            </button>
            <button type="button" onClick={close}>
              {t('Discard notes')}
            </button>
          </div>
        </div>
      )}
      <div hidden={discard}>
        {review ? (
          <WritingComparison
            draft={draft}
            files={files}
            review={review}
            disabled={disabled}
            back={() => setReview(undefined)}
            apply={(content, at) => {
              apply(content, at);
              close();
            }}
          />
        ) : (
          <div className="lean-body lean-stack">
            <div className="lean-stack tight">
              <label>
                {t('Rough notes')}
                <textarea
                  ref={notesInput}
                  rows={7}
                  value={notes}
                  autoComplete="off"
                  spellCheck={false}
                  autoCorrect="off"
                  dir="auto"
                  aria-describedby={help}
                  aria-invalid={!!error}
                  placeholder={t(
                    'Inspect the clip.\nExpected: The mark lines up with the slot.\n\nRecord the reading.',
                  )}
                  onChange={(event) => {
                    setNotes(event.target.value);
                    setError(undefined);
                  }}
                />
              </label>
              <p id={help}>
                {t('Use one line per action. Put')} <b>Warning:</b>, <b>Expected:</b> {t('or')}{' '}
                <b>Why:</b>{' '}
                {t(
                  'on separate lines with the action. Leave a blank line between steps with details.',
                )}
              </p>
            </div>
            <small>
              {t(
                'The assistant works offline. Type, paste or use approved Windows voice typing. Windows handles dictation separately.',
              )}
            </small>
            {error && (
              <p role="alert" className="lean-problem">
                {issueText(error, t)}
              </p>
            )}
            <div className="lean-actions">
              <button
                type="button"
                className="lean-primary"
                disabled={!notes.trim()}
                onClick={readNotes}
              >
                {t('Review steps')}
              </button>
              {hasText && !notes.trim() && (
                <button type="button" onClick={() => setReview(reviewStep(draft, active))}>
                  {t('Review step')} {active + 1}
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </dialog>
  );
}
