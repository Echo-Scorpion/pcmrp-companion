import { Smartphone } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useUiText } from '../interfaceLanguage';
import { UiFailure } from '../interfaceLanguage/issue';
import type { LeanOwner } from '../leanClient';
import { useLeanTask } from '../leanHooks';
import { LeanProblem, LeanQr } from '../LeanShared';
import { training } from '../skillsClient';
import { skillLevels } from '../skillCoverage';
import {
  prepareOffer,
  readStatus,
  signedLink,
  type WitnessLink,
  type WitnessRecord,
} from './witness';
import '../procedurePhone/phone.css';

type Props = {
  owner: LeanOwner;
  record: WitnessRecord;
  employee: string;
  skill: string;
  disabled: boolean;
  problem: string | null;
  verification: ReactNode;
  submit: (
    signal: AbortSignal,
    pairId: string,
    progress: (text: string) => void,
  ) => Promise<unknown>;
  saved: () => void;
};

export function PhoneWitness(props: Props) {
  const t = useUiText();
  const [open, show] = useState(false);
  if (!props.owner.supervise) return null;
  return (
    <div className="lean-actions">
      <button
        type="button"
        aria-haspopup="dialog"
        disabled={props.disabled}
        onClick={() => show(true)}
      >
        <Smartphone size={16} aria-hidden />
        {t('Sign on a phone or tablet')}
      </button>
      {open && createPortal(<Review {...props} close={() => show(false)} />, document.body)}
    </div>
  );
}

function Review({
  owner,
  record,
  employee,
  skill,
  problem,
  disabled,
  verification,
  submit,
  saved,
  close,
}: Props & { close: () => void }) {
  const t = useUiText();
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const task = useLeanTask();
  const [reviewed] = useState(() => JSON.stringify(record));
  const [link, setLink] = useState<WitnessLink>();
  const [visible, display] = useState(false);
  const [unavailable, disable] = useState(false);
  const [confirmed, confirm] = useState(false);
  const [now, tick] = useState(Date.now);
  const [progress, report] = useState('');
  const visit = useRef(0);
  const stale = disabled || reviewed !== JSON.stringify(record);
  const remaining = link ? Math.max(0, Math.ceil((link.until - now) / 1000)) : null;
  const show = visible && !stale && !!remaining;
  const ready = show && link?.operator && link.trainer;
  const { assessment } = record;

  function conceal() {
    visit.current++;
    display(false);
    confirm(false);
  }
  useLayoutEffect(() => {
    const panel = dialog.current!;
    panel.showModal();
    function hidden() {
      if (document.hidden) conceal();
    }
    window.addEventListener('blur', conceal);
    window.addEventListener('pagehide', conceal);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      panel.close();
      window.removeEventListener('blur', conceal);
      window.removeEventListener('pagehide', conceal);
      document.removeEventListener('visibilitychange', hidden);
    };
  }, []);
  useLayoutEffect(() => {
    visit.current++;
  }, [stale]);
  useEffect(() => {
    if (!link) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      tick(now);
      if (now >= link.until) {
        conceal();
        clearInterval(timer);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [link]);

  function check() {
    if (problem || stale || unavailable) return;
    conceal();
    report('');
    const turn = visit.current;
    function valid(signal: AbortSignal) {
      signal.throwIfAborted();
      if (turn !== visit.current || !owner.valid() || !owner.supervise || document.hidden)
        throw new UiFailure('The phone destination changed. Close this code and start again.');
    }
    void task.run(async (signal) => {
      valid(signal);
      let current = link;
      if (!current) {
        const start = Date.now();
        const view = await training.witnessDesk(owner, { record }, signal);
        valid(signal);
        if (view.state === 'unavailable') {
          disable(true);
          return;
        }
        const { ticket_sha256, ...offered } = prepareOffer(view, record, start);
        await training.pair(
          owner,
          { action: 'open', record, pair_id: offered.pair_id, ticket_sha256 },
          signal,
        );
        setLink(offered);
        current = offered;
      }
      valid(signal);
      const start = Date.now();
      const status = await training.witnessDesk(
        owner,
        { record, pair_id: current.pair_id },
        signal,
      );
      valid(signal);
      const next = readStatus(current, status, start);
      if (next.operator && next.operator !== employee)
        throw new UiFailure('The phone destination changed. Close this code and start again.');
      tick(Date.now());
      setLink(next);
      display(true);
    });
  }

  function recordBoth() {
    const pairId = signedLink(link, record, Date.now());
    if (
      !pairId ||
      !confirmed ||
      !ready ||
      stale ||
      document.hidden ||
      !owner.valid() ||
      !owner.supervise
    )
      return;
    // Access, the original draft and both marks are rechecked by the
    // assessment transaction. A failed save requires another status check.
    conceal();
    report(t('Recording assessment…'));
    void task.run((signal) => submit(signal, pairId, report), saved);
  }

  function cancel() {
    if (task.busy) return;
    conceal();
    if (!link) return close();
    report('');
    void task.run(
      (signal) => training.pair(owner, { pair_id: link.pair_id, action: 'close' }, signal),
      close,
    );
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby={id}
      className="lean-area phone-pair"
      onCancel={(event) => {
        event.preventDefault();
        cancel();
      }}
    >
      <header className="lean-line">
        <h2 id={id}>{t('Sign on a phone or tablet')}</h2>
        {!!remaining && (
          <small>
            {t('Time left on this code')} · {Math.floor(remaining / 60)}:
            {String(remaining % 60).padStart(2, '0')}
          </small>
        )}
      </header>
      <div className="lean-stack phone-body">
        {problem ? (
          <LeanProblem message={problem} />
        ) : stale ? (
          <LeanProblem
            message={t('The phone destination changed. Close this code and start again.')}
          />
        ) : remaining === 0 ? (
          <LeanProblem message={t('This code expired. Close it and make another one.')} />
        ) : unavailable ? (
          <p role="status">
            {t('Phone signing is unavailable. Sign here or ask your administrator.')}
          </p>
        ) : (
          <>
            <section className="lean-stack tight">
              <strong>
                {employee} · {record.employee_id}
              </strong>
              <p>
                {skill} · {record.skill_id}
              </p>
              <strong>
                {t('Assessed level')} {assessment.level} · {t(skillLevels[assessment.level])}
              </strong>
              <p>
                {t('Assessed on')} {assessment.assessed_on}{' '}
                {assessment.expires_on && (
                  <>
                    · {t('Expires')} {assessment.expires_on}
                  </>
                )}
              </p>
              <p className="phone-words">{assessment.evidence}</p>
              {assessment.trainer && (
                <small>
                  {t('Trainer or provider (optional)')} · {assessment.trainer}
                </small>
              )}
              {assessment.certificate && (
                <small>
                  {t('External certificate')} · {assessment.certificate.media_type}
                </small>
              )}
            </section>
            {!link && (
              <p className="lean-caution">
                {t('A new code cancels your previous request for signatures.')}
              </p>
            )}
            {show && link?.qr && (
              <div className="phone-scan">
                <div>
                  <LeanQr grid={link.qr} label={t('Private phone code')} />
                  <strong>{link.pair_id.slice(-4)}</strong>
                </div>
                <div className="lean-stack">
                  <h3>{t('Scan with your work phone')}</h3>
                  <p>
                    {t(
                      'Use your work account on both devices. Match the code, sign together, then choose Check phone.',
                    )}
                  </p>
                </div>
              </div>
            )}
            {link && !show && !task.busy && !task.error && (
              <p role="status">
                {t('Check the phone again to show this private code or review the transfer.')}
              </p>
            )}
            {ready && link && (
              <>
                <strong className="lean-confirm" role="status">
                  {t('Both signatures received')}
                </strong>
                <p>
                  {t('Trainer signature')} · {link.trainer}
                </p>
                <p>
                  {t('Operator signature')} · {link.operator}
                </p>
                <label className="lean-check">
                  <input
                    type="checkbox"
                    checked={confirmed}
                    onChange={(e) => confirm(e.target.checked)}
                  />
                  {verification}
                </label>
              </>
            )}
          </>
        )}
        {task.busy && <p role="status">{progress || t('Checking phone…')}</p>}
        <LeanProblem message={task.error} />
        {task.error && link && (
          <p>
            {t(
              'The code may still be active. It expires within 15 minutes. A new code replaces it.',
            )}
          </p>
        )}
      </div>
      <footer className="lean-actions">
        {!stale && !problem && !unavailable && remaining !== 0 && (
          <button
            type="button"
            className="lean-primary"
            disabled={task.busy || (!!ready && !confirmed)}
            onClick={ready ? recordBoth : check}
          >
            {ready ? t('Record assessment') : link ? t('Check phone') : t('Make phone code')}
          </button>
        )}
        <button type="button" disabled={task.busy} onClick={cancel}>
          {link ? t('Close code') : t('Close')}
        </button>
        {task.error && link && (
          <button type="button" disabled={task.busy} onClick={close}>
            {t('Close without confirming')}
          </button>
        )}
      </footer>
    </dialog>
  );
}
