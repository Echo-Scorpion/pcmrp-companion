import { useHandheld } from '../handheld/language';
import { LanguageSwitch } from '../handheld/Handheld';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Clock3, GraduationCap, LogOut } from 'lucide-react';
import { Entry } from './Entry';
import { Lesson } from './Lesson';
import { deadline, readLink } from './keys';
import { openTraining, StationProblem, type Keys, type TrainingConnection } from './requests';
import type { StationLesson } from '../service/generated/types.gen';
import './station.css';

type Session = { initial: StationLesson; keys: Keys; station: TrainingConnection };
function link() {
  const result = readLink(window.location.hash);
  if (location.hash || location.search) history.replaceState(null, '', location.pathname);
  return result;
}
const idle = 'You are signed out. Scan your slip to continue.';
export function App() {
  const { t, notice: localNotice } = useHandheld();
  const [entry, open] = useState(link);
  const [personal, individual] = useState(Boolean(entry?.personal));
  const [desk, setDesk] = useState<string>();
  const [session, show] = useState<Session>();
  const [notice, tell] = useState('');
  const [error, warn] = useState('');
  const [count, seconds] = useState(120);
  const [left, remaining] = useState<number>();
  const [busy, working] = useState(false);
  const [cycle, renew] = useState(0);
  const task = useRef<AbortController | null>(null);
  const last = useRef(0);
  const leave = useCallback((message: string, reset = false) => {
    task.current?.abort();
    task.current = null;
    working(false);
    if (reset) setDesk(undefined);
    show(undefined);
    open(null);
    warn('');
    tell(message);
    renew((n) => n + 1);
    remaining(undefined);
  }, []);
  const complete = useCallback(
    () => leave('Course complete. Your progress is saved and you are signed out.'),
    [leave],
  );
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    last.current = Date.now();
    const tick = () => {
      const now = Date.now();
      const ms = deadline(last.current, count) - now;
      if (ms <= 0 || now < last.current) {
        last.current = now;
        leave(session || task.current ? idle : '');
        return false;
      }
      if (session) remaining(ms <= 20000 ? Math.ceil(ms / 1000) : undefined);
      return true;
    };
    function activity() {
      if (tick()) {
        last.current = Date.now();
        remaining(undefined);
      }
    }
    function away() {
      if (document.hidden) leave(session || task.current ? idle : '');
    }
    const interval = window.setInterval(tick, 1000);
    for (const event of ['pointerdown', 'keydown', 'input', 'wheel', 'touchstart']) {
      document.addEventListener(event, activity, { signal, capture: true, passive: true });
    }
    document.addEventListener('visibilitychange', away, { signal });
    window.addEventListener('pagehide', () => leave(idle, true), { signal });
    window.addEventListener(
      'hashchange',
      () => {
        const next = link();
        leave('', !!next?.desk || !!next?.personal);
        individual(Boolean(next?.personal));
        open(next);
      },
      { signal },
    );
    return () => {
      window.clearInterval(interval);
      controller.abort();
    };
  }, [count, leave, session, cycle]);
  useEffect(
    () => () => {
      task.current?.abort();
    },
    [],
  );
  async function enter(code: string) {
    if (task.current || document.hidden) return;
    tell('');
    warn('');
    const personalLink = entry?.personal;
    if (!desk && !personalLink) {
      setDesk(code);
      if (entry?.desk) open(null);
      renew((n) => n + 1);
      return;
    }
    const auth = { station: personalLink ? 'PERSONAL' : desk!, ticket: code };
    if (!personalLink) open(null);
    const controller = new AbortController();
    task.current = controller;
    const { signal } = controller;
    working(true);
    try {
      const station = await openTraining(signal);
      const initial = await station.lesson(auth, signal);
      if (!signal.aborted && !document.hidden) {
        open(null);
        show({ station, initial, keys: auth });
      }
    } catch (reason) {
      if (!signal.aborted && personalLink && reason instanceof StationProblem && reason.locked) {
        open(null);
        warn(
          'This course link is unavailable. Use your own Windows account or ask your trainer for a new link.',
        );
      } else if (!signal.aborted)
        warn(
          reason instanceof StationProblem
            ? reason.message
            : 'This station could not connect. Ask your trainer for help.',
        );
    } finally {
      if (!signal.aborted) {
        working(false);
        task.current = null;
      }
    }
  }
  const signOut = () => leave('Signed out. Your saved progress will be here next time.');
  return (
    <div className="training">
      <header>
        <div className="bar">
          <div className="brand">
            <GraduationCap aria-hidden />
            UTEM <span>{t('Training')}</span>
          </div>
          <LanguageSwitch />
          {session ? (
            <>
              <b>{session.initial.assignment.employee}</b>
              <button type="button" onClick={signOut}>
                <LogOut />
                {t('Finish and sign out')}
              </button>
            </>
          ) : (
            <label className="timeout">
              <Clock3 size={16} />
              {t('Sign out after')}
              <select value={count} onChange={(e) => seconds(Number(e.target.value))}>
                {[1, 2, 3, 5].map((n) => (
                  <option key={n} value={n * 60}>
                    {n} min
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      </header>
      {session && left != null && (
        <div role="alert" className="timeout-warning">
          {t('Signing out in')} {left} {left === 1 ? t('second.') : t('seconds.')}{' '}
          <button
            type="button"
            onClick={() => {
              last.current = Date.now();
              remaining(undefined);
            }}
          >
            {t('Keep learning')}
          </button>
        </div>
      )}
      {session ? (
        <Lesson {...session} leave={leave} complete={complete} />
      ) : (
        <main className="welcome">
          {notice && (
            <div role="status" className="coach">
              {localNotice(notice)}
            </div>
          )}
          {personal ? (
            <section className="personal-intro">
              <h1>{t('Your course link')}</h1>
              {error && <p role="alert">{localNotice(error)}</p>}
              {entry?.personal ? (
                <>
                  <p>
                    {t(
                      'Open your own course with the Windows account on this device. Check your name before you start.',
                    )}
                  </p>
                  <button
                    type="button"
                    className="primary"
                    disabled={busy}
                    onClick={() => void enter(entry.personal!)}
                  >
                    {busy ? t('Checking access…') : t('Open my course')}
                  </button>
                  <p>{t('Leaving this tab signs you out. Keep your course link private.')}</p>
                </>
              ) : (
                <p>
                  {t(
                    'Use the original link to return to this course. Ask your trainer for a new one if it has expired.',
                  )}
                </p>
              )}
            </section>
          ) : (
            <>
              <Entry
                key={cycle}
                station={!desk}
                busy={busy}
                error={error}
                preload={desk ? entry?.lesson : entry?.desk}
                onCode={(code) => void enter(code)}
                reset={() => leave('Enter a new station code to continue.', true)}
              />
              <p className="privacy">
                {t(
                  'Use a supervised device. Leaving this tab signs you out. The station stays set up until you close the page or end setup.',
                )}
              </p>
            </>
          )}
        </main>
      )}
    </div>
  );
}
