import { Smartphone } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useUiText } from '../interfaceLanguage';
import { LeanProblem, LeanQr } from '../LeanShared';
import { room } from '../procedureMediaStudio/sequence';
import { LocalPreview } from '../procedureMediaStudio/LocalPreview';
import { usePhone, type PhoneProps } from './usePhone';
import { usePhoneWording } from './PhoneWording';
import './phone.css';

type Visit = PhoneProps & { close: () => void };

export function PhoneCapture(props: PhoneProps) {
  const t = useUiText();
  const [show, open] = useState(false);
  if (!props.owner.supervise) return null;
  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        disabled={props.disabled}
        onClick={() => open(true)}
      >
        <Smartphone size={16} aria-hidden />
        {props.openSaved ? t('Edit on phone') : t('Record from phone')}
      </button>
      {show && createPortal(<Pairing {...props} close={() => open(false)} />, document.body)}
    </>
  );
}

function Pairing(props: Visit) {
  const t = useUiText();
  const { draft, close, stepAt } = props;
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const { at, available } = room(draft);
  const edit = !!props.openSaved;
  const [target, choose] = useState<number | null>(
    at === 0 || stepAt === undefined ? null : stepAt,
  );
  const [discard, ask] = useState(false);
  const {
    pair,
    state,
    packet,
    wording,
    remaining,
    added,
    saved,
    busy,
    error,
    progress,
    check,
    finish,
    stale,
    unavailable,
  } = usePhone(props);
  const selected = target === null ? null : draft.steps[target];
  const expired = remaining === 0;
  const show = !!pair && !!state && !expired && !stale && !discard && !added;
  const review = usePhoneWording(
    show && !edit && !busy ? packet : undefined,
    pair?.scope,
    selected ?? undefined,
    wording,
  );
  function leave() {
    if (busy) return;
    if (!pair) close();
    else if (added || expired || saved) finish(false);
    else ask(true);
  }
  useLayoutEffect(() => {
    const panel = dialog.current!;
    panel.showModal();
    return () => panel.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="lean-area phone-pair"
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault();
        leave();
      }}
    >
      <header className="lean-line">
        <h2 id={id}>{edit ? t('Edit on phone') : t('Receive from your phone')}</h2>
        {pair && !!remaining && (
          <small>
            {t('Time left on this code')} · {Math.floor(remaining / 60)}:
            {String(remaining % 60).padStart(2, '0')}
          </small>
        )}
      </header>
      <div className="lean-stack phone-body">
        {!pair && !unavailable && (
          <>
            {edit ? (
              <>
                <strong>
                  {draft.procedure_id} · {t('Revision')} {props.source.revision} · {draft.title}
                </strong>
                <p>
                  {t(
                    'This code lets your phone edit this saved revision and its files. Saving creates a draft for review.',
                  )}
                </p>
              </>
            ) : (
              <>
                <p>
                  {t(
                    'Add instructions and files to a step or capture several new steps. Finish the draft and request approval here.',
                  )}
                </p>
                <label>
                  {t('Where should the material go?')}
                  <select
                    disabled={busy}
                    value={target ?? 'new'}
                    onChange={(e) =>
                      choose(e.target.value === 'new' ? null : Number(e.target.value))
                    }
                  >
                    {draft.steps.map((step, i) => (
                      <option key={i} value={i}>
                        {t('Step')} {i + 1}
                        {step.title ? ' · ' + step.title : ''}
                      </option>
                    ))}
                    {available > 0 && (
                      <option value="new">
                        {t('New steps at the end')} ({available})
                      </option>
                    )}
                  </select>
                </label>
              </>
            )}
            <p className="lean-caution">
              {t('A new code closes your previous phone transfer and clears its staged files.')}
            </p>
          </>
        )}
        {unavailable && (
          <p role="status">
            {t(
              'Phone capture needs an enrolled staff website. You can still choose local photos and videos in the editor.',
            )}
          </p>
        )}
        {pair && !added && (
          <strong>
            {pair.scope.procedure_id} ·{' '}
            {edit
              ? t('Revision') + ' ' + pair.scope.expected_revision
              : selected
                ? t('Step') + ' ' + pair.scope.step + (selected.title ? ' · ' + selected.title : '')
                : t('New steps at the end')}{' '}
            · {pair.scope.language}
          </strong>
        )}
        {saved ? (
          <p role="status" className="lean-confirm">
            {t('Draft saved')} · {t('Revision')} {saved}
          </p>
        ) : added ? (
          <p role="status" className="lean-confirm">
            {t('Added to your local draft. Check each step before saving.')}
          </p>
        ) : discard ? (
          <p className="lean-caution">
            {edit
              ? t('Close this code? Unsaved phone changes will be lost.')
              : t('Discard the transfer and close this code? Your draft will stay as it is.')}
          </p>
        ) : stale ? (
          <LeanProblem
            message={t('The phone destination changed. Close this code and start again.')}
          />
        ) : expired ? (
          <LeanProblem message={t('This code expired. Close it and make another one.')} />
        ) : (
          pair &&
          !state &&
          !busy &&
          !error && (
            <p role="status">
              {t('Check the phone again to show this private code or review the transfer.')}
            </p>
          )
        )}
        {show && pair && state === 'waiting' && (
          <div className="phone-scan">
            <div>
              <LeanQr grid={pair.qr} label={t('Private phone code')} />
              <strong>{pair.pair_id.slice(-4)}</strong>
            </div>
            <div className="lean-stack">
              <h3>{t('Scan with your work phone')}</h3>
              {edit ? (
                <>
                  <p>
                    {t(
                      'Sign in with the same work account. Match the four characters before opening the revision.',
                    )}
                  </p>
                  <p>{t('After saving on your phone, choose Check phone here.')}</p>
                </>
              ) : (
                <>
                  <p>
                    {t(
                      'Use the same work account on both devices. Check the last four characters before recording.',
                    )}
                  </p>
                  <p>
                    {t(
                      'On your phone, review and send the material. Then choose Check phone here.',
                    )}
                  </p>
                  <small role="status">{t('Waiting for the phone to send material.')}</small>
                </>
              )}
            </div>
          </div>
        )}
        {show && state === 'sending' && (
          <p role="status">
            {t('A transfer has started. Finish sending on the phone, then check again.')}
          </p>
        )}
        {show && packet && (
          <>
            <h3>{t('Review phone material')}</h3>
            <p>
              {t(
                'Check quantities and captions. Existing text stays in place. New steps still need an expected result.',
              )}
            </p>
            {packet.rows.map((row, i) => (
              <section className="lean-panel lean-stack" key={i}>
                <h4>
                  {t('Step')} {(target ?? at) + i + 1}
                  {row.title ? ' · ' + row.title : ''}
                </h4>
                {row.words && <p className="phone-words">{row.words}</p>}
                {review.controls(i)}
                {!!row.media?.length && (
                  <div className="phone-files">
                    {row.media.map((media, n) => (
                      <figure key={n}>
                        <LocalPreview file={packet.files[media.sha256]} alt={media.alt} />
                        <figcaption>
                          {media.alt}
                          {media.role !== 'show' &&
                            ' · ' + t(media.role === 'good' ? 'Good example' : 'Bad example')}
                        </figcaption>
                      </figure>
                    ))}
                  </div>
                )}
              </section>
            ))}
          </>
        )}
        {busy && (
          <p role="status">
            {progress ? t('Checking file part') + ' ' + progress : t('Checking phone…')}
          </p>
        )}
        <LeanProblem message={error} />
        {error && pair && (
          <p>
            {t(
              'The code may still be active. It expires within 15 minutes. A new code replaces it.',
            )}
          </p>
        )}
      </div>
      <footer className="lean-actions">
        {discard && !added ? (
          <>
            <button type="button" disabled={busy} onClick={() => ask(false)}>
              {t('Keep code open')}
            </button>
            <button type="button" disabled={busy} onClick={() => finish(false)}>
              {edit ? t('Close code') : t('Discard transfer')}
            </button>
          </>
        ) : (
          <>
            {saved && props.openSaved ? (
              <button
                type="button"
                className="lean-primary"
                disabled={busy}
                onClick={() => props.openSaved?.(saved)}
              >
                {t('Open latest draft')}
              </button>
            ) : (
              !unavailable &&
              !added &&
              !expired &&
              !stale && (
                <button
                  type="button"
                  className="lean-primary"
                  disabled={busy || review.busy}
                  onClick={() => (show && packet ? finish(true) : check(target))}
                >
                  {show && packet
                    ? t('Add to draft')
                    : pair
                      ? t('Check phone')
                      : t('Make phone code')}
                </button>
              )
            )}
            <button type="button" disabled={busy} onClick={leave}>
              {pair ? t('Close code') : t('Close')}
            </button>
          </>
        )}
        {error && pair && (
          <button type="button" disabled={busy} onClick={close}>
            {t('Close without confirming')}
          </button>
        )}
      </footer>
    </dialog>
  );
}
