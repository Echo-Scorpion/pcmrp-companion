import { useLayoutEffect, useRef, useState } from 'react';
import { Timer } from 'lucide-react';
import { useLabel } from '../capture/labels';
import type { Phone } from '../capture/requests';
import type { InterfaceLocale } from '../localization/locales';
import type { SopReviewers } from '../service/generated/types.gen';
import { UiLanguageContext, useUiText } from '../service/interfaceLanguage';
import { Editor } from './Editor';
import { useWords } from './labels';
import { openRevision, pairedLocation, type PairedSource } from './pairedSource';
import { MobileIssue, readReview, type Issue } from './requests';
import './mobile.css';

type Props = {
  phone: Phone;
  ticket: string;
  until: number;
  end: (reason: 'pair' | 'closed' | 'expired') => void;
};
type Stage =
  | { mode: 'start'; issue?: Issue }
  | { mode: 'editing'; source: PairedSource; access: SopReviewers }
  | { mode: 'saved'; revision: string };

function Session({ phone, ticket, until, end }: Props) {
  const t = useWords(),
    label = useLabel(),
    ui = useUiText();
  const [state, show] = useState<Stage>(() =>
    phone.view.saved_revision
      ? { mode: 'saved', revision: phone.view.saved_revision }
      : { mode: 'start' },
  );
  const [remaining, left] = useState(() => Math.max(0, Math.ceil((until - Date.now()) / 1000)));
  const [busy, setBusy] = useState('');
  const [hidden, hide] = useState(document.hidden);
  const active = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    function check() {
      const seconds = Math.ceil((until - Date.now()) / 1000);
      if (seconds <= 0) {
        active.current?.abort();
        end('expired');
      } else left(seconds);
    }
    function visibility() {
      active.current?.abort();
      hide(document.hidden);
      if (!document.hidden) check();
    }
    const leave = () => {
      active.current?.abort();
      end('closed');
    };
    window.addEventListener('pagehide', leave);
    document.addEventListener('visibilitychange', visibility);
    const timer = window.setInterval(check, 1000);
    check();
    return () => {
      active.current?.abort();
      clearInterval(timer);
      window.removeEventListener('pagehide', leave);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [until, end]);

  function close(issue?: Issue) {
    end(issue === 'access' ? 'pair' : issue === 'expired' ? 'expired' : 'closed');
  }
  async function begin() {
    if (active.current || document.hidden || Date.now() >= until) return;
    const task = new AbortController();
    active.current = task;
    show({ mode: 'start' });
    setBusy(t('checking'));
    try {
      const access = await readReview(undefined, task.signal, phone.view.context);
      const source = await openRevision(ticket, phone.view, task.signal, (n, count) =>
        setBusy(t('attachments') + ' · ' + n + '/' + count),
      );
      task.signal.throwIfAborted();
      pairedLocation(source.content, access);
      if (!document.hidden && Date.now() < until) show({ mode: 'editing', source, access });
    } catch (error) {
      if (task.signal.aborted) return;
      const issue = error instanceof MobileIssue ? error.code : 'retry';
      if (issue === 'access' || issue === 'expired') return close(issue);
      show({ mode: 'start', issue });
    } finally {
      active.current = null;
      setBusy('');
    }
  }
  return (
    <>
      {!hidden && (
        <section className="verify">
          <div className="line">
            <strong>
              {label('code')} · {phone.view.code}
            </strong>
            <span className="timer" aria-label={label('time')}>
              <Timer aria-hidden size={17} />
              {Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, '0')}
            </span>
          </div>
        </section>
      )}
      {state.mode === 'editing' ? (
        <Editor
          access={state.access}
          paired={state.source}
          phone={phone}
          close={close}
          done={(_, revision) => show({ mode: 'saved', revision })}
        />
      ) : (
        !hidden && (
          <main className="mobile-draft mobile-stack">
            <section className="mobile-panel">
              {state.mode === 'saved' ? (
                <>
                  <h1>
                    {t('success')} · {ui('Revision')} {state.revision}
                  </h1>
                  <p>{t('release')}</p>
                </>
              ) : (
                <>
                  <h1>{ui('Edit on phone')}</h1>
                  <p>{t('matchEdit')}</p>
                  {state.issue && (
                    <p role="alert">{t(state.issue === 'conflict' ? 'staleEdit' : state.issue)}</p>
                  )}
                  {busy ? (
                    <p role="status">{busy}</p>
                  ) : (
                    <button type="button" className="primary" onClick={() => void begin()}>
                      {t('openEdit')}
                    </button>
                  )}
                </>
              )}
              <button type="button" onClick={() => close()}>
                {t('close')}
              </button>
            </section>
          </main>
        )
      )}
    </>
  );
}

export default function Paired({ language, ...props }: Props & { language: InterfaceLocale }) {
  return (
    <UiLanguageContext.Provider value={language}>
      <Session {...props} />
    </UiLanguageContext.Provider>
  );
}
