import { PageHelp, RecoveryHelp } from './guides/PageHelp';
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from 'react';
import {
  ChevronRight,
  CircleAlert,
  Clock3,
  FileBox,
  FileText,
  Folder,
  FolderOpen,
  Layers3,
  LoaderCircle,
  LockKeyhole,
  LogIn,
  LogOut,
  Package,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { VaultBrowserSession, type VaultFile } from './vaultSession';
import { vaultRowTarget } from './vaultKeys';
import { stamp } from './vaultDetail';
import VaultInspector from './VaultInspector';
import type { DrawingAuthority } from './drawingReviewClient';
import './vaultBrowser.css';

const messages = {
  idle: 'Use your own Autodesk account. Already signed in to Vault Client? Choose Use open Vault and approve the request there.',
  connecting: 'Confirm the request in the open Vault Client window.',
  closed:
    'Your Vault connection closed. Open Vault Client 2027 to use its session, or sign in with Autodesk.',
  sign_in:
    'Sign in again with Autodesk, or finish signing in to Vault Client 2027 before using its open session.',
  not_ready:
    'Vault is running but its file service is not ready. Wait for your folders to load in Vault and reconnect.',
  unverified:
    'Companion could not verify the connection. Ask your administrator to check the signed app and connector.',
  confirmation:
    'Vault could not open its confirmation window. Return to the Vault desktop, close any open dialogs and reconnect.',
  setup_required:
    'Ask your administrator to check the company-signed connector and Vault Client 2027 components on this computer.',
  unavailable:
    'Vault could not load this view. Check your connection and access. Item search also requires a compatible connector and item service.',
  restricted: 'Vault access changed. Reconnect with your own account to review what is available.',
  changed: 'Your Vault session or results changed. Connect again to see current results.',
  declined: 'The connection was cancelled or declined. Choose how to connect when you are ready.',
  timeout: 'Vault did not answer in time. Check the Autodesk window, then reconnect.',
  large: 'This view is too large to display. Try a more specific search or contact Engineering.',
};

function VaultIcon({ row }: { row: VaultFile }) {
  const suffix = row.name.split('.').at(-1)?.toLowerCase();
  return suffix === 'iam' ? (
    <Layers3 size={18} />
  ) : suffix === 'ipt' ? (
    <FileBox size={18} />
  ) : (
    <FileText size={18} />
  );
}

export default function VaultBrowser({
  active,
  owner,
  onPublished,
}: {
  active: boolean;
  owner: DrawingAuthority;
  onPublished: () => void;
}) {
  const [session] = useState(() => new VaultBrowserSession());
  const data = useSyncExternalStore(session.subscribe, session.get);
  const itemMode = data.mode === 'items';
  const rows = itemMode ? data.items : data.files;
  const bottom = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const repeat = useRef<HTMLButtonElement>(null);
  const labels = useId();
  const area = useRef<HTMLDivElement>(null);
  const origin = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    if (!active || data.masked) return;
    if (data.selected) {
      origin.current =
        area.current?.querySelector<HTMLButtonElement>('tr[data-selected="true"] button') ?? null;
      return;
    }
    if (data.status === 'ready' && document.activeElement === document.body) {
      const destination = origin.current?.isConnected
        ? origin.current
        : (repeat.current ?? search.current);
      destination?.focus({ preventScroll: true });
    }
    origin.current = null;
  }, [active, data.selected, data.masked, data.status, data.repeatMode]);
  useEffect(
    () => () => {
      void session.disconnect();
    },
    [session],
  );
  useLayoutEffect(() => {
    // A visible Vault window is often used as a reference beside another app.
    // Only the Autodesk sign-in dialog or a genuinely hidden view needs masking.
    let visibleBlur = false;
    const visibility = () => {
      visibleBlur = false;
      if (!active) session.leave();
      else if (document.hidden) session.hide();
      else if (document.hasFocus()) void session.resume();
    };
    const blur = () => {
      const { status, masked } = session.get();
      visibleBlur = active && !document.hidden && status === 'ready' && !masked;
      if (!visibleBlur) session.hide();
    };
    const focus = () => {
      if (visibleBlur && !document.hidden) {
        visibleBlur = false;
        void session.check();
      } else visibility();
    };
    visibility();
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('blur', blur);
    window.addEventListener('focus', focus);
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('blur', blur);
      window.removeEventListener('focus', focus);
    };
  }, [session, active]);
  useEffect(() => {
    if (data.status !== 'ready') return;
    const interval = window.setInterval(() => void session.check(), active ? 10000 : 30000);
    return () => window.clearInterval(interval);
  }, [session, active, data.status]);
  useEffect(() => {
    const marker = bottom.current;
    if (!marker || data.busy || !active || data.masked || !data.more || data.selected) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (marker === bottom.current && entries.some((e) => e.isIntersecting)) void session.more();
      },
      { root: area.current, rootMargin: '0px 0px 240px 0px' },
    );
    observer.observe(marker);
    return () => observer.disconnect();
  }, [session, data.more, data.busy, rows, data.masked, data.selected, active]);
  useEffect(() => {
    area.current?.scrollTo(0, 0);
  }, [data.mode, data.query, data.path]);
  const waiting = data.status === 'connecting';
  const checking = data.status === 'ready' && (data.masked || !active);
  const identity = checking ? undefined : data.identity;
  function navigate(event: KeyboardEvent<HTMLElement>) {
    if (
      checking ||
      data.status !== 'ready' ||
      event.defaultPrevented ||
      event.altKey ||
      event.shiftKey ||
      event.nativeEvent.isComposing ||
      !(event.target instanceof Element)
    )
      return;
    if (event.ctrlKey || event.metaKey) {
      if (event.key.toLowerCase() !== 'f') return;
      const inInspector =
        event.target.closest('.vault-detail') || !search.current?.getClientRects().length;
      const filter =
        inInspector && event.currentTarget.querySelector<HTMLInputElement>('.vault-filter input');
      const target = filter || search.current;
      if (!target?.getClientRects().length) return;
      event.preventDefault();
      target.focus();
      target.select();
      return;
    }
    if (data.busy || (data.inspection && event.key === 'Escape')) return;
    const body = area.current?.querySelector('tbody');
    const row = event.target.closest('tr');
    if (!body || (event.target !== search.current && row?.parentElement !== body)) return;
    const index = vaultRowTarget(event.key, row?.sectionRowIndex ?? 'search', body.rows.length);
    if (index === undefined || !body.getClientRects().length) return;
    event.preventDefault();
    if (index === 'search') {
      search.current?.focus();
      return;
    }
    const next = body.rows[index];
    next.querySelector<HTMLButtonElement>('button:enabled')?.focus({ preventScroll: true });
    next.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  return (
    <section className="vault-screen" aria-label="Vault files and items" onKeyDown={navigate}>
      <header className="vault-header">
        <div>
          <h1>Autodesk Vault</h1>
          <p>
            {identity ? (
              <>
                {identity.vault} · {identity.server} · {identity.user}
              </>
            ) : (
              'Engineering files and items'
            )}
          </p>
        </div>
        <PageHelp title="Vault" />
        <span className="vault-read">
          <LockKeyhole size={14} />
          Read only
        </span>
        {data.status === 'ready' && active && (
          <div className="vault-actions">
            {!checking && (
              <button
                type="button"
                aria-label="Refresh Vault"
                title="Refresh Vault"
                onClick={() => void session.refresh()}
                disabled={data.busy || (itemMode && !data.query)}
              >
                <RefreshCw size={16} />
                Refresh
              </button>
            )}
            <button onClick={() => void session.disconnect()}>
              <LogOut size={16} />
              Disconnect
            </button>
          </div>
        )}
      </header>
      {checking ? (
        <div className="vault-welcome">
          <div className="vault-intro" role="status">
            <div className="vault-symbol">
              <LoaderCircle className="animate-spin" aria-hidden="true" />
            </div>
            <p>Checking your Vault session…</p>
          </div>
        </div>
      ) : data.status !== 'ready' ? (
        <div className="vault-welcome">
          <div className="vault-intro">
            <div className="vault-symbol">
              {waiting ? (
                <LoaderCircle className="animate-spin" />
              ) : data.status === 'idle' ? (
                <FolderOpen />
              ) : (
                <CircleAlert />
              )}
            </div>
            <h2>
              {waiting
                ? 'Waiting for Vault'
                : data.status === 'idle'
                  ? 'Find a file or item'
                  : 'Vault is disconnected'}
            </h2>
            <p role="status">
              {waiting && data.connection === 'connect_direct'
                ? 'Continue in the Autodesk window. Sign-in can take up to three minutes. Choose Cancel or leave this page to end the request.'
                : messages[data.status]}
            </p>
            {data.status === 'restricted' && <RecoveryHelp topic="vault-denied" />}
            {(data.status === 'changed' || data.status === 'closed') && (
              <RecoveryHelp topic="vault-session" />
            )}
            {(data.status === 'confirmation' ||
              data.status === 'not_ready' ||
              data.status === 'declined') && <RecoveryHelp topic="vault-confirm" />}
            {(data.status === 'sign_in' ||
              data.status === 'setup_required' ||
              data.status === 'unverified' ||
              data.status === 'timeout') && <RecoveryHelp topic="vault-connect" />}
            {waiting ? (
              <button onClick={() => void session.disconnect()}>Cancel</button>
            ) : (
              <div className="vault-connect">
                <button
                  className="vault-primary"
                  onClick={() => void session.connect('connect_direct')}
                >
                  <LogIn size={17} />
                  Sign in with Autodesk
                </button>
                <button onClick={() => void session.connect()}>
                  <FolderOpen size={17} />
                  Use open Vault
                </button>
              </div>
            )}
            <small>
              {waiting
                ? 'Enter credentials only in Autodesk.'
                : data.status === 'idle'
                  ? 'Autodesk opens its own sign-in window. This PC needs the company-signed connector and Vault Client 2027 components. Vault Client can stay closed.'
                  : 'Use your own Vault account. Enter credentials only in Autodesk.'}
            </small>
            {!waiting && (
              <div className="vault-publications">
                <button onClick={onPublished}>Published drawings</button>
                <small>Find a published PDF by part number without signing in to Vault.</small>
              </div>
            )}
          </div>
        </div>
      ) : (
        <>
          {!data.detailsEnabled && (
            <p className="vault-legacy" role="note">
              This connector supports file browsing, search and version history. Ask your
              administrator for the current signed connector to see properties, links and items.
            </p>
          )}
          {data.repeatMode && (
            <div className="vault-repeat" role="group" aria-label="Interrupted search">
              <span role="status">Your last search was interrupted.</span>
              <button ref={repeat} disabled={data.busy} onClick={() => void session.repeatLookup()}>
                <Search size={15} />
                Repeat {data.repeatMode === 'items' ? 'item' : 'file'} search
              </button>
              <button aria-label="Dismiss interrupted search" onClick={session.dismissLookup}>
                Dismiss
              </button>
            </div>
          )}
          <div className="vault-tools">
            {itemMode ? (
              <span className="vault-path">
                <Package size={17} />
                Latest visible item versions
              </span>
            ) : (
              <div role="navigation" aria-label="Vault folder" className="vault-path">
                {data.path.map((node, i) => (
                  <span key={node.id}>
                    {i > 0 ? <ChevronRight size={15} /> : <FolderOpen size={18} />}
                    <button onClick={() => void session.folder(node.id)}>
                      {i === 0 ? identity?.vault : node.name}
                    </button>
                  </span>
                ))}
                {data.query && (
                  <span>
                    <ChevronRight size={15} />
                    All folders
                  </span>
                )}
              </div>
            )}
            {data.detailsEnabled && (
              <div className="vault-mode" role="group" aria-label="Search type">
                {(['files', 'items'] as const).map((mode) => (
                  <button
                    key={mode}
                    aria-pressed={data.mode === mode}
                    onClick={() => {
                      void session.switchMode(mode);
                      search.current?.focus();
                    }}
                  >
                    {mode === 'files' ? 'Files' : 'Items'}
                  </button>
                ))}
              </div>
            )}
            <label className="vault-search">
              <Search size={17} />
              <input
                aria-label={itemMode ? 'Search Vault items' : 'Search Vault'}
                aria-keyshortcuts="Control+f ArrowDown"
                aria-describedby={labels + '-keys'}
                aria-invalid={data.notice ? true : undefined}
                title="Join terms with &amp; to require both. Press Down to browse the results."
                autoComplete="off"
                spellCheck={false}
                ref={search}
                maxLength={120}
                placeholder={
                  itemMode
                    ? 'Item number, title or property'
                    : 'File name or property across folders'
                }
                type="search"
                value={data.query}
                onChange={(e) => void session.search(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing)
                    void session.search(e.currentTarget.value, true);
                }}
              />
              {data.query && (
                <button
                  aria-label="Clear Vault search"
                  onClick={() => {
                    void session.search('');
                    search.current?.focus();
                  }}
                >
                  <X size={16} />
                </button>
              )}
            </label>
          </div>
          <div className="vault-body">
            <div className="vault-list">
              <div className="vault-scroll" ref={area}>
                <table
                  aria-label={itemMode ? 'Vault items' : 'Vault folders and files'}
                  aria-busy={data.busy && !data.inspection}
                >
                  <thead>
                    <tr>
                      <th scope="col">{itemMode ? 'Item number' : 'Name'}</th>
                      <th scope="col">Revision</th>
                      <th scope="col">Version</th>
                      <th scope="col">Lifecycle</th>
                      <th scope="col">{itemMode ? 'Modified' : 'Checked in'}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.folders.map((folder) => (
                      <tr
                        key={'folder' + folder.id}
                        className="vault-folder"
                        onClick={() => {
                          if (!data.busy) void session.folder(folder.id);
                        }}
                      >
                        <td colSpan={5}>
                          <button
                            disabled={data.busy}
                            onClick={(e) => {
                              e.stopPropagation();
                              void session.folder(folder.id);
                            }}
                          >
                            <Folder size={18} />
                            <span>{folder.name}</span>
                            <ChevronRight size={16} />
                          </button>
                        </td>
                      </tr>
                    ))}
                    {rows.map((row) => (
                      <tr
                        key={row.id}
                        data-selected={row.id === data.selected?.id}
                        onClick={() => void session.select(row)}
                      >
                        <td>
                          <button
                            aria-label={row.name}
                            aria-describedby={
                              ('kind' in row ? row.title || row.description : data.query)
                                ? labels + '-' + row.id
                                : undefined
                            }
                            disabled={data.busy && !data.inspection}
                            onClick={(e) => {
                              e.stopPropagation();
                              void session.select(row);
                            }}
                          >
                            {'kind' in row ? <Package size={18} /> : <VaultIcon row={row} />}
                            <span>{row.name}</span>
                          </button>
                          {'kind' in row
                            ? (row.title || row.description) && (
                                <small id={labels + '-' + row.id} className="vault-item-caption">
                                  {row.title || row.description}
                                </small>
                              )
                            : data.query && <small id={labels + '-' + row.id}>{row.folder}</small>}
                        </td>
                        <td>{row.revision || '—'}</td>
                        <td>{row.version}</td>
                        <td>
                          {row.state?.trim() || 'Unknown'}
                          {!('kind' in row) && row.checkedOut && <small>Checked out</small>}
                        </td>
                        <td>{stamp('kind' in row ? row.modified : row.checkedIn)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!rows.length && !data.folders.length && !data.more && !data.busy && (
                  <div className="vault-empty" role="status">
                    <Search size={24} />
                    {data.notice ? (
                      <strong>{data.notice}</strong>
                    ) : data.itemsUnavailable ? (
                      <>
                        <strong>Item search is unavailable</strong>
                        <RecoveryHelp topic="vault-items" />
                        <p>
                          An older connector, a missing item service license or limited access can
                          prevent item searches. Choose Files to keep browsing.
                        </p>
                      </>
                    ) : itemMode ? (
                      <>
                        <strong>
                          {data.query
                            ? 'No matching items visible for this sign-in'
                            : 'Find a Vault item'}
                        </strong>
                        <p>
                          Search by number, title or property even if the item has no linked file.
                          Use &amp; to require both terms, such as valve &amp; blue.
                        </p>
                      </>
                    ) : (
                      <>
                        <strong>
                          {data.query ? 'No matching files' : 'No visible files or folders here'}
                        </strong>
                        <p>
                          {data.query
                            ? 'Try a shorter name or fewer terms. Results depend on your Vault access.'
                            : 'Search across folders by name or property, or select a folder above.'}
                        </p>
                      </>
                    )}
                  </div>
                )}
                {data.more && !data.selected && (
                  <div ref={bottom} className="vault-more">
                    <button disabled={data.busy} onClick={() => void session.more()}>
                      Show more {data.mode}
                    </button>
                  </div>
                )}
              </div>
              <footer>
                {data.busy && !data.inspection ? (
                  <span role="status">
                    <LoaderCircle size={14} className="animate-spin" />
                    Reading Vault…
                  </span>
                ) : data.notice || data.itemsUnavailable || (itemMode && !data.query) ? null : (
                  <span aria-live="polite" aria-atomic="true">
                    {data.folders.length
                      ? data.folders.length +
                        (data.folders.length === 1 ? ' folder · ' : ' folders · ')
                      : ''}
                    {rows.length}
                    {data.more ? '+' : ''}{' '}
                    {rows.length === 1 && !data.more ? (itemMode ? 'item' : 'file') : data.mode}
                  </span>
                )}
                <span id={labels + '-keys'} className="vault-keys">
                  ↓ Browse · Enter Open · Ctrl+F Find
                </span>
                <span>
                  <Clock3 size={14} />
                  Latest versions can include work in progress
                </span>
              </footer>
            </div>
            {data.inspection && (
              <VaultInspector
                owner={owner}
                inspection={data.inspection}
                detailsEnabled={data.detailsEnabled}
                busy={data.busy}
                versions={data.versions}
                session={session}
              />
            )}
          </div>
        </>
      )}
    </section>
  );
}
