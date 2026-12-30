import { CheckCircle2, Timer } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Author } from './Author';
import { Locale, labelFor, useLabel, type Label } from './labels';
import { LocaleChoice } from '../localization/LocaleChoice';
import { deviceLocale, languageDirection } from '../localization/locales';
import { openPhone, PhoneProblem, type Phone } from './requests';
import { resumeTransfer, type Transfer } from './transfer';

type Stage = 'pending' | 'retry' | 'active' | 'sending' | 'interrupted' | 'hidden';
type End = 'pair' | 'sent' | 'closed' | 'expired' | 'partial' | 'rejected';

function Final({ reason }: { reason: End }) {
  const t = useLabel();
  const sent = reason === 'sent';
  return (
    <section className="entry result" role="status">
      {sent && <CheckCircle2 aria-hidden />}
      <h1>{t(sent ? 'sent' : 'ended')}</h1>
      <p>{t(sent ? 'finish' : reason)}</p>
    </section>
  );
}

type Edit = { phone: Phone; until: number };
const PairedEditor = lazy(() =>
  import('../procedureMobile/Paired').catch(() => ({ default: () => <Final reason="pair" /> })),
);
function Session({
  ticket,
  end,
  edit,
}: {
  ticket: string;
  end: (reason: End) => void;
  edit: (scope: Edit) => void;
}) {
  const t = useLabel();
  const [phone, setPhone] = useState<Phone | null>(null);
  const [stage, setStage] = useState<Stage>('pending');
  const [remaining, setRemaining] = useState(0);
  const [part, setPart] = useState([0, 0]);
  const until = useRef(0);
  const connection = useRef<Phone | null>(null);
  const transfer = useRef<Transfer | null>(null);
  const pending = useRef<AbortController | null>(null);

  const connect = useCallback(async () => {
    if (document.hidden || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    const start = Date.now();
    setStage('pending');
    try {
      const previous = connection.current;
      const client = previous ?? (await openPhone(ticket, controller.signal));
      const current = previous ? await client.refresh(controller.signal) : client.view;
      controller.signal.throwIfAborted();
      if (current.edit_revision)
        return edit({ phone: client, until: start + current.remaining_seconds * 1000 });
      if (current.state === 'ready') return end('sent');
      if (current.state === 'sending' && !transfer.current) return end('partial');
      const deadline = start + current.remaining_seconds * 1000;
      until.current = until.current ? Math.min(until.current, deadline) : deadline;
      if (until.current <= Date.now()) return end('expired');
      setRemaining(Math.ceil((until.current - Date.now()) / 1000));
      connection.current = client;
      setPhone(client);
      setStage(transfer.current ? 'interrupted' : 'active');
    } catch (reason) {
      if (controller.signal.aborted) return;
      if (reason instanceof PhoneProblem && reason.locked) end('pair');
      else setStage('retry');
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  }, [ticket, end, edit]);

  useLayoutEffect(() => {
    function stop() {
      pending.current?.abort();
      pending.current = null;
    }
    function visibility() {
      if (document.hidden) {
        stop();
        setStage('hidden');
      } else if (until.current && until.current <= Date.now()) end('expired');
      else void connect();
    }
    function leave() {
      stop();
      transfer.current = null;
      connection.current = null;
      end('closed');
    }
    const timer = window.setInterval(() => {
      if (!until.current) return;
      const left = Math.ceil((until.current - Date.now()) / 1000);
      if (left <= 0) {
        stop();
        end('expired');
      } else if (!document.hidden) setRemaining(left);
    }, 1000);
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', leave);
    void connect();
    return () => {
      stop();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', leave);
    };
  }, [connect, end]);

  async function send(next?: Transfer) {
    const plan = transfer.current ?? next;
    if (!phone || !plan || pending.current || document.hidden) return;
    if (until.current <= Date.now()) return end('expired');
    const controller = new AbortController();
    pending.current = controller;
    transfer.current = plan;
    setPart([0, plan.keys.length]);
    setStage('sending');
    try {
      await resumeTransfer(phone, plan, controller.signal, (n, total) => setPart([n, total]));
      controller.signal.throwIfAborted();
      end('sent');
    } catch (reason) {
      if (controller.signal.aborted) return;
      if (reason instanceof PhoneProblem && reason.locked)
        end(reason.message === 'file' ? 'rejected' : 'pair');
      else setStage('interrupted');
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  }

  const status: Label =
    stage === 'interrupted' ? 'interrupted' : stage === 'retry' ? 'retry' : 'pending';
  return (
    <>
      {phone && stage !== 'hidden' && stage !== 'retry' && stage !== 'pending' && (
        <section className="verify">
          <div className="line">
            <strong>
              {t('code')} · {phone.view.code}
            </strong>
            <span className="timer" aria-label={t('time')}>
              <Timer aria-hidden size={17} />
              {Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, '0')}
            </span>
          </div>
          <small>{t('match')}</small>
        </section>
      )}
      {stage !== 'active' && stage !== 'hidden' && (
        <section role="status" className="entry">
          {stage === 'sending' ? (
            part[0] ? (
              <>
                <strong>
                  {t('sending')} {part[0]} {t('of')} {part[1]}
                </strong>
                <progress max={part[1]} value={part[0] - 1} aria-label={t('sending')} />
              </>
            ) : (
              t('pending')
            )
          ) : (
            <p>{t(status)}</p>
          )}
          {stage === 'retry' && (
            <button className="primary" type="button" onClick={() => void connect()}>
              {t('check')}
            </button>
          )}
          {stage === 'interrupted' && (
            <button className="primary" type="button" onClick={() => void send()}>
              {t('retrySend')}
            </button>
          )}
          {(stage === 'interrupted' || stage === 'retry') && (
            <button type="button" onClick={() => end('closed')}>
              {t('clear')}
            </button>
          )}
        </section>
      )}
      {phone && (
        <div hidden={stage !== 'active'}>
          <Author view={phone.view} start={(plan) => void send(plan)} close={() => end('closed')} />
        </div>
      )}
    </>
  );
}

export function CaptureApp({ ticket }: { ticket: string | null }) {
  const [language, choose] = useState(() => deviceLocale(navigator.language));
  const [ended, end] = useState<End | null>(ticket ? null : 'pair');
  const [paired, edit] = useState<Edit>();
  useEffect(() => {
    document.documentElement.lang = language;
    document.documentElement.dir = languageDirection(language);
    document.documentElement.classList.add('staff-locale');
  }, [language]);
  return (
    <Locale.Provider value={language}>
      <header>
        <strong>
          UTEM <span> / {labelFor(language, 'capture')}</span>
        </strong>
        <LocaleChoice
          label={labelFor(language, 'language')}
          language={language}
          choose={choose}
          numericPair
          compact
        />
      </header>
      {paired && ticket && !ended ? (
        <Suspense fallback={<main role="status">{labelFor(language, 'pending')}</main>}>
          <PairedEditor {...paired} language={language} ticket={ticket} end={end} />
        </Suspense>
      ) : (
        <main autoCorrect="off">
          {ended || !ticket ? (
            <Final reason={ended ?? 'pair'} />
          ) : (
            <Session ticket={ticket} end={end} edit={edit} />
          )}
        </main>
      )}
    </Locale.Provider>
  );
}
