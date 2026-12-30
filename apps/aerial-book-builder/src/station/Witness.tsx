import { useHandheld } from '../handheld/language';
import { LanguageSwitch } from '../handheld/Handheld';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { CheckCircle2, ClipboardCheck, ShieldCheck, X } from 'lucide-react';
import type { WitnessPreview, WitnessQuery, WitnessSignoff } from '../service/generated/types.gen';
import { openTraining, StationProblem, type TrainingConnection } from './requests';
import './witness.css';
type Scope = Omit<WitnessQuery, 'expected_context'>;
type Confirmed = { body: Omit<WitnessSignoff, 'expected_context'>; key: string };
type Review = { client: TrainingConnection; preview: WitnessPreview };
const done = 'Observation recorded.';
const ended = 'This sign-off is closed. Scan the live matrix to begin another observation.';
const interrupted =
  'Check the current training record before starting again. The service may already have saved it.';
const denied =
  'This observation is unavailable. Sign in as an authorized trainer and reopen the current matrix.';
const matches = (a: string, b: string) =>
  a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();

function Assessment({
  target,
  review,
  close,
  writing,
}: {
  target: Scope;
  review: Review;
  close: (note: string) => void;
  writing: (active: boolean) => void;
}) {
  const { t, notice: localNotice } = useHandheld();
  const { client, preview: info } = review;
  const [operator, who] = useState('');
  const [trainer, by] = useState('');
  const [evidence, note] = useState('');
  const [rating, rate] = useState('');
  const [approved, confirm] = useState(false);
  const [busy, wait] = useState(false);
  const [problem, warn] = useState('');
  const [saved, recover] = useState<Confirmed>();
  const current = useRef<AbortController | null>(null);
  const valid =
    !!rating &&
    matches(operator, info.employee) &&
    matches(trainer, info.trainer) &&
    !!evidence.trim() &&
    approved;
  useEffect(() => () => current.current?.abort(), []);
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!valid || current.current) return;
    const send: Confirmed = saved ?? {
      key: crypto.randomUUID(),
      body: {
        ...target,
        trainer: trainer.trim(),
        operator: operator.trim(),
        evidence: evidence.trim(),
        level: Number(rating),
        confirmed: true,
        visit: info.visit,
      },
    };
    const run = new AbortController();
    current.current = run;
    wait(true);
    writing(true);
    warn('');
    try {
      await client.witnessResult(send.body, send.key, run.signal);
      if (!run.signal.aborted) close(done);
    } catch (reason) {
      if (run.signal.aborted) return;
      if (reason instanceof StationProblem && reason.locked) {
        close(
          saved
            ? interrupted
            : reason.message.includes('another trainer')
              ? reason.message
              : denied,
        );
      } else if (!(reason instanceof StationProblem) || reason.uncertain || saved) {
        recover(send);
        warn('The reply was interrupted. Check this observation using the same reference.');
      } else {
        writing(false);
        warn('Check the level, the observation and both signatures.');
      }
    } finally {
      if (!run.signal.aborted) wait(false);
      current.current = null;
    }
  }
  return (
    <form className="witness-body" onSubmit={save} autoComplete="off">
      <span className="eyebrow">
        <ClipboardCheck aria-hidden size={17} /> {info.name} · {info.date}
      </span>
      <h1>{info.skill}</h1>
      <div className="witness-person">
        <b>{info.employee}</b>
        <span>
          {t('Target')} {info.target} · {info.levels[info.target - 1]}
        </span>
        {info.procedure_id && (
          <span>
            {info.procedure_id} · {t('Revision')} {info.procedure_revision}
          </span>
        )}
      </div>
      <fieldset disabled={busy || !!saved}>
        <label>
          {t('Level demonstrated')}
          <select
            value={rating}
            required
            onChange={(e) => {
              rate(e.target.value);
              confirm(false);
            }}
          >
            <option value="">{t('Choose a level')}</option>
            <option value="0">{t('0 · Not yet demonstrated')}</option>
            {info.levels.map((level, i) => (
              <option key={i} value={i + 1}>
                {i + 1} · {level}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('What did you observe?')}
          <textarea
            rows={3}
            value={evidence}
            required
            maxLength={1200}
            onChange={(e) => {
              note(e.target.value);
              confirm(false);
            }}
            placeholder={t('Describe the task and result.')}
          />
        </label>
        <div className="witness-signers">
          <label>
            {t('Operator signature')}
            <input
              type="text"
              autoComplete="off"
              spellCheck={false}
              placeholder={info.employee}
              value={operator}
              required
              maxLength={96}
              onChange={(e) => {
                who(e.target.value);
                confirm(false);
              }}
            />
          </label>
          <label>
            {t('Trainer signature')}
            <input
              type="text"
              autoComplete="off"
              spellCheck={false}
              placeholder={info.trainer}
              value={trainer}
              required
              maxLength={96}
              onChange={(e) => {
                by(e.target.value);
                confirm(false);
              }}
            />
          </label>
        </div>
        <p className="helper">{t('Each person types their own name as shown above.')}</p>
        {operator && !matches(operator, info.employee) && (
          <small>{t('Enter the operator name as shown on the record.')}</small>
        )}
        {trainer && !matches(trainer, info.trainer) && (
          <small>{t('Use the trainer name on the signed-in account.')}</small>
        )}
        <label className="check">
          <input type="checkbox" checked={approved} onChange={(e) => confirm(e.target.checked)} />
          {t('We both reviewed this observation.')}
        </label>
      </fieldset>
      {problem && <p role="alert">{localNotice(problem)}</p>}
      <button className="primary" disabled={busy || !valid} type="submit">
        <ShieldCheck size={17} aria-hidden />
        {busy ? t('Checking…') : saved ? t('Check saved result') : t('Record observation')}
      </button>
    </form>
  );
}

export function Witness({ target }: { target: Scope }) {
  const { t, notice: localNotice } = useHandheld();
  const [review, show] = useState<Review>();
  const [notice, tell] = useState('');
  const task = useRef<AbortController | null>(null);
  const dirty = useRef(false);
  const close = useCallback((message: string) => {
    task.current?.abort();
    show(undefined);
    tell(message);
  }, []);
  useEffect(() => {
    if (notice) return;
    const controller = new AbortController();
    task.current = controller;
    const { signal } = controller;
    const clear = () => close(dirty.current ? interrupted : ended);
    let timer: number;
    const reset = () => {
      clearTimeout(timer);
      timer = window.setTimeout(clear, 120000);
    };
    const hide = () => {
      if (document.hidden) clear();
    };
    if (document.hidden) clear();
    else
      void openTraining(signal)
        .then(async (client) => {
          const preview = await client.witness(target, signal);
          if (!signal.aborted) show({ client, preview });
        })
        .catch(() => {
          if (!signal.aborted) close(denied);
        });
    reset();
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', clear);
    window.addEventListener('keydown', reset);
    window.addEventListener('pointerdown', reset);
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', clear);
      window.removeEventListener('keydown', reset);
      window.removeEventListener('pointerdown', reset);
    };
  }, [close, notice, target]);
  return (
    <div className="training witness">
      <header>
        <div className="bar">
          <span className="brand">UTEM</span>
          <b>{t('Trainer sign-off')}</b>
          <LanguageSwitch />
          {!notice && (
            <button onClick={() => close(dirty.current ? interrupted : ended)}>
              <X size={15} aria-hidden />
              {t('Close')}
            </button>
          )}
        </div>
      </header>
      <main>
        {notice ? (
          <section className="witness-body">
            {notice === done && <CheckCircle2 aria-hidden size={32} />}
            <h1 role={notice === done || notice === ended ? 'status' : 'alert'}>
              {localNotice(notice)}
            </h1>
            {notice === done && (
              <p>{t('The live matrix will refresh automatically. You can close this page.')}</p>
            )}
          </section>
        ) : review ? (
          <Assessment
            target={target}
            review={review}
            close={close}
            writing={(pending) => {
              dirty.current = pending;
            }}
          />
        ) : (
          <p role="status">{t('Checking the current target and your sign-in…')}</p>
        )}
      </main>
    </div>
  );
}
