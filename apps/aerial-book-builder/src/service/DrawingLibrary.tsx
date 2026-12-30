import { useDrawingReview } from './useDrawingReview';
import { catalogSearchDelay } from './catalogSearchDelay';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type Ref,
} from 'react';
import { FileText, RefreshCw, Search } from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import { WorkspaceStatus } from './WorkspaceStatus';
import { sidecarCall } from '../hooks/useSidecar';
import { sameContext } from '../lib/remoteProtocol';
import { queryInventory } from './client';
import { validIndividualPart } from './individualIdentity';
import { drawingPartCandidates, soleBomDrawing } from './drawingCandidates';
import { LibrarySession, type LibraryView } from './librarySession';
import { PartNumberLink } from './PartNumberLink';
import { PartLookup, ReleaseFacts, ReviewSummary } from './DrawingReview';
import {
  drawingReference,
  reviewDrawing,
  sameDrawing,
  sameOriginal,
  sameRelease,
  type DrawingAuthority,
  type DrawingSelection as Selection,
} from './drawingReviewClient';
import DrawingCopies from './DrawingCopies';
import type { DrawingRelease, LibraryItem, ServiceContext } from './generated/types.gen';

import type { DrawingReadingPosition } from './DrawingPreview';

const DrawingPreview = lazy(() => import('./DrawingPreview'));
import './drawingLibrary.css';

const button = 'workspace-button';
export type DrawingLocation = {
  mode?: 'library' | 'published' | 'copies';
  part?: string;
  query: string;
  offset: number;
  context?: ServiceContext;
  resource?: string;
  generation?: string;
  selected?: Selection;
  reading?: DrawingReadingPosition;
  listTop: number;
  viewerTop: number;
};
type SelectedDrawing = { selection: Selection; item: LibraryItem };
function select(view: LibraryView, item: LibraryItem): SelectedDrawing {
  return {
    item,
    selection: {
      context: view.page.context,
      resource_id: view.page.resource_id,
      generation_id: view.page.generation_id,
      item_id: item.item_id,
      sha256: item.sha256,
      byte_length: item.byte_length,
    },
  };
}

function linkedDrawing(context: ServiceContext, release: DrawingRelease): SelectedDrawing {
  const { item_id, filename, sha256, page_count, byte_length } = release.original;
  return {
    selection: { context, ...drawingReference(release.original) },
    item: { item_id, filename, sha256, page_count, byte_length },
  };
}

type DrawingProps = {
  instanceId: string;
  actorSid: string;
  active: boolean;
  onAccessLost: () => void;
  published?: boolean;
  initialQuery?: string;
  bookmark?: DrawingLocation;
  navigation: Ref<() => DrawingLocation>;
};

export default function DrawingLibrary({
  instanceId,
  actorSid,
  active,
  onAccessLost,
  published,
  initialQuery = '',
  bookmark,
  navigation,
}: DrawingProps) {
  const owner = useMemo(
    () => ({ context: { instance_id: instanceId, actor_sid: actorSid }, onAccessLost }),
    [instanceId, actorSid, onAccessLost],
  );
  const [mode, setMode] = useState<NonNullable<DrawingLocation['mode']>>(
    bookmark?.mode ?? (published ? 'published' : 'library'),
  );
  const [part, setPart] = useState(bookmark?.part ?? '');
  const [location, setLocation] = useState(
    bookmark?.mode && bookmark.mode !== 'library' ? undefined : bookmark,
  );
  const capture = useRef<() => DrawingLocation>(null);
  const [lastCheck, setLastCheck] = useState('');
  useImperativeHandle(
    navigation,
    () => () =>
      mode === 'library' && capture.current
        ? capture.current()
        : {
            query: location?.query ?? initialQuery,
            offset: 0,
            listTop: 0,
            viewerTop: 0,
            part,
            mode,
          },
    [mode, location, initialQuery, part],
  );
  if (mode === 'library')
    return (
      <BrowseDrawings
        instanceId={instanceId}
        owner={owner}
        active={active}
        initialQuery={location?.query ?? initialQuery}
        bookmark={location}
        navigation={capture}
        open={(next, number) => {
          setLocation(capture.current?.());
          setPart(number);
          setMode(next);
        }}
      />
    );
  return (
    <>
      <PageHeader
        icon={FileText}
        title={mode === 'published' ? 'Published drawings' : 'Saved copies'}
        subtitle="Engineering Drawings"
        actions={
          <button className={button} onClick={() => setMode('library')}>
            Shared library
          </button>
        }
      />
      {mode === 'published' ? (
        <PublishedDrawings owner={owner} active={active} part={part} setPart={setPart} />
      ) : (
        <DrawingCopies
          owner={owner}
          active={active}
          lastCheck={lastCheck}
          onChecked={setLastCheck}
        />
      )}
    </>
  );
}

function PublishedDrawings({
  owner,
  active,
  part,
  setPart,
}: {
  owner: DrawingAuthority;
  active: boolean;
  part: string;
  setPart: (part: string) => void;
}) {
  const { result, loading, failed, refresh } = useDrawingReview(owner, part, active, true);
  const release = result?.release;
  const capture = useRef<() => DrawingReadingPosition>(null);
  const readPreview = useReadPreview();
  const [opened, setOpened] = useState<DrawingRelease>();
  const [changed, setChanged] = useState(false);
  const selected =
    release && opened && sameRelease(release, opened)
      ? linkedDrawing(owner.context, release)
      : undefined;
  const confirm = useCallback(
    async (signal: AbortSignal) => {
      if (!opened || !release || !sameRelease(opened, release)) throw new Error();
      const current = await reviewDrawing(owner, part, signal).catch(() => null);
      signal.throwIfAborted();
      if (!current?.release || !sameRelease(current.release, opened)) {
        setOpened(undefined);
        setChanged(true);
        refresh();
        throw new Error();
      }
    },
    [opened, release, owner, part, refresh],
  );
  return (
    <>
      <div className="drawing-review-toolbar">
        <PartLookup
          initial={part}
          published
          onCheck={(number) => {
            setOpened(undefined);
            setChanged(false);
            setPart(number);
            refresh();
          }}
        />
        <span>Companion publications only · No Vault sign-in needed</span>
      </div>
      <section
        className="drawing-viewer drawing-published-viewer workspace-side"
        aria-label="Published PDF"
      >
        {!part && <p>Enter the exact part number to find a drawing published by Engineering.</p>}
        {loading && <p role="status">Checking publication…</p>}
        {failed && (
          <p role="alert">Could not verify the published drawing. Reconnect and check again.</p>
        )}
        {changed && (
          <p role="alert">The publication changed. Check the revision before opening it.</p>
        )}
        {result && !release && <p role="status">No published drawing available for {part}.</p>}
        {release && (
          <div className="drawing-publication">
            <h2>Part {part}</h2>
            <ReleaseFacts release={release} />
            {!selected && (
              <button
                className={button}
                onClick={() => {
                  setOpened(release);
                  setChanged(false);
                }}
              >
                View published PDF
              </button>
            )}
          </div>
        )}
        {selected && (
          <DeviceDrawing
            key={JSON.stringify(selected.selection)}
            selected={selected}
            online
            readPreview={readPreview}
            deny={owner.onAccessLost}
            capture={capture}
            confirm={confirm}
          />
        )}
      </section>
    </>
  );
}

function BrowseDrawings({
  instanceId,
  initialQuery = '',
  bookmark,
  navigation,
  active,
  owner,
  open,
}: {
  active: boolean;
  owner: DrawingAuthority;
  open: (mode: 'published' | 'copies', part: string) => void;
  instanceId: string;
  initialQuery?: string;
  bookmark?: DrawingLocation;
  navigation: Ref<() => DrawingLocation>;
}) {
  const [session] = useState(() => new LibrarySession(instanceId, initialQuery));
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const [query, setQuery] = useState(initialQuery);
  const [part, setPart] = useState(
    bookmark?.part ?? (validIndividualPart(initialQuery) ? initialQuery : ''),
  );
  const [selected, setSelected] = useState<SelectedDrawing | null>(null);
  const [previewed, setPreviewed] = useState<Selection>();
  useEffect(() => session.start(), [session]);
  const view = state.view;
  const [resume, setResume] = useState(bookmark);
  const list = useRef<HTMLDivElement>(null);
  const viewer = useRef<HTMLElement>(null);
  const captureReading = useRef<() => DrawingReadingPosition>(null);
  const attemptedOffset = useRef(false);
  const sameLibrary =
    !!resume &&
    !!view &&
    !!resume.context &&
    sameContext(resume.context, view.page.context) &&
    resume.resource === view.page.resource_id &&
    resume.generation === view.page.generation_id &&
    resume.query === query &&
    query === view.query;
  useEffect(() => {
    if (
      !sameLibrary ||
      !resume ||
      !view ||
      state.loading ||
      !state.online ||
      attemptedOffset.current ||
      resume.offset === view.offset ||
      resume.offset >= view.page.total
    )
      return;
    attemptedOffset.current = true;
    void session.page(resume.offset);
  }, [resume, view, state.loading, state.online, sameLibrary, session]);
  const restoredScroll = useRef(false);
  useLayoutEffect(() => {
    if (
      !sameLibrary ||
      !resume ||
      restoredScroll.current ||
      state.loading ||
      view?.offset !== resume.offset ||
      !list.current ||
      !viewer.current
    )
      return;
    restoredScroll.current = true;
    list.current.scrollTop = resume.listTop;
    viewer.current.scrollTop = resume.viewerTop;
  }, [sameLibrary, resume, view, state.loading]);
  const busy = state.loading || state.blocked;
  const mismatch = !!view && !sameContext(view.page.context, owner.context);
  useEffect(() => {
    if (mismatch) owner.onAccessLost();
  }, [mismatch, owner]);
  const review = useDrawingReview(
    owner,
    part,
    active && !!view && state.online && !state.blocked && !mismatch,
    false,
  );
  const readPreview = useReadPreview();
  useEffect(() => {
    if (!view || !state.online || busy || query === view.query) return;
    const timer = window.setTimeout(() => void session.search(query), catalogSearchDelay(query));
    return () => window.clearTimeout(timer);
  }, [session, query, view, state.online, busy]);
  const term = query.trim().toUpperCase();
  const match =
    view && view.query === query && term
      ? (view.page.items.find((item) => item.filename.toUpperCase() === term) ??
        (view.page.total === 1 ? view.page.items[0] : null))
      : null;
  const old = resume?.selected;
  const verified =
    sameLibrary &&
    old &&
    view &&
    sameContext(old.context, view.page.context) &&
    old.resource_id === view.page.resource_id &&
    old.generation_id === view.page.generation_id &&
    view.offset === resume?.offset
      ? view?.page.items.find(
          (item) =>
            item.item_id === old.item_id &&
            item.sha256 === old.sha256 &&
            item.byte_length === old.byte_length,
        )
      : undefined;
  const matched = old ? verified : match;
  const current = selected ?? (matched && view ? select(view, matched) : null);
  useImperativeHandle(
    navigation,
    () => () => ({
      query,
      part,
      offset: view?.query === query ? view.offset : 0,
      context: view?.page.context,
      resource: view?.page.resource_id,
      generation: view?.page.generation_id,
      selected: view?.query === query ? current?.selection : undefined,
      reading: current ? captureReading.current?.() : undefined,
      listTop: list.current?.scrollTop ?? 0,
      viewerTop: viewer.current?.scrollTop ?? 0,
    }),
    [query, part, view, current],
  );
  const status = state.blocked
    ? 'Access unavailable'
    : state.loading
      ? 'Loading…'
      : state.online
        ? 'Connected'
        : view
          ? 'Offline · last received results'
          : 'Unavailable';
  function refresh() {
    review.refresh();
    setResume(undefined);
    setSelected(null);
    void session.refresh();
  }
  function page(offset: number) {
    setResume(undefined);
    setSelected(null);
    void session.page(offset);
  }
  return (
    <>
      <PageHeader
        icon={FileText}
        title="Engineering Drawings"
        subtitle="Shared library"
        badge={
          <WorkspaceStatus online={state.online} blocked={state.blocked} pending={state.loading}>
            {status}
          </WorkspaceStatus>
        }
        actions={
          <button className={`${button} flex items-center gap-2`} disabled={busy} onClick={refresh}>
            <RefreshCw size={14} />
            Refresh library
          </button>
        }
      />
      <div className="drawing-review-toolbar">
        <PartLookup
          initial={part}
          onCheck={(number) => {
            setPart(number);
            review.refresh();
          }}
        />
        <div className="drawing-review-actions">
          <button className={button} onClick={() => open('published', part)}>
            Published drawings
          </button>
          <button className={button} onClick={() => open('copies', part)}>
            Saved copies
          </button>
        </div>
      </div>
      {!mismatch && view && state.online && (
        <ReviewSummary
          owner={owner}
          read={review}
          candidate={
            current && previewed && sameDrawing(current.selection, previewed)
              ? { ...drawingReference(current.selection), ...current.item }
              : undefined
          }
          onOpen={(release) => {
            setResume(undefined);
            setSelected(linkedDrawing(owner.context, release));
          }}
        />
      )}
      <form
        className="drawing-search flex gap-2 px-6 py-3 border-b border-surface-3"
        onSubmit={(event) => {
          event.preventDefault();
          setResume(undefined);
          setSelected(null);
          void session.search(query);
        }}
      >
        <label htmlFor="drawing-search" className="sr-only">
          Search drawing filenames
        </label>
        <Search size={16} aria-hidden="true" />
        <input
          id="drawing-search"
          className="min-w-0 flex-1 rounded border border-surface-3 bg-surface-1 px-3 py-2 text-sm"
          placeholder="Search drawing filenames…"
          maxLength={256}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setResume(undefined);
            setSelected(null);
          }}
        />
      </form>
      {state.message && (
        <p className="px-6 py-3 text-sm text-steel" role={state.blocked ? 'alert' : 'status'}>
          {state.message}
        </p>
      )}
      {view && !state.blocked && !mismatch && (
        <div className="drawing-library">
          <section className="drawing-list" aria-label="Drawing results">
            <div className="px-6 py-2 text-xs text-steel">
              {view.page.total} {view.page.total === 1 ? 'drawing' : 'drawings'}
              {view.query ? ` matching “${view.query}”` : ''} · Library received{' '}
              {new Date(view.status.observed_at!).toLocaleString()}
            </div>
            {state.loading ? (
              <p className="p-6 text-steel" role="status">
                Loading drawings…
              </p>
            ) : (
              <div ref={list} className="min-h-0 flex-1 overflow-auto">
                {view.page.items.length === 0 ? (
                  <p className="p-6 text-steel">No drawings match this search.</p>
                ) : (
                  <ul className="workspace-drawings px-3 pb-3">
                    {view.page.items.map((item) => (
                      <li key={item.item_id}>
                        <button
                          className={`flex w-full items-center justify-between gap-3 rounded px-3 py-2 text-left text-sm hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent ${current?.item.item_id === item.item_id ? 'bg-surface-2 text-lift' : 'text-steel'}`}
                          aria-pressed={current?.item.item_id === item.item_id}
                          onClick={() => {
                            setResume(undefined);
                            setSelected(select(view, item));
                          }}
                        >
                          <span className="flex min-w-0 items-center gap-3">
                            <FileText size={17} aria-hidden="true" />
                            <span className="break-all">
                              {item.filename}
                              {review.result && (
                                <small className="block">
                                  {review.result.release &&
                                  sameOriginal(
                                    review.result.release.original,
                                    select(view, item).selection,
                                  )
                                    ? 'Approved · Rev ' + review.result.release.drawing_revision
                                    : 'Filename candidate'}
                                </small>
                              )}
                            </span>
                          </span>
                          <span className="shrink-0 text-xs">
                            {item.page_count} {item.page_count === 1 ? 'page' : 'pages'}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            <div className="flex items-center gap-3 px-6 py-3 border-t border-surface-3">
              <button
                className={button}
                disabled={busy || !state.online || view.offset === 0}
                onClick={() => page(Math.max(0, view.offset - 100))}
              >
                Previous
              </button>
              <span className="text-xs text-steel">
                {view.page.total ? view.offset + 1 : 0}–{view.offset + view.page.items.length} of{' '}
                {view.page.total}
              </span>
              <button
                className={button}
                disabled={busy || !state.online || view.page.next_offset === null}
                onClick={() => page(view.page.next_offset!)}
              >
                Next
              </button>
            </div>
          </section>
          <aside
            ref={viewer}
            className="drawing-viewer workspace-side"
            aria-label="Selected drawing"
          >
            {current ? (
              <DeviceDrawing
                key={JSON.stringify(current.selection)}
                selected={current}
                reading={verified ? resume?.reading : undefined}
                capture={captureReading}
                onVerified={setPreviewed}
                online={state.online}
                readPreview={readPreview}
                deny={session.denyAccess}
              />
            ) : (
              <p className="text-sm text-steel">Select a drawing to view it here.</p>
            )}
          </aside>
        </div>
      )}
    </>
  );
}

function DrawingPartNumber({ filename, context }: { filename: string; context: ServiceContext }) {
  const [number, setNumber] = useState<string | null>(null);
  useEffect(() => {
    const candidates = drawingPartCandidates(filename);
    if (!candidates.length) return;
    const stop = new AbortController();
    void queryInventory({
      headers: { 'X-PCMRP-Contract': 'companion-v1' },
      body: {
        column_filters: { partno: { type: 'set', values: candidates } },
        limit: candidates.length,
      },
      signal: stop.signal,
    })
      .then(({ data }) => {
        if (
          !stop.signal.aborted &&
          data?.contract === 'companion-v1' &&
          sameContext(context, data.context)
        ) {
          setNumber(
            candidates.find((part) => data.result.items.some((row) => row.partno === part)) ?? null,
          );
        }
      })
      .catch(() => {
        if (!stop.signal.aborted) setNumber(null);
      });
    return () => stop.abort();
  }, [filename, context]);
  return (
    number && (
      <p className="text-sm text-steel">
        Inventory part <PartNumberLink partNumber={number} />
      </p>
    )
  );
}

function DeviceDrawing({
  selected,
  confirm,
  onVerified,
  online,
  readPreview,
  deny,
  reading,
  capture,
}: {
  confirm?: (signal: AbortSignal) => Promise<void>;
  onVerified?: (selection?: Selection) => void;
  reading?: DrawingReadingPosition;
  capture: Ref<() => DrawingReadingPosition>;
  selected: SelectedDrawing;
  online: boolean;
  readPreview: (
    selection: Selection,
    online: boolean,
    signal: AbortSignal,
  ) => Promise<{ data: string; saved: boolean }>;
  deny: () => void;
}) {
  const { selection, item } = selected;
  const [preview, setPreview] = useState('');
  const [available, setAvailable] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [message, setMessage] = useState('');
  // A freshly computed unique search result can be selected without a click.
  // Identical selections keep the same mounted viewer and only load once.
  const [pinned] = useState(selection);
  const action = useRef<AbortController | null>(null);
  useEffect(() => () => action.current?.abort(), []);
  useEffect(() => {
    const stop = new AbortController();
    const checked = confirm ? confirm(stop.signal) : Promise.resolve();
    void checked
      .then(() => readPreview(pinned, online, stop.signal))
      .then((result) => {
        if (stop.signal.aborted) return;
        if (
          typeof result.data !== 'string' ||
          result.data.length !== Math.ceil(pinned.byte_length / 3) * 4
        )
          throw new Error('The drawing preview is incomplete.');
        setPreview(result.data);
        onVerified?.(pinned);
        setAvailable(result.saved);
        setFailure('');
      })
      .catch((error: unknown) => {
        if (stop.signal.aborted) return;
        if (String(error) === 'Shared drawing access unavailable') {
          deny();
          return;
        }
        setPreview('');
        setFailure(typeof error === 'string' ? error : 'This drawing could not be displayed.');
      });
    return () => {
      stop.abort();
      onVerified?.();
    };
  }, [readPreview, pinned, online, attempt, deny, confirm, onVerified]);

  async function act(operation: 'download' | 'folder' | 'open') {
    if (busy || action.current) return;
    const stop = new AbortController();
    action.current = stop;
    setBusy(true);
    setMessage('');
    try {
      if (confirm) await confirm(stop.signal);
      stop.signal.throwIfAborted();
      if (!available) {
        const result = await sidecarCall<{ available: boolean }>(
          'service.drawing.download',
          pinned,
        );
        if (!result.available) throw new Error('The copy could not be verified.');
        stop.signal.throwIfAborted();
        setAvailable(true);
      }
      if (operation !== 'download') {
        if (confirm && !available) await confirm(stop.signal);
        stop.signal.throwIfAborted();
        await sidecarCall(`service.drawing.${operation}`, pinned);
        setMessage(
          operation === 'folder' ? 'Opened the device folder.' : 'Opened in your PDF viewer.',
        );
      }
    } catch (error) {
      if (stop.signal.aborted) return;
      if (String(error) === 'Shared drawing access unavailable') deny();
      else setMessage(typeof error === 'string' ? error : 'The original could not be opened.');
    } finally {
      action.current = null;
      setBusy(false);
    }
  }
  return (
    <>
      <div className="drawing-heading">
        <div>
          <h2>{item.filename}</h2>
          {online && !confirm && (
            <DrawingPartNumber filename={item.filename} context={pinned.context} />
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            className={button}
            disabled={busy || !online || available || !preview}
            onClick={() => void act('download')}
          >
            {available ? 'Saved offline' : 'Keep offline'}
          </button>
          <button
            className={button}
            disabled={busy || (!online && !available)}
            onClick={() => void act('open')}
          >
            Open original
          </button>
          {available && (
            <button className={button} disabled={busy} onClick={() => void act('folder')}>
              Show in folder
            </button>
          )}
        </div>
      </div>
      {message && (
        <p role="status" className="px-3 text-sm">
          {message}
        </p>
      )}
      {preview ? (
        <Suspense fallback={<p className="p-4">Opening drawing…</p>}>
          <DrawingPreview
            encoded={preview}
            filename={item.filename}
            reading={reading}
            capture={capture}
          />
        </Suspense>
      ) : failure ? (
        <div role="alert" className="p-4">
          <p>{failure}</p>
          <button
            className={button}
            onClick={() => {
              setFailure('');
              setAttempt(attempt + 1);
            }}
          >
            Retry preview
          </button>
        </div>
      ) : (
        <p role="status" className="p-4 text-sm">
          Opening drawing…
        </p>
      )}
    </>
  );
}

function useReadPreview() {
  const previewQueue = useRef(Promise.resolve());
  const readPreview = useCallback((selection: Selection, online: boolean, signal: AbortSignal) => {
    const result = previewQueue.current.then(() => {
      signal.throwIfAborted();
      return sidecarCall<{ data: string; saved: boolean }>(
        online ? 'service.drawing.preview' : 'service.drawing.preview-local',
        selection,
      );
    });
    previewQueue.current = result.then(
      () => {},
      () => {},
    );
    return result;
  }, []);
  return readPreview;
}

export function BomDrawing({
  context,
  part,
  pendingComponent = false,
  onAccessLost,
}: {
  context: ServiceContext;
  part: string;
  pendingComponent?: boolean;
  onAccessLost: () => void;
}) {
  const [session] = useState(() => new LibrarySession(context.instance_id, part));
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  useEffect(() => session.start(), [session]);
  const [chosen, setChosen] = useState<SelectedDrawing>();
  const readPreview = useReadPreview();
  const capture = useRef<() => DrawingReadingPosition>(null);
  const view = state.view;
  const mismatch = !!view && !sameContext(view.page.context, context);
  const review = useDrawingReview(
    { context, onAccessLost },
    part,
    !!view && state.online && !state.blocked && !mismatch && !pendingComponent,
    false,
  );
  useEffect(() => {
    if (mismatch || state.blocked) onAccessLost();
  }, [mismatch, state.blocked, onAccessLost]);
  if (!view || view.query !== part || mismatch || state.blocked)
    return (
      <p role="status">
        {state.loading ? 'Looking for drawings…' : state.message || 'Drawing library unavailable.'}
      </p>
    );
  const items = view.page.items;
  const release = review.result?.release;
  const verified =
    release && release.original.resource_id === view.page.resource_id
      ? linkedDrawing(context, release)
      : null;
  const candidates = items.map((item) => select(view, item));
  if (verified && !candidates.some((entry) => sameOriginal(entry.selection, verified.selection)))
    candidates.unshift(verified);
  const unique = soleBomDrawing(part, items, view.page.total);
  const selected =
    chosen ?? (review.loading ? null : (verified ?? (unique ? select(view, unique) : null)));
  const approved = !!selected && !!verified && sameOriginal(selected.selection, verified.selection);
  const selectedIndex = selected
    ? candidates.findIndex((entry) => sameOriginal(entry.selection, selected.selection))
    : -1;
  return (
    <>
      {pendingComponent && (
        <p role="status">
          This proposed component still needs review. Filenames are candidates only.
        </p>
      )}
      {review.loading && <p role="status">Checking the approved drawing…</p>}
      {review.failed && <p role="status">Drawing approval unavailable. Check with Engineering.</p>}
      {release && verified && (
        <details className="drawing-bom-review">
          <summary>
            {part} · {approved ? 'Approved original' : 'Approved drawing'} · Rev{' '}
            {release.drawing_revision}
          </summary>
          <ReleaseFacts release={release} />
          {!approved && (
            <button className={button} onClick={() => setChosen(verified)}>
              View approved PDF
            </button>
          )}
        </details>
      )}
      {selected && !approved && (
        <p className="text-sm text-steel">
          Filename candidate · Confirm the print revision with Engineering.
        </p>
      )}
      {!!candidates.length && (candidates.length > 1 || !selected) && (
        <label>
          Drawing
          <select
            value={selectedIndex >= 0 ? String(selectedIndex) : ''}
            onChange={(e) =>
              setChosen(e.target.value === '' ? undefined : candidates[Number(e.target.value)])
            }
          >
            <option value="">Choose a drawing</option>
            {candidates.map(({ item: i, selection }, index) => (
              <option key={selection.generation_id + '/' + i.item_id} value={index}>
                {i.filename} ·{' '}
                {verified && sameOriginal(selection, verified.selection) ? 'Approved' : 'Candidate'}
              </option>
            ))}
          </select>
        </label>
      )}
      {selected ? (
        <DeviceDrawing
          key={JSON.stringify(selected.selection)}
          selected={selected}
          online={state.online}
          readPreview={readPreview}
          deny={onAccessLost}
          capture={capture}
        />
      ) : (
        !review.loading && (
          <p>
            {items.length
              ? 'Select a matching filename to preview.'
              : 'No drawing found for ' + part + '.'}
          </p>
        )
      )}
      {view.page.total > items.length && (
        <button
          className="bom-link"
          onClick={() => {
            setChosen(undefined);
            void session.page(view.page.next_offset ?? 0);
          }}
        >
          {view.page.next_offset === null ? 'First drawing results' : 'More drawing results'}
        </button>
      )}
    </>
  );
}
