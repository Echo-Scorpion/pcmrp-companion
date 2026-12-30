import { useHandheld } from '../handheld/language';
import { LanguageSwitch } from '../handheld/Handheld';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Check, Clock3, RefreshCw, Search, UsersRound, X } from 'lucide-react';
import type { BoardCell, PostedMatrix } from '../service/generated/types.gen';
import { readBoard, states, trainerLink, unavailable } from './boardReader';
import './board.css';

function Point({ cell, display }: { cell: BoardCell; display: PostedMatrix['display'] }) {
  const { t } = useHandheld();
  const n = cell.level;
  if (n == null) return <span className="mb-empty">{t(states[cell.state])}</span>;
  return (
    <>
      {display === 'quadrants' ? (
        <span className="mb-blocks" aria-hidden>
          {[1, 2, 4, 3].map((k) => (
            <i key={k} data-on={k <= n} />
          ))}
        </span>
      ) : (
        <strong>{display === 'percent' ? String(n * 25) + '%' : n}</strong>
      )}
      <span>{t(states[cell.state])}</span>
    </>
  );
}

function Team({ data, token }: { data: PostedMatrix; token: string }) {
  const { t } = useHandheld();
  const [filter, find] = useState('');
  const [skill, choose] = useState<number | null>(null);
  const [focus, select] = useState<{ person: number; subject: number }>();
  const modal = useRef<HTMLDialogElement>(null);
  const staff = data.people.filter((p) =>
    filter
      .toLocaleLowerCase()
      .split('&')
      .every((q) => p.name.toLocaleLowerCase().includes(q.replaceAll('*', '').trim())),
  );
  const subjects = data.subjects
    .map((s, index) => ({
      ...s,
      index,
      ready: data.people.filter((p) => p.cells[index].state === 'current').length,
    }))
    .filter((s) => skill === null || s.index === skill);
  const person = focus && data.people.find((p) => p.index === focus.person);
  const subject = focus && data.subjects[focus.subject];
  const cell = person && focus && person.cells[focus.subject];
  const url = focus && trainerLink(data.training_origin, token, focus.person, focus.subject);
  useEffect(() => {
    if (focus && cell && !modal.current?.open) modal.current?.showModal();
    if (!cell && modal.current?.open) modal.current.close();
  }, [cell, focus]);
  return (
    <>
      <div className="mb-tools">
        <label>
          <span>{t('Find a person')}</span>
          <span className="mb-filter">
            <Search aria-hidden size={16} />
            <input
              type="search"
              value={filter}
              onChange={(e) => find(e.target.value)}
              placeholder={t('Name or initials')}
            />
          </span>
        </label>
        <label>
          {t('Skill')}
          <select
            value={skill ?? ''}
            onChange={(e) => choose(e.target.value === '' ? null : Number(e.target.value))}
          >
            <option value="">{t('All skills')}</option>
            {data.subjects.map((s, i) => (
              <option value={i} key={i}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div
        className="mb-scroll"
        tabIndex={0}
        role="region"
        aria-label={t('Current training levels')}
      >
        <table>
          <thead>
            <tr>
              <th scope="col">
                {t('Team')}
                <span>
                  {staff.length} {t('shown')}
                </span>
              </th>
              {subjects.map((s) => (
                <th key={s.index} scope="col">
                  {s.name}
                  <span data-gap={!!s.minimum && s.ready < s.minimum}>
                    {s.ready} {t('of')} {data.people.length} {t('ready')}
                  </span>
                  {s.minimum && (
                    <span>
                      {t('Need')} {s.minimum}
                    </span>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {staff.map((p) => (
              <tr key={p.index}>
                <th scope="row">{p.name}</th>
                {subjects.map((s) => {
                  const point = p.cells[s.index];
                  return (
                    <td key={s.index}>
                      <button
                        type="button"
                        data-state={point.state}
                        aria-label={[
                          p.name,
                          s.name,
                          t(states[point.state]),
                          point.level == null ? '' : t('Level') + ' ' + point.level,
                        ].join(' · ')}
                        onClick={() => select({ person: p.index, subject: s.index })}
                      >
                        <Point cell={point} display={data.display} />
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        {!staff.length && (
          <p role="status">
            {t('No team members match. Check the spelling or clear your search.')}
          </p>
        )}
      </div>
      <p className="mb-note">
        {t(
          'Select a level to see what it means or record a new observation. Counts include the full team.',
        )}
      </p>
      <dialog ref={modal} onClose={() => select(undefined)} aria-labelledby="mb-title">
        {subject && person && cell && (
          <>
            <div className="mb-row">
              <b>{person.name}</b>
              <button onClick={() => modal.current?.close()} aria-label={t('Close details')}>
                <X size={20} />
              </button>
            </div>
            <h2 id="mb-title">{subject.name}</h2>
            <p>
              {t(states[cell.state])}
              {cell.level == null ? '' : ' · ' + t('Level') + ' ' + cell.level}
            </p>
            <ol>
              {data.levels.map((level, i) => (
                <li key={i} data-active={i + 1 === cell.level}>
                  {level} {i + 1 === subject.level && <b> · {t('Target')}</b>}
                  {i + 1 === cell.level && <Check aria-label={t('Current level')} size={17} />}
                </li>
              ))}
            </ol>
            {cell.state === 'unassigned' ? (
              <p>{t('Ask a supervisor to set a target in Skills.')}</p>
            ) : url ? (
              <>
                <a className="pg-primary" rel="noreferrer noopener" href={url}>
                  {t('Trainer sign-off')} <ArrowUpRight aria-hidden size={16} />
                </a>
                <p className="mb-note">
                  {t('Sign in on the staff site as a Skills supervisor. Both people must sign.')}
                </p>
              </>
            ) : (
              <p>{t('Record observations in Companion with your supervisor.')}</p>
            )}
          </>
        )}
      </dialog>
    </>
  );
}

export function Board({ token }: { token: string }) {
  const { t, notice: localNotice } = useHandheld();
  const [data, show] = useState<PostedMatrix>();
  const [busy, wait] = useState(true);
  const [error, warn] = useState('');
  const [closed, close] = useState(false);
  const request = useRef<AbortController | null>(null);
  const clear = useCallback((message: string) => {
    request.current?.abort();
    request.current = null;
    show(undefined);
    wait(false);
    warn(message);
  }, []);
  const refresh = useCallback(async () => {
    if (request.current || document.hidden) return;
    const active = new AbortController();
    request.current = active;
    wait(true);
    warn('');
    try {
      const fresh = await readBoard(token, active.signal);
      if (!active.signal.aborted) show(fresh);
    } catch (reason) {
      if (!active.signal.aborted)
        clear(
          reason instanceof Error && reason.message === unavailable
            ? unavailable
            : 'Reconnect and refresh to check the current levels.',
        );
    } finally {
      if (request.current === active) {
        request.current = null;
        wait(false);
      }
    }
  }, [clear, token]);
  useEffect(() => {
    if (closed) return;
    const hidden = () => {
      if (document.hidden) clear('This board was hidden. Refresh for the latest levels.');
    };
    const offline = () => clear('Offline. Reconnect and refresh the board.');
    const away = () => {
      clear('');
      close(true);
    };
    if (document.hidden) hidden();
    else void refresh();
    const update = setInterval(() => void refresh(), 30000);
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('offline', offline);
    window.addEventListener('pagehide', away);
    return () => {
      clearInterval(update);
      request.current?.abort();
      request.current = null;
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('offline', offline);
      window.removeEventListener('pagehide', away);
    };
  }, [refresh, closed, clear]);
  return (
    <>
      <header className="pg-top">
        <div>
          <strong>UTEM</strong>
          <span>{t('Skills')}</span>
          <LanguageSwitch />
          {!closed && (
            <button
              onClick={() => {
                clear('');
                close(true);
              }}
            >
              {t('Close')}
            </button>
          )}
        </div>
      </header>
      <main className="matrix-board">
        {closed ? (
          <p role="status">{t('Board closed. Scan the code to open it again.')}</p>
        ) : (
          <>
            <div className="mb-row">
              <span className="pg-kicker">
                <UsersRound size={18} aria-hidden /> {t('Live skills matrix')}
              </span>
              <button disabled={busy} onClick={() => void refresh()}>
                <RefreshCw size={15} aria-hidden />
                {busy ? t('Checking…') : t('Refresh')}
              </button>
            </div>
            {error && <p role="alert">{localNotice(error)}</p>}
            {data && (
              <>
                <h1>{data.name}</h1>
                <p className="mb-time">
                  <Clock3 size={15} aria-hidden />
                  {t('Checked')} {new Date(data.checked_at).toLocaleString()}
                </p>
                <Team data={data} token={token} />
              </>
            )}
          </>
        )}
      </main>
    </>
  );
}
