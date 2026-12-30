import { useHandheld } from '../handheld/language';
import { LanguageSwitch } from '../handheld/Handheld';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  FileText,
  FolderOpen,
  LockKeyhole,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { PublicGuide, PublicItem } from '../service/generated/types.gen';
import { changed, fetchGuide, noAccess, type Entry } from './reader';
import { Steps } from './Steps';
import './posted.css';

const Pdf = lazy(() => import('./Pdf'));
type Visit = Entry & { language?: string; session?: string };
type Loaded = {
  visit: Visit;
  guide: PublicGuide;
  signal: AbortSignal;
  keepCurrent: (status: PublicGuide) => boolean;
};
type Query = { visit: Visit; expected?: PublicGuide };

function sameApproval(a: PublicGuide, b: PublicGuide) {
  return (
    a.procedure_id === b.procedure_id &&
    a.revision === b.revision &&
    a.language === b.language &&
    a.watermark === b.watermark
  );
}

const locale = (language: string) => {
  try {
    return new Intl.DisplayNames([language], { type: 'language' }).of(language) ?? language;
  } catch {
    return language;
  }
};

function Collection({ guide, choose }: { guide: PublicGuide; choose: (item: PublicItem) => void }) {
  const { t } = useHandheld();
  const [value, set] = useState('');
  const items =
    guide.items?.filter((item) =>
      value
        .toLocaleLowerCase()
        .split('&')
        .every((q) => item.title.toLocaleLowerCase().includes(q.replaceAll('*', '').trim())),
    ) ?? [];
  return (
    <section className="pg-folders">
      <label>
        {t('Find an instruction')}{' '}
        <input
          type="search"
          placeholder={t('Try gauge or clip & gauge')}
          value={value}
          onChange={(e) => set(e.target.value)}
        />
      </label>
      {items.length ? (
        items.map((item) => (
          <button key={item.token} type="button" onClick={() => choose(item)}>
            <FileText aria-hidden size={22} />
            <span>
              <strong>{item.title}</strong>
              <small>
                {t('Revision')} {item.revision}
                {item.protected ? ' · ' + t('Password required') : ''}
              </small>
            </span>
          </button>
        ))
      ) : (
        <p>{t('No posted instructions match this view.')}</p>
      )}
    </section>
  );
}

function Unlock({ retry, attempted }: { retry: (password: string) => void; attempted: boolean }) {
  const { t } = useHandheld();
  const [secret, set] = useState('');
  return (
    <form
      className="pg-unlock"
      onSubmit={(e) => {
        e.preventDefault();
        if (secret) {
          retry(secret);
          set('');
        }
      }}
    >
      <LockKeyhole size={28} aria-hidden />
      <h1>{t('Open a protected guide')}</h1>
      <p>{t('Use the visitor password your supervisor gave you.')}</p>
      {attempted && <p role="alert">{t('Check the visitor password and try again.')}</p>}
      <label>
        {t('Visitor password')}
        <input
          type="password"
          maxLength={128}
          value={secret}
          onChange={(e) => set(e.target.value)}
          autoComplete="off"
          required
        />
      </label>
      <button type="submit" disabled={!secret} className="pg-primary">
        {t('Open guide')}
      </button>
    </form>
  );
}

function Guide({
  loaded,
  open,
  leave,
}: {
  loaded: Loaded;
  open: (target: Visit) => void;
  leave: (s: string) => void;
}) {
  const { t } = useHandheld();
  const { guide, visit } = loaded;
  return (
    <>
      <section className="pg-head">
        <div>
          <span className="pg-kicker">
            {guide.procedure_id ? (
              <>
                <ShieldCheck size={17} aria-hidden />
                {guide.procedure_id} · {t('Revision')} {guide.revision}
              </>
            ) : (
              <>
                <FolderOpen size={18} aria-hidden />
                {t('Posted instructions')}
              </>
            )}
          </span>
          <h1 lang={guide.language ?? undefined}>{guide.title}</h1>
        </div>
        <div className="pg-tools">
          {guide.languages && guide.languages.length > 1 && (
            <label>
              {t('Guide language')}
              <select
                value={guide.language ?? ''}
                onChange={(event) => open({ ...visit, language: event.target.value })}
              >
                {guide.languages.map((code) => (
                  <option key={code} value={code}>
                    {locale(code)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {guide.status === 'pdf' && (
            <button onClick={() => open({ ...visit, view: 'steps' })}>{t('Step by step')}</button>
          )}
          {guide.status === 'steps' && guide.printable && (
            <button onClick={() => open({ ...visit, view: 'pdf' })}>
              <FileText aria-hidden size={17} />
              {t('Live PDF')}
            </button>
          )}
        </div>
      </section>
      {guide.watermark && <p className="pg-warning">{guide.watermark}</p>}
      {guide.status === 'folder' ? (
        <Collection guide={guide} choose={(item) => open({ token: item.token, view: 'steps' })} />
      ) : guide.status === 'pdf' ? (
        <Suspense fallback={<p role="status">{t('Opening PDF…')}</p>}>
          <Pdf {...loaded} leave={leave} />
        </Suspense>
      ) : (
        <Steps guide={guide} visit={visit} leave={leave} />
      )}
    </>
  );
}

type Surface = {
  visit: Visit;
  error?: string;
  loading?: boolean;
  attempted?: boolean;
  locked?: boolean;
  loaded?: Loaded;
  closed?: boolean;
};

export function App({ initial }: { initial: Entry }) {
  const { t, notice: localNotice } = useHandheld();
  const [surface, show] = useState<Surface>({ visit: initial, loading: true });
  const [query, set] = useState<Query | undefined>({ visit: initial });
  const active = useRef<AbortController | undefined>(undefined);
  const pendingPassword = useRef<string | undefined>(undefined);
  const [parent, saveParent] = useState<Visit>();
  const leave = useCallback((message: string, forget = false) => {
    active.current?.abort();
    pendingPassword.current = undefined;
    set(undefined);
    if (forget || !message) saveParent(undefined);
    show((old) => ({
      visit: { token: old.visit.token, view: old.visit.view },
      error: message,
      closed: !message,
    }));
  }, []);
  const open = useCallback((visit: Visit, password?: string, expected?: PublicGuide) => {
    // Stop both polling and any PDF check before the new selection renders.
    active.current?.abort();
    show({ visit, loading: true });
    pendingPassword.current = password;
    set({ visit, expected });
  }, []);
  useEffect(() => {
    if (!query) return;
    const { visit, expected } = query;
    const token = new AbortController();
    active.current = token;
    const { signal } = token;
    let timer: number | undefined;
    let timeout: number | undefined;
    function requireReply() {
      timeout = window.setTimeout(() => {
        if (!signal.aborted) {
          token.abort();
          leave('The connection timed out. Try again.');
        }
      }, 25_000);
    }
    function fail(reason: unknown) {
      if (!signal.aborted) leave(reason instanceof Error ? reason.message : noAccess);
    }
    async function start() {
      requireReply();
      const attempted = Boolean(pendingPassword.current);
      // Pin only this automatic handoff. Subsequent refreshes still find the latest approval.
      const reading = fetchGuide(
        { ...visit, revision: expected?.revision, password: pendingPassword.current },
        signal,
      );
      pendingPassword.current = undefined;
      const current = await reading;
      if (signal.aborted) return;
      clearTimeout(timeout);
      if (current.status === 'password') {
        show({ visit: { token: visit.token, view: visit.view }, locked: true, attempted });
        return;
      }
      if (expected && (current.status !== 'steps' || !sameApproval(expected, current)))
        throw new Error(changed);
      const resolved = {
        ...visit,
        language: current.language ?? undefined,
        session: current.session ?? visit.session,
      };
      // Both a scheduled check and a download must decide against the same live visit.
      function keepCurrent(probe: PublicGuide) {
        if (signal.aborted) return false;
        if (probe.status !== 'status' || !sameApproval(current, probe)) {
          leave(changed);
          return false;
        }
        if (current.status === 'pdf' && current.printable === true && probe.printable === false) {
          open({ ...resolved, view: 'steps' }, undefined, probe);
          return false;
        }
        if (typeof probe.printable !== 'boolean' || probe.printable !== current.printable) {
          leave(changed);
          return false;
        }
        return true;
      }
      const loaded = { guide: current, visit: resolved, signal, keepCurrent };
      show({ visit: resolved, loaded });
      if (visit.view === 'folder') saveParent(resolved);
      async function check() {
        if (signal.aborted) return;
        requireReply();
        const probe = await fetchGuide(
          visit.view === 'folder' ? resolved : { ...resolved, view: 'status' },
          signal,
        );
        clearTimeout(timeout);
        if (signal.aborted) return;
        if (probe.status === 'password') {
          open({ token: visit.token, view: visit.view });
          return;
        }
        if (visit.view === 'folder') show({ visit: resolved, loaded: { ...loaded, guide: probe } });
        else if (!keepCurrent(probe)) return;
        timer = window.setTimeout(() => void check().catch(fail), 30000);
      }
      timer = window.setTimeout(() => void check().catch(fail), 30000);
    }
    void start().catch(fail);
    return () => {
      token.abort();
      clearTimeout(timeout);
      clearTimeout(timer);
    };
  }, [query, open, leave]);
  useEffect(() => {
    const hide = () => {
      if (document.hidden)
        leave('This guide was hidden. Reopen to check its latest approval.', true);
    };
    const offline = () => leave('Offline. Reconnect before using this guide.', true);
    const close = () => leave('');
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', close);
    window.addEventListener('offline', offline);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', close);
      window.removeEventListener('offline', offline);
    };
  }, [leave]);
  const { visit, loaded } = surface;
  return (
    <>
      <header className="pg-top">
        <div>
          <strong>UTEM</strong>
          <span>{t('Work instructions')}</span>
          <LanguageSwitch />
          {!surface.closed && (
            <button onClick={() => leave('')}>
              <X aria-hidden size={16} />
              {t('Close')}
            </button>
          )}
        </div>
      </header>
      <main>
        {surface.closed ? (
          <p role="status">{t('Guide closed. Scan the code to open it again.')}</p>
        ) : (
          <>
            <div className="pg-nav">
              {parent && visit.view !== 'folder' && (
                <button onClick={() => open(parent)}>
                  <ArrowLeft size={17} aria-hidden />
                  {t('Folder')}
                </button>
              )}
              {loaded && (
                <button onClick={() => open(visit)}>
                  <RefreshCw aria-hidden size={15} />
                  {t('Refresh')}
                </button>
              )}
            </div>
            {surface.loading ? (
              <p role="status">{t('Checking the current guide…')}</p>
            ) : surface.error ? (
              <section className="pg-unlock">
                <p role="alert">{localNotice(surface.error)}</p>
                <button onClick={() => open(visit)}>{t('Try again')}</button>
              </section>
            ) : surface.locked ? (
              <Unlock retry={(password) => open(visit, password)} attempted={!!surface.attempted} />
            ) : loaded ? (
              <Guide loaded={loaded} open={open} leave={leave} />
            ) : null}
            <footer>{t('For reference only. Record completed checks in Companion.')}</footer>
          </>
        )}
      </main>
    </>
  );
}
