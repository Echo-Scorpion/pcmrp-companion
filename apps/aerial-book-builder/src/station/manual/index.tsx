import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { BookOpen, Download, Lock, RefreshCw, X } from 'lucide-react';
import { LanguageSwitch } from '../../handheld/Handheld';
import { useHandheld } from '../../handheld/language';
import { openTraining, type TrainingConnection } from '../requests';
import { current, read, pdfMime, saveOriginal, type Copy } from './reader';
import './manual.css';

const Pages = lazy(() => import('./Pages'));
type Session = { station: TrainingConnection; copy: Copy; task: AbortController };
type Screen = 'loading' | 'hidden' | 'failed' | 'closed';
const denied =
  'The manual changed or is unavailable. Check your connection and staff access before trying again.';

export default function StaffManual({ id }: { id: string }) {
  const { t } = useHandheld();
  const [cycle, refresh] = useState(0);
  const [view, show] = useState<Session | Screen>('loading');
  const [pending, waiting] = useState(false);
  const alive = useRef<AbortController | null>(null);
  function clear(state: Screen) {
    alive.current?.abort();
    alive.current = null;
    waiting(false);
    show(state);
  }
  useEffect(() => {
    const task = new AbortController();
    const { signal } = task;
    alive.current = task;
    let timer: number | undefined;
    const hide = () => {
      if (!signal.aborted) clear('hidden');
    };
    function visibility() {
      if (document.hidden) hide();
    }
    function schedule(session: Session) {
      if (signal.aborted) return;
      timer = window.setTimeout(() => {
        void current(session.station, id, signal, session.copy.item)
          .then(() => schedule(session))
          .catch(() => {
            if (!signal.aborted) clear('failed');
          });
      }, 30_000);
    }
    async function start() {
      const station = await openTraining(signal);
      const copy = await read(station, id, signal);
      signal.throwIfAborted();
      const session = { station, copy, task };
      schedule(session);
      show(session);
    }
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', hide);
    window.addEventListener('hashchange', hide);
    if (document.hidden) hide();
    else
      void start().catch(() => {
        if (!signal.aborted) clear('failed');
      });
    return () => {
      task.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('hashchange', hide);
    };
  }, [cycle, id]);
  async function download(session: Session) {
    const {
      copy,
      station,
      task: { signal },
    } = session;
    if (pending || !copy.item.can_export || signal.aborted) return;
    waiting(true);
    try {
      await current(station, id, signal, copy.item);
      signal.throwIfAborted();
      saveOriginal(copy);
    } catch {
      if (!signal.aborted) clear('failed');
    } finally {
      if (!signal.aborted) waiting(false);
    }
  }
  function reload() {
    clear('loading');
    refresh((value) => value + 1);
  }
  const active = typeof view === 'object' ? view : null;
  const item = active?.copy.item;
  return (
    <main className="staff-manual">
      <header>
        <strong>
          <BookOpen size={20} aria-hidden />
          {t('Manual for staff')}
        </strong>
        <LanguageSwitch />
        {view !== 'closed' && (
          <button type="button" onClick={() => clear('closed')}>
            <X size={17} aria-hidden />
            {t('Close')}
          </button>
        )}
      </header>
      {view === 'loading' && (
        <p role="status">{t('Checking your access and the approved copy…')}</p>
      )}
      {view === 'closed' && (
        <p role="status">{t('Manual closed. Scan the staff code to open it again.')}</p>
      )}
      {(view === 'failed' || view === 'hidden') && (
        <section className="staff-notice">
          <Lock size={24} aria-hidden />
          <p role="alert">
            {view === 'failed' ? t(denied) : t('Manual hidden. Check access again to reopen it.')}
          </p>
          <button type="button" className="primary" onClick={reload}>
            <RefreshCw size={17} />
            {t('Check access again')}
          </button>
        </section>
      )}
      {active && item && (
        <>
          <section className="staff-title">
            <span>
              {id} · {t('Revision')} {item.revision} · {item.station}
            </span>
            <h1>{item.title}</h1>
            <span>
              {t('Approved document')} · {item.code} · {t('Revision')} {item.document_revision}
            </span>
          </section>
          {item.file.media_type === pdfMime ? (
            <Suspense fallback={<p role="status">{t('Opening PDF…')}</p>}>
              <Pages bytes={active.copy.bytes} />
            </Suspense>
          ) : item.paragraphs?.length ? (
            <article className="staff-word">
              <strong>
                {t(
                  'Word text preview. Check the original for pictures, tables and formatting before starting work.',
                )}
              </strong>
              {item.paragraphs.map((p, i) => (
                <p key={i}>{p}</p>
              ))}
            </article>
          ) : (
            <p role="alert">
              {t(
                'This file cannot be previewed here. Open the approved original with your supervisor before working.',
              )}
            </p>
          )}
          <div className="staff-tools">
            <button type="button" disabled={pending} onClick={reload}>
              <RefreshCw size={17} aria-hidden />
              {t('Refresh')}
            </button>
            {item.can_export && (
              <button type="button" disabled={pending} onClick={() => void download(active)}>
                <Download size={17} aria-hidden />
                {pending ? t('Checking access…') : t('Download approved original')}
              </button>
            )}
          </div>
          <p className="staff-scope">
            {t('Reading this file does not sign off a task or record training.')}
          </p>
        </>
      )}
    </main>
  );
}
