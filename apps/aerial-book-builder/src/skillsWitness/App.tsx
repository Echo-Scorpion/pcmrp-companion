import { CheckCircle2, Timer } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { labelFor, Locale, useLabel } from '../capture/labels';
import { PhoneProblem } from '../capture/requests';
import { LocaleChoice } from '../localization/LocaleChoice';
import { deviceLocale, languageDirection } from '../localization/locales';
import { uiText, UiLanguageContext, useUiText } from '../service/interfaceLanguage';
import { SignatureDrawing } from '../service/SignaturePad';
import { skillLevels } from '../service/skillCoverage';
import { distinctMarks, openWitness, type Marks, type WitnessSession } from './requests';
import './witness.css';

type End = 'closed' | 'expired' | 'denied' | 'sent';
type Stage = 'pending' | 'hidden' | 'active' | 'sending' | 'retry' | 'interrupted';

function Result({ reason }: { reason: End }) {
  const t = useUiText();
  const status = useLabel();
  return (
    <section role="status" className="entry result">
      {reason === 'sent' && <CheckCircle2 aria-hidden />}
      <h1>
        {reason === 'sent'
          ? t('Both signatures received')
          : reason === 'expired'
            ? t('Expired')
            : status('ended')}
      </h1>
      <p>
        {reason === 'sent'
          ? t('Choose Check phone on the computer and save the assessment there.')
          : reason === 'closed'
            ? t('Close the code in Skills to discard both signatures.')
            : reason === 'expired'
              ? status('expired')
              : t('This phone link is unavailable. Reopen the draft or make a new code.')}
      </p>
    </section>
  );
}

function Visit({ ticket, end }: { ticket: string; end: (reason: End) => void }) {
  const t = useUiText();
  const status = useLabel();
  const [stage, setStage] = useState<Stage>('pending');
  const [marks, draw] = useState<Marks>({ trainer: [], operator: [] });
  const [checked, confirm] = useState(false);
  const [view, show] = useState<WitnessSession['view']>();
  const [remaining, tick] = useState(0);
  const [checking, setChecking] = useState(false);
  const connection = useRef<WitnessSession | null>(null);
  const pending = useRef<AbortController | null>(null);
  const interrupted = useRef(false);

  const connect = useCallback(
    async (background = false) => {
      if (document.hidden || pending.current) return;
      const controller = new AbortController();
      pending.current = controller;
      if (!background) setStage('pending');
      else setChecking(true);
      try {
        const current = connection.current;
        const session = current ?? (await openWitness(ticket, controller.signal));
        if (current) await current.refresh(controller.signal);
        controller.signal.throwIfAborted();
        if (session.ready) return end('sent');
        const left = Math.ceil((session.until - Date.now()) / 1000);
        if (left <= 0) return end('expired');
        connection.current = session;
        if (!background) {
          show(session.view);
          setStage(interrupted.current ? 'interrupted' : 'active');
        }
        tick(left);
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof PhoneProblem && error.locked) end('denied');
        else setStage('retry');
      } finally {
        if (pending.current === controller) {
          pending.current = null;
          setChecking(false);
        }
      }
    },
    [ticket, end],
  );

  useLayoutEffect(() => {
    function stop() {
      pending.current?.abort();
      pending.current = null;
    }
    function changed() {
      if (document.hidden) {
        stop();
        confirm(false);
        setStage('hidden');
      } else void connect();
    }
    function leave() {
      stop();
      end('closed');
    }
    const timer = window.setInterval(() => {
      const session = connection.current;
      if (!session) return;
      const left = Math.ceil((session.until - Date.now()) / 1000);
      if (left <= 0) {
        stop();
        end('expired');
      } else if (!document.hidden) tick(left);
    }, 1000);
    document.addEventListener('visibilitychange', changed);
    window.addEventListener('pagehide', leave);
    void connect();
    return () => {
      stop();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', changed);
      window.removeEventListener('pagehide', leave);
    };
  }, [connect, end]);

  useEffect(() => {
    if (stage !== 'active') return;
    // Recheck open pages, including a code cancelled from the desktop.
    const timer = window.setInterval(() => void connect(true), 15_000);
    return () => clearInterval(timer);
  }, [connect, stage]);

  async function send() {
    const session = connection.current;
    if (
      !session ||
      document.hidden ||
      pending.current ||
      !distinctMarks(marks) ||
      !(checked || interrupted.current)
    )
      return;
    if (Date.now() >= session.until) return end('expired');
    const controller = new AbortController();
    pending.current = controller;
    interrupted.current = true;
    setStage('sending');
    try {
      await session.sign(marks, controller.signal);
      controller.signal.throwIfAborted();
      end('sent');
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof PhoneProblem && error.locked) end('denied');
      else setStage('interrupted');
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  }

  if (stage === 'hidden') return null;
  if (stage !== 'active' || !view)
    return (
      <section role="status" className="entry">
        <p>
          {stage === 'retry'
            ? status('retry')
            : stage === 'interrupted'
              ? t('The save could not be confirmed. Retry with the same details.')
              : stage === 'sending'
                ? t('Saving…')
                : status('pending')}
        </p>
        {(stage === 'retry' || stage === 'interrupted') && (
          <button className="primary" onClick={() => void connect()}>
            {t('Check again')}
          </button>
        )}
        {stage === 'interrupted' && <button onClick={() => void send()}>{t('Retry')}</button>}
        {(stage === 'interrupted' || stage === 'retry') && (
          <button onClick={() => end('closed')}>{t('Cancel')}</button>
        )}
      </section>
    );

  const valid = distinctMarks(marks);
  return (
    <>
      <section className="verify">
        <div className="line">
          <strong>
            {status('code')} · <bdi>{view.code}</bdi>
          </strong>
          <span className="timer" aria-label={status('time')}>
            <Timer size={17} aria-hidden />
            {Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, '0')}
          </span>
        </div>
        <small>
          {t('Check the code and result together. Each person draws their own signature.')}
        </small>
      </section>
      <section className="entry">
        <h1>
          <bdi>{view.skill}</bdi>
        </h1>
        <strong>
          <bdi>{view.employee}</bdi> · <bdi>{view.employee_id}</bdi>
        </strong>
        <div className="witness-level">
          <bdi>{view.level}</bdi>
          <div>
            <small>
              {t('Assessed level')} · <bdi>{view.skill_id}</bdi>
            </small>
            {t(skillLevels[view.level])}
          </div>
        </div>
        <div className="line">
          <small>
            {t('Assessed on')} <bdi>{view.assessed_on}</bdi>
          </small>
          {view.expires_on && (
            <small>
              {t('Expires')} <bdi>{view.expires_on}</bdi>
            </small>
          )}
        </div>
      </section>
      {(['trainer', 'operator'] as const).map((role) => {
        const label = t(role === 'trainer' ? 'Trainer signature' : 'Operator signature');
        const name = role === 'trainer' ? view.trainer : view.employee;
        return (
          <section className="entry witness-drawing" key={role} aria-label={label}>
            <h2>{label}</h2>
            <strong>
              <bdi>{name}</bdi>
            </strong>
            <SignatureDrawing
              t={t}
              label={label + ' · ' + name}
              value={{ name, ink: marks[role] }}
              change={({ ink }) => {
                confirm(false);
                draw((current) => ({ ...current, [role]: ink }));
              }}
            />
          </section>
        );
      })}
      {!valid && !!marks.trainer.length && !!marks.operator.length && (
        <p role="alert">{t('Ask each signer to provide their own mark.')}</p>
      )}
      <label className="witness-check">
        <input
          type="checkbox"
          disabled={!valid}
          checked={checked}
          onChange={(e) => confirm(e.target.checked)}
        />
        {t('We both reviewed this result.')}
      </label>
      <button
        className="primary wide"
        disabled={!valid || !checked || checking}
        aria-busy={checking}
        onClick={() => void send()}
      >
        {checking ? t('Checking…') : t('Send both signatures')}
      </button>
      <button className="muted wide" onClick={() => end('closed')}>
        {t('Cancel')}
      </button>
    </>
  );
}

export function WitnessApp({ ticket }: { ticket: string }) {
  const [language, choose] = useState(() => deviceLocale(navigator.language));
  const [result, end] = useState<End>();
  useEffect(() => {
    document.documentElement.lang = language;
    document.documentElement.dir = languageDirection(language);
    document.documentElement.classList.add('staff-locale');
  }, [language]);
  return (
    <UiLanguageContext.Provider value={language}>
      <Locale.Provider value={language}>
        <header>
          <strong>
            UTEM <span>/ {uiText(language)('Skills')}</span>
          </strong>
          <LocaleChoice
            label={labelFor(language, 'language')}
            language={language}
            choose={choose}
            numericPair
            compact
          />
        </header>
        <main className="witness-site" autoCorrect="off">
          {result ? <Result reason={result} /> : <Visit ticket={ticket} end={end} />}
        </main>
      </Locale.Provider>
    </UiLanguageContext.Provider>
  );
}
