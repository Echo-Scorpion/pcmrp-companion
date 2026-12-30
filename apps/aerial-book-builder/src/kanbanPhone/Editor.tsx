import { useEffect, useRef, useState } from 'react';
import { cardProblem } from '../service/kanbanCards';
import type { Card } from '../service/kanbanClient';
import { photoData } from '../service/leanPhoto';
import { leanLabel } from '../service/leanValues';
import { draftCard, normalizedCard, prepareSave, type SavePlan } from './draft';
import { Fields, Text } from './Fields';
import { useWords } from './labels';
import { PhoneIssue, sendCard, verifyCurrent, type PhoneView, type Notice } from './requests';
import { Review } from './Review';
import { usePrivateView } from './usePrivateView';

type Props = {
  view: PhoneView;
  saved: (result: { id: string; revision: string; review: boolean }) => void;
  restart: () => void;
  close: (issue?: Notice) => void;
};
type Preview = { plan: SavePlan; card: Card };

export function Editor({ view, saved, restart, close }: Props) {
  const { t, issue, es } = useWords();
  const [card, setCard] = useState<Card>(() => draftCard(view));
  const [note, explain] = useState('');
  const [preview, show] = useState<Preview>();
  const [pending, lock] = useState(false);
  const [confirmed, confirm] = useState(false);
  const [discard, ask] = useState(false);
  const [busy, wait] = useState<'check' | 'photo' | 'save'>();
  const [problem, warn] = useState<Notice>();
  const active = useRef<AbortController | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const privacy = usePrivateView(view, active, pending, close);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [preview, discard]);
  const error = problem === 'invalid' ? cardProblem(normalizedCard(view, card)) : undefined;
  function update(fields: Partial<Card>) {
    warn(undefined);
    setCard((previous) => ({ ...previous, ...fields }));
  }
  async function run(mode: NonNullable<typeof busy>, work: (signal: AbortSignal) => Promise<void>) {
    if (active.current || ((document.hidden || privacy.masked) && mode !== 'photo')) return;
    const controller = new AbortController();
    active.current = controller;
    wait(mode);
    warn(undefined);
    try {
      await work(controller.signal);
    } catch (error) {
      if (controller.signal.aborted) return;
      const code = error instanceof PhoneIssue ? error.code : mode === 'photo' ? 'photo' : 'retry';
      if (['switch', 'access', 'changed', 'pull', 'pending', 'expired'].includes(code)) close(code);
      else {
        if (mode === 'save' && code !== 'retry') {
          lock(false);
          confirm(false);
          show(undefined);
        }
        warn(code);
      }
    } finally {
      active.current = null;
      wait(undefined);
    }
  }
  function picture(file: File) {
    void run('photo', async (signal) => {
      const photo = await photoData(file, false);
      signal.throwIfAborted();
      update({ photo: { ...photo, alt: '' } });
    });
  }
  function inspect() {
    void run('check', async (signal) => {
      const plan = prepareSave(view, card, note);
      await verifyCurrent(view, signal);
      signal.throwIfAborted();
      confirm(false);
      show({ plan, card: normalizedCard(view, card) });
      window.scrollTo(0, 0);
    });
  }
  function submit() {
    if (!preview || (!pending && !confirmed)) return;
    const { plan } = preview;
    void run('save', async (signal) => {
      lock(true);
      const reply = await sendCard(plan, signal);
      signal.throwIfAborted();
      saved({ id: plan.cardId, revision: reply.revision, review: plan.review });
      window.scrollTo(0, 0);
    });
  }
  return (
    <>
      {privacy.masked &&
        (privacy.retry ? (
          <>
            <p role="alert">{issue('retry')}</p>
            <button type="button" onClick={() => void privacy.renew()}>
              {t('Check again')}
            </button>
          </>
        ) : (
          <p role="status">{t('Checking access…')}</p>
        ))}
      <div
        className="kp-group"
        hidden={privacy.masked}
        onInputCapture={privacy.touch}
        onPointerDownCapture={privacy.touch}
      >
        <h1 ref={heading} tabIndex={-1}>
          {view.card_id} · {view.card ? 'V' + view.version : t('New card')}
          {preview && !pending && !discard && ' · ' + t('Review card')}
        </h1>
        {pending ? (
          <>
            {!busy && (
              <>
                <p role="alert">
                  {t(
                    'The reply is uncertain. Verify the original save with the same account before making another change.',
                  )}
                </p>
                <button type="button" className="primary" onClick={submit}>
                  {t('Verify original save')}
                </button>
                <button type="button" onClick={() => close()}>
                  {t('Close')}
                </button>
              </>
            )}
          </>
        ) : discard ? (
          <>
            <p>{t('Discard unsaved changes?')}</p>
            <button type="button" onClick={() => ask(false)}>
              {t('Keep editing')}
            </button>
            <button type="button" onClick={restart}>
              {t('Discard draft')}
            </button>
          </>
        ) : (
          <fieldset disabled={!!busy}>
            {preview ? (
              <>
                <Review view={view} card={preview.card} note={note.trim()} />
                <label className="kp-confirm">
                  <input
                    type="checkbox"
                    checked={confirmed}
                    onChange={(e) => confirm(e.target.checked)}
                  />
                  {t('I checked the photo, quantities, location, supplier details and QR action.')}
                </label>
                <button type="button" className="primary" disabled={!confirmed} onClick={submit}>
                  {view.approval_required ? t('Send for review') : t('Save released card')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    show(undefined);
                    confirm(false);
                    window.scrollTo(0, 0);
                  }}
                >
                  {t('Edit details')}
                </button>
              </>
            ) : (
              <form
                className="kp-group"
                onSubmit={(event) => {
                  event.preventDefault();
                  const invalid = event.currentTarget.querySelector<HTMLInputElement>(
                    'input[aria-invalid="true"]',
                  );
                  if (invalid) {
                    invalid.focus();
                    invalid.select();
                    warn('invalid');
                    return;
                  }
                  inspect();
                }}
              >
                <Fields view={view} card={card} update={update} picture={picture} />
                <Text
                  required
                  name="Change note"
                  invalid={!!note && !leanLabel(note)}
                  value={note}
                  change={(value) => {
                    warn(undefined);
                    explain(value);
                  }}
                />
                {problem && <p role="alert">{error && !es ? error : issue(problem)}</p>}
                <button type="submit" className="primary">
                  {t('Review card')}
                </button>
              </form>
            )}
            <button
              type="button"
              className="muted"
              onClick={() => {
                ask(true);
                window.scrollTo(0, 0);
              }}
            >
              {t('Discard draft')}
            </button>
          </fieldset>
        )}
        {busy && (
          <p role="status">
            {busy === 'photo'
              ? t('Reading photo…')
              : busy === 'save'
                ? t('Saving…')
                : t('Checking card…')}
          </p>
        )}
      </div>
    </>
  );
}
