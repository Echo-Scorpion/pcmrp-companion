import { formatUi } from './interfaceLanguage/issue';
import { useUiText } from './interfaceLanguage';
import {
  useContext,
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  useEffectEvent,
  type KeyboardEvent,
} from 'react';
import { ArrowUpRight, BookOpen, Pin, PinOff, RefreshCw, Search, X } from 'lucide-react';
import type { Workflow } from './workspacePages';
import { WorkspaceTaskExamples, WorkspaceTaskResults } from './WorkspaceTaskResults';
import { searchKey, searchRowIndex } from './workspaceMenuKeys';
import {
  helpQuery,
  preferRecordLookup,
  searchHelp,
  type TaskSearch,
  type WorkspaceTask,
} from './workspaceTasks';
import {
  allowedShortcut,
  displayShortcut,
  queueShortcut,
  queueLabels,
  shortcutId,
  restoreShortcuts,
  toggleShortcut,
  maxPins,
  ShortcutContext,
  type Shortcut,
} from './workspaceShortcuts';
import {
  findReferences,
  readAttention,
  recordLabel,
  type RecordMatch,
  type FindResult,
} from './workspaceFinder';
import type { UserAccessResponse, ActionCount } from './generated/types.gen';
import './workspaceQuickAccess.css';

export type QuickActions = {
  storage: string;
  access: UserAccessResponse;
  onLost: () => void;
  onRecord: (match: RecordMatch) => void;
  onTask: (task: WorkspaceTask) => void;
  onShortcut: (shortcut: Shortcut) => void;
};
type Attention = { items: ActionCount[]; checked: Date } | null;
type Props = QuickActions & {
  current: Workflow;
  search: TaskSearch;
  side: boolean;
  requested: string | null;
  onRequest: (initial: string | null) => void;
};
function readPins(key: string) {
  try {
    return restoreShortcuts(window.localStorage.getItem(key));
  } catch {
    return [];
  }
}
export function WorkspaceQuickAccess({ current, requested, onRequest, side, ...actions }: Props) {
  const t = useUiText();
  const [attention, setAttention] = useState<Attention>();
  const [reload, setReload] = useState(0);
  const open = requested !== null;
  const check = useEffectEvent(async (signal: AbortSignal) => {
    try {
      const items = await readAttention(actions.access, actions.onLost, signal);
      if (!signal.aborted) setAttention({ items, checked: new Date() });
    } catch {
      if (!signal.aborted) setAttention(null);
    }
  });
  const canCheck =
    !!actions.access.systems &&
    ['approval', 'follow_up', 'ecn_review'].some((q) =>
      allowedShortcut(queueShortcut(q as ActionCount['queue']), actions.access),
    );
  const shouldCheck = canCheck && (open || attention === undefined);
  useEffect(() => {
    if (!shouldCheck) return;
    const task = new AbortController();
    const timer = setTimeout(() => void check(task.signal), open ? 0 : 3000);
    return () => {
      clearTimeout(timer);
      task.abort();
    };
  }, [shouldCheck, open, reload]);
  const total = attention?.items.reduce((sum, item) => sum + item.count, 0) ?? 0;
  return (
    <>
      <button
        type="button"
        className="workspace-nav-button workspace-quick-button"
        aria-label={t('Quick access')}
        title={formatUi(t('Find a task, page or record ({keys})'), {
          keys: side ? 'Ctrl+Shift+K' : 'Ctrl+K',
        })}
        aria-keyshortcuts={side ? 'Control+Shift+k' : 'Control+k'}
        aria-haspopup="dialog"
        onClick={() => onRequest('')}
      >
        <Search size={17} aria-hidden />
        <span>{t('Quick access')}</span>
        {!side && <kbd aria-hidden>Ctrl K</kbd>}
        {total > 0 && (
          <b aria-label={formatUi(t('{count} need attention'), { count: total })}>
            {total > 99 ? '99+' : total}
          </b>
        )}
      </button>
      {open && (
        <QuickDialog
          {...actions}
          current={current}
          initial={requested}
          onClose={() => onRequest(null)}
          canCheck={canCheck}
          attention={attention}
          refresh={() => setReload((n) => n + 1)}
        />
      )}
    </>
  );
}
function QuickDialog({
  current,
  search,
  storage,
  access,
  onLost,
  onRecord,
  onShortcut,
  initial,
  onClose,
  attention,
  canCheck,
  refresh,
}: QuickActions & {
  current: Workflow;
  search: TaskSearch;
  initial: string;
  onClose: () => void;
  attention: Attention | undefined;
  canCheck: boolean;
  refresh: () => void;
}) {
  const t = useUiText();
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const pinsContext = useContext(ShortcutContext);
  const [here] = useState<Shortcut>(() =>
    pinsContext?.current?.page === current ? pinsContext.current : { page: current },
  );
  const [pins, setPins] = useState(() => readPins(storage));
  const permitted = pins.filter((p) => allowedShortcut(p, access));
  const pinned = permitted.some((p) => shortcutId(p) === shortcutId(here));
  const [notice, setNotice] = useState('');
  const [query, setQuery] = useState(initial);
  const needle = query.trim();
  const [recordOnly, setRecordOnly] = useState(!!initial);
  const [results, setResults] = useState<{ query: string; data: FindResult }>();
  const [retry, setRetry] = useState(0);
  const helpSearch = recordOnly ? undefined : helpQuery(needle);
  const tasks = needle && !recordOnly ? search.find(needle) : [];
  // Typing a page or a question must not wait for three unrelated network
  // lookups. An identifier that doubles as a page can still be checked explicitly.
  const lookup =
    !!needle &&
    helpSearch === undefined &&
    (recordOnly || (!tasks.length && preferRecordLookup(needle)));
  const found = needle && results?.query === needle ? results.data : null;
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    field.current?.focus();
    field.current?.select();
    return () => node.close();
  }, []);
  const checkRecords = useEffectEvent((key: string, signal: AbortSignal) => {
    void findReferences(key, access, onLost, signal)
      .then((data) => {
        if (!signal.aborted) setResults({ query: key, data });
      })
      .catch(() => {
        if (!signal.aborted)
          setResults({ query: key, data: { matches: [], unavailable: ['Records'] } });
      });
  });
  useEffect(() => {
    if (!lookup) return;
    const task = new AbortController();
    const timer = setTimeout(() => checkRecords(needle, task.signal), 320);
    return () => {
      clearTimeout(timer);
      task.abort();
    };
  }, [needle, retry, lookup]);
  function changeQuery(value: string) {
    if (body.current) body.current.scrollTop = 0;
    setQuery(value);
    setResults(undefined);
    setRecordOnly(false);
  }
  function tryExample(example: string) {
    changeQuery(example);
    field.current?.focus();
  }
  function close() {
    // Native dialogs restore their opener while they are still mounted.
    dialog.current?.close();
    onClose();
  }
  function guide(value: string) {
    close();
    searchHelp(value);
  }
  function pin(choice: Shortcut) {
    const next = toggleShortcut(permitted, choice);
    if (next === permitted) {
      setNotice(t('Remove a shortcut before adding another.'));
      return;
    }
    try {
      window.localStorage.setItem(storage, JSON.stringify(next));
      setPins(next);
      setNotice(
        next.length > permitted.length
          ? t('Shortcut saved on this computer.')
          : t('Shortcut removed.'),
      );
    } catch {
      setNotice(t('This computer could not save your shortcuts.'));
    }
  }
  function visit(value: Shortcut) {
    if (!allowedShortcut(value, access)) return;
    close();
    onShortcut(value);
  }
  function keys(e: KeyboardEvent<HTMLDialogElement>) {
    const key = searchKey(e.nativeEvent, 'quick', query);
    if (!key) return;
    if (key === 'select') {
      e.preventDefault();
      field.current?.focus();
      field.current?.select();
      return;
    }
    if (key === 'dismiss') {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    const targets = Array.from(
      dialog.current?.querySelectorAll<HTMLButtonElement>('[data-quick-target]') ?? [],
    );
    const index = searchRowIndex(targets, e.target);
    if (key === 'Enter' && e.target === field.current && needle) {
      e.preventDefault();
      if (tasks.length) targets[0]?.click();
      else if (!lookup) guide(helpSearch ?? needle);
      else if (found?.matches.length === 1) targets[0].click();
      else if (found) targets[0]?.focus();
    } else if (key === 'ArrowDown' || key === 'ArrowUp') {
      e.preventDefault();
      const next =
        index < 0 && key === 'ArrowUp'
          ? targets.length - 1
          : index + (key === 'ArrowDown' ? 1 : -1);
      if (next < 0 || next >= targets.length) field.current?.focus();
      else targets[next].focus();
    }
  }
  return (
    <dialog
      ref={dialog}
      className="workspace-quick"
      onKeyDown={keys}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      aria-labelledby="quick-title"
    >
      <header>
        <h2 id="quick-title">{t('Quick access')}</h2>
        <button type="button" onClick={close} aria-label={t('Close quick access')}>
          <X size={18} />
        </button>
      </header>
      <label className="quick-search">
        <Search size={18} aria-hidden />
        <input
          ref={field}
          maxLength={256}
          aria-label={t('Find a record or page')}
          placeholder={t('Find a task, a page or a record number')}
          aria-describedby="quick-keys"
          autoComplete="off"
          spellCheck={false}
          type="search"
          value={query}
          onChange={(e) => changeQuery(e.currentTarget.value)}
        />
      </label>
      <div className="quick-body" ref={body}>
        {needle ? (
          <>
            {tasks.length > 0 && (
              <WorkspaceTaskResults
                tasks={tasks}
                current={current}
                onOpen={(task) => {
                  close();
                  search.open(task);
                }}
                onHelp={guide}
              />
            )}
            {lookup && (
              <section>
                <h3>{t('Exact records')}</h3>
                {!found && (
                  <p role="status">
                    {t('Looking up')} {needle}…
                  </p>
                )}
                {found?.matches.map((match) => (
                  <button
                    key={match.kind + ':' + match.id}
                    className="quick-row"
                    type="button"
                    data-quick-target
                    onClick={() => {
                      close();
                      onRecord(match);
                    }}
                  >
                    <span>
                      <small>{t(recordLabel[match.kind])}</small>
                      <strong>{match.number}</strong> {match.description}
                    </span>
                    <ArrowUpRight size={16} />
                  </button>
                ))}
                {found && !found.matches.length && (
                  <p role="status">
                    {found.unavailable.length
                      ? t('No exact matches in the results received.')
                      : t('No exact records found.')}
                  </p>
                )}
                {!!found?.unavailable.length && (
                  <p role="alert">
                    {t('Couldn’t check')} {found.unavailable.map(t).join(', ')}.{' '}
                    <button
                      type="button"
                      onClick={() => {
                        setResults(undefined);
                        setRetry((x) => x + 1);
                      }}
                    >
                      {t('Retry')}
                    </button>
                  </p>
                )}
              </section>
            )}
            {!tasks.length && !lookup && helpSearch === undefined && (
              <p role="status">
                {t('No matching pages. Try fewer words or look for instructions in Help.')}
              </p>
            )}
            {(!lookup || (found && !found.matches.length)) && (
              <div className="quick-alternatives">
                {!tasks.length && (
                  <button
                    type="button"
                    data-quick-target
                    aria-haspopup="dialog"
                    onClick={() => guide(helpSearch ?? needle)}
                  >
                    <BookOpen size={15} aria-hidden /> {t('Search Help')}
                    {helpSearch ? ' ' + formatUi(t('for “{query}”'), { query: helpSearch }) : ''}
                  </button>
                )}
                {!lookup && helpSearch === undefined && (
                  <button
                    type="button"
                    data-quick-target={tasks.length ? undefined : true}
                    onClick={() => {
                      setRecordOnly(true);
                      field.current?.focus();
                    }}
                  >
                    <Search size={15} aria-hidden /> {t('Look up as a record')}
                  </button>
                )}
              </div>
            )}
            {!tasks.length && !lookup && helpSearch === undefined && (
              <WorkspaceTaskExamples search={search} onChoose={tryExample} arrowTargets />
            )}
          </>
        ) : (
          <>
            <WorkspaceTaskExamples
              search={search}
              onChoose={tryExample}
              arrowTargets={!permitted.length && !attention?.items.length}
            />
            <section>
              <div className="quick-line">
                <h3>
                  {t('My shortcuts ·')} {permitted.length}/{maxPins}
                </h3>
                {allowedShortcut(here, access) && (
                  <button
                    type="button"
                    className="quick-pin"
                    onClick={() => pin(here)}
                    disabled={!pinned && permitted.length >= maxPins}
                  >
                    {pinned ? <PinOff size={15} /> : <Pin size={15} />}{' '}
                    {pinned ? t('Unpin') : t('Pin')} {displayShortcut(here, t)}
                  </button>
                )}
              </div>
              {!permitted.length && (
                <p>
                  {t('Pin a page, queue or part type filter here to reopen it with current data.')}
                </p>
              )}
              {permitted.map((item) => (
                <div key={shortcutId(item)} className="quick-line" data-quick-row>
                  <button
                    className="quick-row"
                    data-quick-target
                    type="button"
                    onClick={() => visit(item)}
                  >
                    {displayShortcut(item, t)} <ArrowUpRight size={16} />
                  </button>
                  <button
                    type="button"
                    aria-label={t('Remove') + ' ' + displayShortcut(item, t)}
                    onClick={() => pin(item)}
                  >
                    <PinOff size={16} />
                  </button>
                </div>
              ))}
              {!!notice && <p role="status">{notice}</p>}
            </section>
            {canCheck && (
              <section>
                <div className="quick-line">
                  <h3>{t('Needs attention')}</h3>
                  <button
                    type="button"
                    aria-label={t('Refresh attention counts')}
                    onClick={refresh}
                  >
                    <RefreshCw size={15} />
                    {attention
                      ? t('Checked') +
                        ' ' +
                        attention.checked.toLocaleTimeString(undefined, {
                          hour: 'numeric',
                          minute: '2-digit',
                        })
                      : t('Refresh')}
                  </button>
                </div>
                {attention === null ? (
                  <p role="alert">
                    {t('Couldn’t check your queues. Open the page directly or try again.')}
                  </p>
                ) : attention === undefined ? (
                  <p role="status">{t('Checking queues…')}</p>
                ) : attention.items.length ? (
                  attention.items.map((item) => (
                    <button
                      type="button"
                      data-quick-target
                      key={item.queue}
                      className="quick-row"
                      onClick={() => visit(queueShortcut(item.queue))}
                    >
                      {t(queueLabels[item.queue])}
                      <strong>{item.count}</strong>
                    </button>
                  ))
                ) : (
                  <p>{t('No pending approvals or deliveries to verify in your queues.')}</p>
                )}
              </section>
            )}
          </>
        )}
      </div>
      <footer id="quick-keys">
        <span>
          <kbd>↑</kbd> <kbd>↓</kbd> {t('Choose')}
        </span>
        <span>
          <kbd>{t('Enter')}</kbd> {t('Open')}
        </span>
        <span>
          <kbd>Esc</kbd> {t('Close')}
        </span>
      </footer>
    </dialog>
  );
}
