import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  ChevronRight,
  Cloud,
  CloudDownload,
  File,
  FileImage,
  FileSpreadsheet,
  FileText,
  Folder,
  FolderPlus,
  Link2Off,
  Presentation,
  RefreshCw,
  Search,
} from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import type { ServiceContext } from './generated/types.gen';
import {
  LibraryError,
  linkedLibrary,
  type LibraryClient,
  type LibraryContents,
  type LibraryItem,
  type LibraryLink,
  type LibraryScope,
  type LibrarySearch,
} from './linkedLibrary';
import {
  fileInfo,
  fileKey,
  filePage,
  fileSize,
  fileDate,
  fileFilters,
  browseFiles,
  type FileFilter,
  type FileSort,
} from './linkedLibraryFiles';
import { LinkedPreview, LinkDecision } from './LinkedPreview';
import type { CopyOffer } from './controlledIntake/ControlledCopy';

type Props = { context: ServiceContext; refreshAccess: () => Promise<unknown>; offer?: CopyOffer };
type Decision = 'unlink' | 'open';
type Page = { scope: LibraryScope; visit: number; data?: LibraryContents; error?: LibraryError };
type Listing = { links: LibraryLink[]; practice: boolean };

function FileGlyph({ item }: { item: LibraryItem }) {
  const { editor, family } = fileInfo(item);
  const Icon = item.folder
    ? Folder
    : editor === 'Word' || family === 'pdf'
      ? FileText
      : editor === 'Excel'
        ? FileSpreadsheet
        : editor === 'PowerPoint'
          ? Presentation
          : family === 'image'
            ? FileImage
            : File;
  return (
    <Icon
      size={18}
      aria-hidden="true"
      data-type={item.folder ? 'folder' : editor === 'desktop app' ? family : editor}
    />
  );
}

function OneDriveAccess() {
  return (
    <details className="lk-access">
      <summary>What does OneDrive keep on this computer?</summary>
      <p>
        Companion checks your Documents access and shows what Windows makes available. It doesn't
        check SharePoint permissions online. OneDrive may keep a local copy when you preview or open
        a file, so you can use it offline.
      </p>
      <p>
        If you lose Documents access, Companion hides the files here. Removing a link or losing
        SharePoint access may leave downloaded copies on this computer. If your access ends, stop
        using those copies and ask IT to check them.
      </p>
    </details>
  );
}

function GettingStarted({ busy, link }: { busy: boolean; link: () => void }) {
  return (
    <div className="lk-start">
      <Cloud size={42} strokeWidth={1.45} />
      <h3>Open your team's files here</h3>
      <p>
        Choose a SharePoint folder that already shows in File Explorer. You can preview files here
        and edit originals in your desktop apps.
      </p>
      <button type="button" className="workspace-button lk-primary" disabled={busy} onClick={link}>
        <FolderPlus size={17} />
        Link a folder
      </button>
      <details>
        <summary>My folder isn't in File Explorer</summary>
        <ol>
          <li>In SharePoint, open your team's document library.</li>
          <li>
            Choose <strong>Sync</strong> and allow Microsoft OneDrive to open. Sign in with your
            work account if asked.
          </li>
          <li>
            Once the folder appears under your company in File Explorer, choose{' '}
            <strong>Link a folder</strong> here.
          </li>
        </ol>
      </details>
      <small>
        Links are yours on this computer. They don't grant anyone else access or replace approved
        revisions.
      </small>
      <OneDriveAccess />
    </div>
  );
}

function PathBar({
  scope,
  link,
  change,
}: {
  scope: LibraryScope;
  link: LibraryLink;
  change: (scope: LibraryScope) => void;
}) {
  const trail = [link.name, ...scope.folders];
  const path = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = path.current;
    if (element) element.scrollLeft = element.scrollWidth;
  }, [scope]);
  const go = (length: number) => change({ ...scope, folders: scope.folders.slice(0, length) });
  return (
    <nav className="lk-path" aria-label="Folder path">
      <button
        type="button"
        className="workspace-button lk-icon"
        aria-label="Up one folder"
        disabled={!scope.folders.length}
        onClick={() => go(scope.folders.length - 1)}
      >
        <ArrowUp size={16} />
      </button>
      <div ref={path}>
        {trail.map((name, index) => (
          <span key={index}>
            {index > 0 && <ChevronRight size={15} />}
            {index === trail.length - 1 ? (
              <strong aria-current="location">{name}</strong>
            ) : (
              <button type="button" onClick={() => go(index)}>
                {name}
              </button>
            )}
          </span>
        ))}
      </div>
    </nav>
  );
}

type TableProps = {
  client: LibraryClient;
  scope: LibraryScope;
  root: string;
  onDenied: () => void;
  data: LibraryContents;
  selected?: LibraryItem;
  choose: (item: LibraryItem) => void;
  dismiss: () => void;
  open: () => void;
};

function LibraryFiles({
  client,
  scope,
  root,
  onDenied,
  data,
  selected,
  choose,
  dismiss,
  open,
}: TableProps) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<FileFilter>('any');
  const [sort, setSort] = useState<FileSort>('name');
  const [tree, setTree] = useState<{ data?: LibrarySearch; error?: LibraryError }>();
  const [position, setPosition] = useState(0);
  const focusAfterPaging = useRef(false);
  const previous = useRef<HTMLElement | null>(null);
  const finding = useRef(false);
  const activeScan = useRef<AbortController | null>(null);
  const pending = tree && !tree.data && !tree.error;
  const contents = tree?.data ?? data;
  const label = tree ? 'Search this folder and subfolders' : 'Search this folder';
  useLayoutEffect(() => () => activeScan.current?.abort(), []);
  function resetList() {
    // The user is still typing or adjusting a filter. Only an explicit
    // close should send focus back to the old selection.
    previous.current = null;
    if (selected) dismiss();
    setPosition(0);
  }
  function changeScope(includeSubfolders: boolean) {
    activeScan.current?.abort();
    resetList();
    if (!includeSubfolders) {
      setTree(undefined);
      return;
    }
    const controller = new AbortController();
    activeScan.current = controller;
    setTree({});
    void client.search(scope, controller.signal).then(
      (result) => {
        if (!controller.signal.aborted) setTree({ data: result });
      },
      (error: LibraryError) => {
        if (controller.signal.aborted) return;
        if (error.code === 'library-denied') onDenied();
        else setTree({ error });
      },
    );
  }
  function narrow(value: string, type: FileFilter) {
    resetList();
    setSearch(value);
    setFilter(type);
  }
  const searchRef = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const rows = useMemo(
    () => browseFiles(contents.items, search, filter, sort),
    [contents, search, filter, sort],
  );
  const { cursor, start, end } = filePage(position, rows.length);
  function focusResult(position: number) {
    if (!rows.length || pending || tree?.error) return;
    const target = filePage(position, rows.length);
    if (start === target.start) {
      const buttons = list.current?.querySelectorAll<HTMLButtonElement>('button.lk-row');
      buttons?.[target.cursor - start]?.focus();
      return;
    }
    previous.current = null;
    if (selected) dismiss();
    focusAfterPaging.current = true;
    setPosition(target.cursor);
  }
  useLayoutEffect(() => {
    if (!focusAfterPaging.current) return;
    focusAfterPaging.current = false;
    list.current?.querySelector<HTMLButtonElement>('button.lk-row[tabindex="0"]')?.focus();
  }, [start]);
  useLayoutEffect(() => {
    const active = list.current?.querySelector<HTMLButtonElement>('[aria-pressed=true]');
    if (selected) {
      if (active) previous.current = active;
      if (list.current?.getClientRects().length === 0) {
        list.current
          .closest('.lk-work')
          ?.querySelector<HTMLButtonElement>('.lk-preview header button')
          ?.focus();
      }
    } else if (previous.current || finding.current) {
      const restore =
        finding.current || !previous.current?.isConnected ? searchRef.current : previous.current;
      restore?.focus({ preventScroll: true });
      if (finding.current) searchRef.current?.select();
      previous.current = null;
      finding.current = false;
    }
  }, [selected]);
  useEffect(() => {
    const find = (event: KeyboardEvent) => {
      if (event.defaultPrevented || document.querySelector('dialog[open]')) return;
      if (event.key === 'Escape' && selected && event.target !== searchRef.current) {
        event.preventDefault();
        dismiss();
        return;
      }
      if (!event.ctrlKey || event.altKey || event.key.toLowerCase() !== 'f') return;
      event.preventDefault();
      if (selected && !searchRef.current?.getClientRects().length) {
        finding.current = true;
        dismiss();
        return;
      }
      searchRef.current?.focus();
      searchRef.current?.select();
    };
    window.addEventListener('keydown', find);
    return () => window.removeEventListener('keydown', find);
  }, [dismiss, selected]);
  return (
    <div className="lk-files">
      <div className="lk-filters">
        <label>
          <Search size={16} />
          <input
            ref={searchRef}
            type="search"
            aria-label={label}
            aria-keyshortcuts="Control+f"
            title="Press Ctrl+F to search. Use & to combine words, for example weld & Excel."
            placeholder={label}
            maxLength={180}
            value={search}
            onKeyDown={(event) => {
              if (
                !event.nativeEvent.isComposing &&
                (event.key === 'ArrowDown' || event.key === 'Enter')
              ) {
                event.preventDefault();
                focusResult(0);
              }
            }}
            onChange={(event) => narrow(event.target.value, filter)}
          />
        </label>
        <button
          type="button"
          className="workspace-button lk-scope"
          onClick={() => changeScope(!tree)}
        >
          {pending ? 'Cancel search' : tree ? 'This folder only' : 'Search subfolders'}
        </button>
        <select
          aria-label="File type"
          value={filter}
          onChange={(event) => narrow(search, event.target.value as FileFilter)}
        >
          {Object.entries(fileFilters).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
        <select
          aria-label="Sort files"
          value={sort}
          onChange={(event) => {
            resetList();
            setSort(event.target.value as FileSort);
          }}
        >
          <option value="name">Name A–Z</option>
          <option value="recent">Newest first</option>
          <option value="size">Largest first</option>
        </select>
      </div>
      {pending ? (
        <p role="status" className="lk-notice">
          Checking names in this folder and its subfolders…
        </p>
      ) : tree?.error ? (
        <div className="lk-inset">
          <p role="alert">{tree.error.message}</p>
          <button type="button" className="workspace-button" onClick={() => changeScope(true)}>
            Try search again
          </button>
        </div>
      ) : (
        <>
          <div
            className="lk-scroller"
            key={JSON.stringify([!!tree, search, filter, sort, start])}
            ref={list}
          >
            <div className="lk-row lk-titles">
              <span>Name</span>
              <span>Modified</span>
              <span>Size</span>
            </div>
            {rows.slice(start, end).map((item, offset) => {
              const location = item.folders ? [root, ...item.folders].join(' / ') : '';
              const index = start + offset;
              const info = fileInfo(item);
              return (
                <button
                  type="button"
                  key={JSON.stringify([item.folders, item.name])}
                  className="lk-row"
                  aria-label={location ? item.name + ' in ' + location : item.name}
                  aria-description={[
                    info.description,
                    item.onlineOnly && 'Online only',
                    fileDate(item.modified),
                    !item.folder && fileSize(item.bytes),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                  aria-pressed={item.folder ? undefined : selected === item}
                  tabIndex={cursor === index ? 0 : -1}
                  onFocus={() => setPosition(index)}
                  onClick={() => choose(item)}
                  onDoubleClick={item === selected && info.supported ? open : undefined}
                  onKeyDown={(event) => {
                    const target = fileKey(event.key, index, rows.length);
                    if (target === undefined || event.altKey || event.metaKey) return;
                    event.preventDefault();
                    focusResult(target);
                  }}
                >
                  <span>
                    <FileGlyph item={item} />
                    <span>
                      {item.name}
                      {!item.folder && (item.onlineOnly || !info.supported) && (
                        <small className="lk-location">
                          {info.supported ? 'Online only' : 'Preview unavailable'}
                        </small>
                      )}
                      {location && <small className="lk-location">{location}</small>}
                    </span>
                    {item.folder ? (
                      <ChevronRight size={15} />
                    ) : item.onlineOnly ? (
                      <CloudDownload size={15} aria-label="Online only" />
                    ) : null}
                  </span>
                  <span>{fileDate(item.modified)}</span>
                  <span>{item.folder ? '' : fileSize(item.bytes)}</span>
                </button>
              );
            })}
            {!rows.length && (
              <div className="lk-inset">
                <h3>
                  {tree
                    ? 'No matches in the folders checked'
                    : data.items.length
                      ? 'No matches in this folder'
                      : 'This folder is empty'}
                </h3>
                {(search || filter !== 'any') && (
                  <button
                    type="button"
                    className="workspace-button"
                    onClick={() => {
                      narrow('', 'any');
                      searchRef.current?.focus();
                    }}
                  >
                    Clear filters
                  </button>
                )}
              </div>
            )}
          </div>
          {(start > 0 || end < rows.length) && (
            <nav className="lk-pager" aria-label="File results">
              <button
                className="workspace-button"
                type="button"
                disabled={!start}
                onClick={() => focusResult(start - 1)}
              >
                Previous
              </button>
              <span role="status">
                {start + 1}–{end} of {rows.length.toLocaleString()}
              </span>
              <button
                className="workspace-button"
                type="button"
                disabled={end === rows.length}
                onClick={() => focusResult(end)}
              >
                Next
              </button>
            </nav>
          )}
          {tree?.data ? (
            <p className="lk-count" role="status">
              {rows.length.toLocaleString()} {rows.length === 1 ? 'match' : 'matches'} in{' '}
              {tree.data.scannedFolders} {tree.data.scannedFolders === 1 ? 'folder' : 'folders'}{' '}
              checked
              {tree.data.limited && ' · Partial results. Open a smaller folder and search again.'}
              {tree.data.skipped > 0 &&
                ' · ' + tree.data.skipped + ' unavailable or online-only entries skipped.'}
            </p>
          ) : (
            <p className="lk-count" role="status">
              {rows.length.toLocaleString()} of {data.items.length.toLocaleString()} items
              {data.limited
                ? ' · Only the first 5,000 entries are shown. Link a subfolder to narrow this list.'
                : ''}
              {data.skipped ? ' · ' + data.skipped + ' unavailable items' : ''}
            </p>
          )}
        </>
      )}
    </div>
  );
}

export function LinkedLibrary({ context, refreshAccess, offer }: Props) {
  const { instance_id, actor_sid } = context;
  const client = useMemo(() => linkedLibrary({ instance_id, actor_sid }), [instance_id, actor_sid]);
  const [library, setLibrary] = useState<Listing>();
  const [page, setPage] = useState<Page>();
  const [item, select] = useState<LibraryItem>();
  const [alert, warn] = useState('');
  const [status, tell] = useState('');
  const [busy, wait] = useState(false);
  const [decision, ask] = useState<Decision>();
  const [reload, reset] = useState(0);
  const [denied, deny] = useState(false);
  const dismiss = useCallback(() => select(undefined), []);
  const generation = useRef(0);
  const folder = library?.links.find((link) => link.id === page?.scope.id);
  const onDenied = useCallback(() => {
    generation.current++;
    select(undefined);
    setPage(undefined);
    setLibrary(undefined);
    ask(undefined);
    wait(false);
    deny(true);
    tell('');
    warn('');
    void refreshAccess();
  }, [refreshAccess]);
  const browse = useCallback(
    async (scope: LibraryScope) => {
      const visit = ++generation.current;
      setPage({ scope, visit });
      warn('');
      tell('');
      select(undefined);
      try {
        const data = await client.browse(scope);
        if (visit === generation.current) setPage({ scope, visit, data });
      } catch (e) {
        if (visit !== generation.current) return;
        if (e instanceof LibraryError && e.code === 'library-denied') {
          onDenied();
          return;
        }
        setPage({ scope, visit, error: e as LibraryError });
      }
    },
    [client, onDenied],
  );
  const invalidate = useCallback(() => {
    ++generation.current;
  }, []);
  useEffect(() => {
    const visit = ++generation.current;
    void client.list().then(
      (data) => {
        if (visit !== generation.current) return;
        setLibrary(data);
        if (data.links[0]) void browse({ id: data.links[0].id, folders: [] });
      },
      (e: LibraryError) => {
        if (visit !== generation.current) return;
        if (e.code === 'library-denied') onDenied();
        else warn(e.message);
      },
    );
    return invalidate;
  }, [client, browse, onDenied, reload, invalidate]);
  function refresh() {
    if (page && library && !denied) {
      void browse(page.scope);
      return;
    }
    deny(false);
    warn('');
    reset((v) => v + 1);
  }
  async function execute(action: Decision | 'link') {
    if (busy || !library) return;
    const visit = generation.current;
    ask(undefined);
    wait(true);
    warn('');
    tell('');
    try {
      if (action === 'link') {
        const linked = await client.link();
        if (!linked || visit !== generation.current) return;
        setLibrary({
          ...library,
          links: [...library.links.filter((l) => l.id !== linked.id), linked],
        });
        await browse({ id: linked.id, folders: [] });
      } else if (action === 'unlink' && folder) {
        await client.unlink(folder.id);
        if (visit !== generation.current) return;
        const links = library.links.filter((l) => l.id !== folder.id);
        setLibrary({ ...library, links });
        setPage(undefined);
        select(undefined);
        if (links[0]) await browse({ id: links[0].id, folders: [] });
        tell('Link removed. Your files are unchanged.');
      } else if (item && page) {
        await client.open(page.scope, item);
        if (visit === generation.current)
          tell('Sent ' + item.name + ' to Windows. Refresh here after saving.');
      }
    } catch (e) {
      if (visit !== generation.current) return;
      if (e instanceof LibraryError && e.code === 'library-denied') {
        onDenied();
        return;
      }
      warn((e as Error).message);
    } finally {
      wait(false);
    }
  }
  function choose(next: LibraryItem) {
    if (!page || busy) return;
    warn('');
    tell('');
    if (next.folder)
      void browse({
        id: page.scope.id,
        folders: [...(next.folders ?? page.scope.folders), next.name],
      });
    else select(next);
  }
  const open = () => (library?.practice ? ask('open') : void execute('open'));
  return (
    <section className="lk-library" aria-label="SharePoint libraries">
      <PageHeader
        icon={Cloud}
        title="SharePoint"
        actions={
          <>
            {library && library.links.length > 0 && (
              <button
                type="button"
                disabled={busy}
                className="workspace-button"
                onClick={() => void execute('link')}
              >
                <FolderPlus size={16} />
                Link a folder
              </button>
            )}
            <button type="button" disabled={busy} className="workspace-button" onClick={refresh}>
              <RefreshCw size={15} />
              Refresh
            </button>
          </>
        }
      />
      {alert && (
        <p role="alert" className="lk-notice">
          {alert}
        </p>
      )}
      {status && (
        <p role="status" className="lk-notice">
          {status}
        </p>
      )}
      {denied ? (
        <p role="alert" className="lk-notice">
          Access changed. Companion cleared the file list and preview. Refresh to check your
          sign-in. OneDrive may still keep copies on this computer.
        </p>
      ) : !library ? (
        !alert && <p className="lk-notice">Checking linked folders…</p>
      ) : !library.links.length ? (
        <GettingStarted busy={busy} link={() => void execute('link')} />
      ) : (
        <>
          <div className="lk-links">
            <label>
              Linked folder
              <select
                disabled={busy}
                aria-label="Linked folder"
                value={folder?.id || ''}
                onChange={(event) => void browse({ id: event.target.value, folders: [] })}
              >
                {library.links.map((l) => (
                  <option value={l.id} key={l.id}>
                    {l.name}
                    {l.parent ? ' · ' + l.parent : ''}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="workspace-button"
              disabled={busy || !folder}
              onClick={() => ask('unlink')}
            >
              <Link2Off size={15} />
              Remove link
            </button>
          </div>
          <OneDriveAccess />
          {folder && page && (
            <>
              <PathBar
                scope={page.scope}
                link={folder}
                change={(next) => {
                  if (!busy) void browse(next);
                }}
              />
              {page.error ? (
                <div className="lk-inset">
                  <p role="alert">{page.error.message}</p>
                  <button type="button" className="workspace-button" onClick={refresh}>
                    Try again
                  </button>
                </div>
              ) : !page.data ? (
                <p role="status" className="lk-notice">
                  Opening folder…
                </p>
              ) : (
                <div className="lk-work" data-preview={!!item}>
                  <LibraryFiles
                    key={page.visit}
                    client={client}
                    scope={page.scope}
                    root={folder.name}
                    onDenied={onDenied}
                    data={page.data}
                    selected={item}
                    choose={choose}
                    dismiss={dismiss}
                    open={open}
                  />
                  {item ? (
                    <LinkedPreview
                      client={client}
                      offer={offer}
                      folder={[folder.name, ...(item.folders ?? page.scope.folders)].join(' / ')}
                      key={JSON.stringify([item.folders, item.name, item.version])}
                      item={item}
                      scope={page.scope}
                      practice={library.practice}
                      busy={busy}
                      onDenied={onDenied}
                      onClose={dismiss}
                      onOpen={open}
                      location={
                        item.folders ? [folder.name, ...item.folders].join(' / ') : undefined
                      }
                      showFolder={() => {
                        if (item.folders) void browse({ id: folder.id, folders: item.folders });
                      }}
                    />
                  ) : (
                    <div className="lk-inset lk-prompt">
                      <FileText size={34} />
                      <h3>Preview a file</h3>
                      <p>
                        Select a file to read it here. Open it in its desktop app when you want to
                        edit.
                      </p>
                      <p>
                        Press <kbd>Ctrl+F</kbd> to find a file. Try{' '}
                        <strong>weld &amp; Excel</strong> to match both words. Choose{' '}
                        <strong>Search subfolders</strong> to look inside other folders here.
                      </p>
                    </div>
                  )}
                </div>
              )}
              {decision && (
                <LinkDecision
                  file={
                    decision === 'open' && item
                      ? item.folders
                        ? [folder.name, ...item.folders, item.name].join(' / ')
                        : item.name
                      : undefined
                  }
                  link={folder.name}
                  cancel={() => ask(undefined)}
                  proceed={() => void execute(decision)}
                />
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
