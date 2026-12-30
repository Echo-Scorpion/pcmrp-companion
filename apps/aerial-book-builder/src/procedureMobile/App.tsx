import { useContext, useEffect, useRef, useState } from 'react';
import { CheckCircle2, ClipboardPen } from 'lucide-react';
import { Locale } from '../capture/labels';
import { Handheld, LanguageSwitch } from '../handheld/Handheld';
import { HandheldContext } from '../handheld/language';
import { UiLanguageContext } from '../service/interfaceLanguage';
import type { SopReviewers } from '../service/generated/types.gen';
import { Editor } from './Editor';
import { useWords } from './labels';
import { MobileIssue, readReview, type Issue } from './requests';
import './mobile.css';

type Stage =
  | { mode: 'start' | 'closed'; issue?: Issue }
  | { mode: 'draft'; access: SopReviewers }
  | { mode: 'saved'; reference: string };

function Author() {
  const t = useWords();
  const [stage, open] = useState<Stage>({ mode: 'start' });
  const [busy, loading] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => {
    function leave() {
      active.current?.abort();
      open({ mode: 'closed' });
    }
    function changed() {
      if (!document.hidden) return;
      active.current?.abort();
      open((last) => (last.mode === 'saved' ? { mode: 'closed' } : last));
    }
    window.addEventListener('pagehide', leave);
    document.addEventListener('visibilitychange', changed);
    return () => {
      active.current?.abort();
      window.removeEventListener('pagehide', leave);
      document.removeEventListener('visibilitychange', changed);
    };
  }, []);
  async function start() {
    if (active.current || document.hidden) return;
    const task = new AbortController();
    active.current = task;
    loading(true);
    try {
      const access = await readReview(undefined, task.signal);
      task.signal.throwIfAborted();
      if (access.sites?.length === 0) return open({ mode: 'closed', issue: 'access' });
      open({ mode: 'draft', access });
    } catch (error) {
      if (!task.signal.aborted)
        open({ mode: 'closed', issue: error instanceof MobileIssue ? error.code : 'retry' });
    } finally {
      loading(false);
      active.current = null;
    }
  }
  return (
    <>
      <header>
        <strong>
          UTEM <span>· {t('private')}</span>
        </strong>
        <LanguageSwitch />
      </header>
      {stage.mode === 'draft' ? (
        <Editor
          access={stage.access}
          close={(issue) => open({ mode: 'closed', issue })}
          done={(reference) => open({ mode: 'saved', reference })}
        />
      ) : (
        <main className="mobile-draft mobile-stack">
          {stage.mode === 'saved' ? (
            <section className="mobile-panel">
              <CheckCircle2 aria-hidden />
              <h1>{t('success')}</h1>
              <strong>{stage.reference} · 1</strong>
              <p>{t('release')}</p>
              <button type="button" onClick={() => open({ mode: 'closed' })}>
                {t('close')}
              </button>
            </section>
          ) : (
            <section className="mobile-panel">
              <ClipboardPen aria-hidden />
              <h1>{t('app')}</h1>
              {stage.issue ? (
                <p role="alert">{t(stage.issue)}</p>
              ) : (
                stage.mode === 'closed' && <p role="status">{t('cleared')}</p>
              )}
              <p>{t('secure')}</p>
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => void start()}
              >
                {t(busy ? 'checking' : 'start')}
              </button>
            </section>
          )}
        </main>
      )}
    </>
  );
}

function Language() {
  const language = useContext(HandheldContext)?.language ?? 'en';
  return (
    <UiLanguageContext.Provider value={language}>
      <Locale.Provider value={language}>
        <Author />
      </Locale.Provider>
    </UiLanguageContext.Provider>
  );
}
export function ProcedureApp() {
  return (
    <Handheld>
      <Language />
    </Handheld>
  );
}
