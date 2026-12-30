import { useUiText, type UiKey } from './interfaceLanguage';
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { BookOpen, Search, X, type LucideIcon } from 'lucide-react';
import { preferredPages, workflowLabels, type Workflow } from './workspacePages';
import { helpQuery, looksLikeRecord, preferRecordLookup, type TaskSearch } from './workspaceTasks';
import { WorkspaceTaskExamples, WorkspaceTaskResults } from './WorkspaceTaskResults';
import { searchKey, searchRowIndex } from './workspaceMenuKeys';

export type PageGroup = {
  label: UiKey;
  pages: { id: Workflow; icon: LucideIcon }[];
};

type SidebarProps = {
  current: Workflow;
  groups: PageGroup[];
  compact: boolean;
  focusRequest: number;
  onNavigate: (page: Workflow) => void;
  onIntent: (page: Workflow) => void;
  onDismiss: () => void;
  help?: ReactNode;
  identity: string;
  search?: TaskSearch;
  legacyPurchasing: boolean;
  onHelp: (query: string) => void;
  onFindRecord?: (value: string) => void;
};

export function WorkspaceSidebar({
  groups,
  current,
  compact,
  focusRequest,
  onIntent,
  onNavigate,
  onDismiss,
  onFindRecord,
  search,
  identity,
  legacyPurchasing,
  onHelp,
  help,
}: SidebarProps) {
  const t = useUiText();
  const [query, setQuery] = useState('');
  const [focused, setFocused] = useState(false);
  const [intent, setIntent] = useState<Workflow | null>(null);
  const [owner, setOwner] = useState(identity);
  if (owner !== identity) {
    setOwner(identity);
    setQuery('');
    setIntent(null);
  }
  const input = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focusRequest) {
      input.current?.focus();
      input.current?.select();
    }
  }, [focusRequest]);
  useEffect(() => {
    if (!intent || intent === current) return;
    const timer = setTimeout(() => onIntent(intent), 75);
    return () => clearTimeout(timer);
  }, [current, intent, onIntent]);

  const needle = compact ? '' : query.trim();
  const helpSearch = helpQuery(needle);
  const recordFirst = preferRecordLookup(needle);
  const identifier = !!onFindRecord && looksLikeRecord(needle);
  const tasks = needle && search ? search.find(needle) : [];
  // Older services predate the Purchasing grant. Keep their existing page
  // links, without offering a new buying task, queue or document action.
  function directory() {
    if (!needle) return groups;
    if (tasks.length || helpSearch !== undefined || (search && !legacyPurchasing)) return [];
    const departments = new Map(
      groups.flatMap(({ label, pages }) => pages.map(({ id }) => [id, label] as const)),
    );
    const pages = [...departments.keys()].filter(
      (id) => !search || id === 'quotes' || id === 'purchase-orders',
    );
    const matches = preferredPages(
      pages,
      needle,
      (id) => {
        const group = departments.get(id);
        return group ? group + ' ' + t(group) : '';
      },
      (id) => t(workflowLabels[id]),
      t,
    );
    return groups
      .map(({ label, pages }) => ({
        label,
        pages: pages.filter(({ id }) => matches.includes(id)),
      }))
      .filter((group) => group.pages.length > 0);
  }
  const matches = directory();

  function clear() {
    setQuery('');
    setIntent(null);
  }
  function open(id: Workflow) {
    clear();
    onNavigate(id);
  }
  function guide(value: string) {
    clear();
    input.current?.focus();
    onHelp(value);
  }
  function record() {
    clear();
    input.current?.focus();
    onFindRecord?.(needle);
  }
  function handleKeys(event: KeyboardEvent) {
    const key = searchKey(event.nativeEvent, 'sidebar', query);
    if (!key) return;
    if (key === 'clear' || key === 'dismiss') {
      event.preventDefault();
      event.stopPropagation();
      if (key === 'clear') {
        clear();
        input.current?.focus();
      } else onDismiss();
      return;
    }
    if (event.target === input.current && key === 'Enter') {
      event.preventDefault();
      if (helpSearch !== undefined) return guide(helpSearch);
      if (tasks.length) {
        clear();
        search?.open(tasks[0]);
        return;
      }
      const first = matches[0]?.pages[0];
      if (first) open(first.id);
      else if (needle && onFindRecord && recordFirst) record();
      else if (needle && search) guide(needle);
      return;
    }
    if (key !== 'ArrowDown' && key !== 'ArrowUp') return;
    const rows = Array.from(
      results.current?.querySelectorAll<HTMLButtonElement>(
        tasks.length ? '[data-quick-target]' : 'button',
      ) ?? [],
    );
    if (!rows.length) return;
    event.preventDefault();
    const index = searchRowIndex(rows, event.target);
    if (index === 0 && key === 'ArrowUp' && input.current) {
      input.current.focus();
    } else {
      const next =
        key === 'ArrowDown' ? (index + 1) % rows.length : index <= 0 ? rows.length - 1 : index - 1;
      rows[next]?.focus();
    }
  }

  return (
    <aside className="workspace-sidebar" aria-label={t('Page directory')} onKeyDown={handleKeys}>
      {!compact && (
        <div className="workspace-sidebar-find">
          <Search aria-hidden size={15} />
          <input
            type="search"
            ref={input}
            aria-label={t('Find a page')}
            placeholder={
              !search ? t('Find a page') : focused ? t('Try “print a book”') : t('Find a task')
            }
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            maxLength={256}
            aria-description={t(
              'Try print a book. Use the arrow keys to choose a page, Enter to open it or Tab to find instructions.',
            )}
            autoComplete="off"
            spellCheck={false}
            aria-keyshortcuts="Control+k"
            value={query}
            onChange={(event) => {
              setQuery(event.currentTarget.value);
              if (results.current) results.current.scrollTop = 0;
            }}
          />
          {query ? (
            <button
              type="button"
              aria-label={t('Clear page search')}
              onClick={() => {
                clear();
                input.current?.focus();
              }}
            >
              <X size={16} aria-hidden />
            </button>
          ) : (
            <kbd aria-hidden>Ctrl K</kbd>
          )}
        </div>
      )}
      <div ref={results} className="workspace-sidebar-list" onMouseLeave={() => setIntent(null)}>
        {tasks.length > 0 && search && (
          <WorkspaceTaskResults
            tasks={tasks}
            current={current}
            onOpen={(task) => {
              clear();
              search.open(task);
            }}
            onIntent={setIntent}
            onHelp={guide}
          />
        )}
        {tasks.length > 0 && recordFirst && onFindRecord && (
          <button type="button" className="workspace-side-link" onClick={record}>
            <Search size={15} aria-hidden /> {t('Look up as a record')}
          </button>
        )}
        {matches.map(({ label, pages }) => (
          <div key={label} role="group" aria-label={t(label)}>
            {!compact && <h2>{t(label)}</h2>}
            {pages.map(({ id, icon: Icon }) => (
              <button
                type="button"
                key={id}
                className="workspace-side-link"
                aria-label={t(workflowLabels[id])}
                title={compact ? t(workflowLabels[id]) : undefined}
                aria-current={current === id ? 'page' : undefined}
                onFocus={() => setIntent(id)}
                onBlur={() => setIntent(null)}
                onMouseEnter={() => setIntent(id)}
                onMouseLeave={() => setIntent(null)}
                onClick={() => open(id)}
              >
                <Icon size={17} aria-hidden />
                {!compact && <span>{t(workflowLabels[id])}</span>}
              </button>
            ))}
          </div>
        ))}
        {!matches.length && !tasks.length && (
          <div className="workspace-side-empty">
            <p aria-live="polite">
              {helpSearch !== undefined
                ? t('Press Enter to open Documentation & Tutorials')
                : identifier
                  ? t('Press Enter to find this record.')
                  : t('No matching pages')}
            </p>
            {onFindRecord && helpSearch === undefined && needle && recordFirst && (
              <button type="button" className="workspace-side-link" onClick={record}>
                <Search size={15} aria-hidden /> {t('Find record “')}
                {needle}”
              </button>
            )}
            <button
              type="button"
              className="workspace-side-link"
              aria-haspopup="dialog"
              onClick={() => guide(helpSearch ?? needle)}
            >
              <BookOpen size={15} aria-hidden /> {t('Search Help')}
            </button>
            {onFindRecord && helpSearch === undefined && needle && !recordFirst && (
              <button type="button" className="workspace-side-link" onClick={record}>
                <Search size={15} aria-hidden /> {t('Look up as a record')}
              </button>
            )}
            {helpSearch === undefined && search && !identifier && (
              <WorkspaceTaskExamples
                search={search}
                onChoose={(example) => {
                  if (results.current) results.current.scrollTop = 0;
                  setQuery(example);
                  input.current?.focus();
                }}
              />
            )}
          </div>
        )}
      </div>
      {help && <div className="workspace-sidebar-foot">{help}</div>}
    </aside>
  );
}
