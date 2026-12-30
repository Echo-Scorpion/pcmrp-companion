import { useUiText } from '../interfaceLanguage';
import { lazy, Suspense, useContext, useEffect, useRef, useState, type DragEvent } from 'react';
import {
  Archive,
  ArrowDownUp,
  CheckSquare,
  CopyPlus,
  Folder,
  FolderOpen,
  Folders,
  PencilLine,
  QrCode,
  RefreshCw,
  X,
} from 'lucide-react';
import type { ProcedureSummary as Row, SopLink } from '../generated/types.gen';
import { LeanHeading, LeanLoading, LeanProblem } from '../LeanShared';
import type { LeanOwner } from '../leanClient';
import { LeanDraftContext, useLeanDraft } from '../leanDrafts';
import { applyFolder } from '../procedureFinder/criteria';
import { useLeanData, useLeanTask } from '../leanHooks';
import {
  allFolders,
  catalogRows,
  foldersFor,
  selectedRows,
  selectionKey,
  selectRange,
  type Filters,
} from './catalog';
import { archivePort, readCatalog, requestLabel, type Location } from './libraryClient';
import { exportProcedures } from './archive';
import { archiveMessage, canCancelArchive, type ArchiveStatus } from './archiveStatus';
import BatchReview from './BatchReview';
import GroupCopy from '../procedureSites/GroupCopyPanel';
import GroupResume from './GroupResume';
import { finishGroup, resumeGroup, type Group } from './groupProgress';
import { revisionLimit } from './batchDetails';
import DirectoryRows from './DirectoryRows';
import FolderLabel from './FolderLabel';
import ArrangeLibrary from './ArrangeLibrary';
import { shownPath } from './order';
import VisitorLinks from '../postedGuides';
import ExportAll from '../procedureManuals/ExportAll';
import './directory.css';
const ManualSet = lazy(() => import('../procedureManuals/ManualSet'));

type Props = {
  owner: LeanOwner;
  scan?: string;
  move?: SopLink;
  open: (row: Row) => void;
  back: () => void;
  pictures?: () => void;
};
type Draft = { filter: Filters; search: string; scan?: string };
const empty: Draft = { filter: allFolders, search: '' };
const ordered = (values: string[]) =>
  [...new Set(values)].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));

export default function ProcedureLibrary({ owner, open, back, scan, pictures, move }: Props) {
  const t = useUiText();
  const [state, update] = useLeanDraft<Draft>(['folder-lookup', scan], () => ({ ...empty, scan }));
  const [query, submit] = useState(state.search.trim());
  const [selection, select] = useLeanDraft<string[]>(['folder-picks', scan], []);
  const anchor = useRef<string | undefined>(undefined);
  const active = useRef<AbortController | null>(null);
  const drag = useRef<Row[]>([]);
  const [over, highlight] = useState<string>();
  const [message, tell] = useState<ArchiveStatus>();
  const [label, showLabel] = useState<Location>();
  const [exporting, showExport] = useState(false);
  const [importing, showImport] = useState(false);
  const [arranging, arrange] = useState(false);
  const mayImport = owner.supervise && owner.documents && owner.superviseDocuments;
  const book = useContext(LeanDraftContext);
  const [edit, review] = useState<{
    rows: Row[];
    destination?: string;
    resume?: Group;
    mode?: Group['mode'];
  }>();
  const task = useLeanTask();
  const directory = useLeanData(owner, readCatalog, { search: move ? '' : query });
  useEffect(() => {
    const timer = setTimeout(() => submit(state.search.trim()), 220);
    return () => clearTimeout(timer);
  }, [state.search]);

  const busy = task.busy;
  const loading = query !== state.search.trim() || !directory.data;
  const rows = directory.data?.rows ?? [];
  const scanned = state.scan ? directory.data?.locations.get(state.scan) : undefined;
  const unresolved = !!state.scan && !loading && !scanned;
  const filter = scanned ? { ...state.filter, folder: scanned.name } : state.filter;
  const layout = directory.data?.layout;
  const folders = foldersFor(rows, layout);
  const unfiled = catalogRows(rows, { ...allFolders, folder: '' }).length;
  const missingFolder = folders.some((f) => f.path === filter.folder) ? null : filter.folder;
  const visible = loading || unresolved ? [] : catalogRows(rows, filter, layout);
  const picked = selectedRows(visible, selection);
  const checked = new Set(picked.map(selectionKey));
  const chosen = [...(directory.data?.locations.values() ?? [])].find(
    (entry) => entry.name === filter.folder,
  );
  const stations = ordered([...rows.map((item) => item.station), filter.station].filter(Boolean));
  const tags = ordered([...rows.flatMap((item) => item.tags ?? []), filter.tag].filter(Boolean));

  function clear() {
    anchor.current = undefined;
    select([]);
    task.clearError();
    tell(undefined);
  }
  function change(fields: Partial<Filters>, search = state.search) {
    if (busy) return;
    clear();
    update({ filter: { ...filter, ...fields }, search });
  }
  function pick(row: Row, on: boolean, range: boolean) {
    const keys = selectRange(visible, selection, row, on, range ? anchor.current : undefined);
    if (!range || !anchor.current) anchor.current = row.procedure_id;
    select(keys);
    task.clearError();
    tell(undefined);
  }
  function startDrag(event: DragEvent, row?: Row) {
    if (
      !row ||
      !owner.supervise ||
      busy ||
      (picked.length > revisionLimit && checked.has(selectionKey(row)))
    ) {
      drag.current = [];
      highlight(undefined);
      return;
    }
    drag.current = checked.has(selectionKey(row)) ? picked : [row];
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('application/x-companion-procedures', 'selection');
  }
  function folderButton(name: string, path: string | null, count: number, depth = 0) {
    const link = path !== null && owner.supervise && !busy;
    const Icon = path === null ? Folders : filter.folder === path ? FolderOpen : Folder;
    return (
      <button
        type="button"
        key={path ?? '/'}
        className={over === path ? 'pl-place' : ''}
        aria-pressed={filter.folder === path}
        aria-label={path ? shownPath(layout, path) : name}
        title={path ? shownPath(layout, path) : name}
        style={{ paddingInlineStart: 10 + Math.min(depth, 5) * 15 }}
        onClick={() => change({ folder: path })}
        onDragOver={(event) => {
          if (!link || !drag.current.length || path === null) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'move';
          highlight(path);
        }}
        onDragLeave={() => highlight(undefined)}
        onDrop={(event) => {
          event.preventDefault();
          const pending = drag.current;
          drag.current = [];
          highlight(undefined);
          if (
            link &&
            path !== null &&
            pending.length &&
            pending.every((item) => visible.includes(item))
          ) {
            review({ rows: pending, destination: path });
          }
        }}
      >
        <Icon size={16} aria-hidden />
        <span>{name}</span>
        <small>{count}</small>
      </button>
    );
  }
  function saveZip() {
    if (!owner.supervise || busy || !picked.length) return;
    tell({ kind: 'starting' });
    void task.run<ArchiveStatus>(async (signal) => {
      const controller = new AbortController();
      active.current = controller;
      const combined = AbortSignal.any([controller.signal, signal]);
      try {
        const saved = await exportProcedures(
          picked,
          archivePort(owner, combined, { rows, search: move ? '' : query }),
          combined,
          tell,
        );
        return { kind: saved ? 'saved' : 'dismissed' };
      } catch (error) {
        if (controller.signal.aborted) return { kind: 'aborted' };
        throw error;
      } finally {
        active.current = null;
      }
    }, tell);
  }

  if (edit && owner.supervise) {
    const Editor = edit.mode === 'copy' ? GroupCopy : BatchReview;
    return (
      <>
        <LeanHeading
          title={
            edit.mode === 'copy'
              ? t('Copy selected to another site')
              : t('Review a group of changes')
          }
        />
        <Editor
          owner={owner}
          sites={directory.data?.sites ?? []}
          selected={edit.rows}
          destination={edit.destination}
          resume={edit.resume}
          close={(done) => {
            review(undefined);
            if (done) {
              clear();
              directory.reload();
            }
          }}
        />
      </>
    );
  }
  const progress = owner.supervise ? resumeGroup(book, rows, directory.data?.sites) : undefined;
  if (progress)
    return (
      <>
        <LeanHeading title={t('Resume group review')} back={back} />
        {!directory.data ? (
          <LeanLoading {...directory} />
        ) : (
          <GroupResume
            progress={progress}
            resume={() =>
              review({
                rows: progress.remaining,
                mode: progress.group.mode,
                destination: progress.group.destination,
                resume: progress.group,
              })
            }
            finish={() => {
              finishGroup(book, progress.group);
              clear();
              directory.reload();
            }}
          />
        )}
      </>
    );
  if (move) {
    // Re-read the approved row and respect any interrupted batch before proposing a move.
    const selected =
      owner.supervise &&
      rows.find(
        (item) =>
          item.procedure_id === move.procedure_id &&
          item.revision === move.revision &&
          item.status === 'approved',
      );
    return (
      <>
        <LeanHeading
          title={t('Move to folder') + ' · ' + move.procedure_id}
          back={selected ? undefined : back}
        />
        {!directory.data ? (
          <LeanLoading {...directory} />
        ) : selected ? (
          <BatchReview
            owner={owner}
            selected={[selected]}
            destination={selected.folder ?? ''}
            moving
            close={back}
          />
        ) : (
          <p className="lean-caution" role="alert">
            {t('No matching approved procedures.')}
          </p>
        )}
      </>
    );
  }
  if (arranging && owner.supervise)
    return (
      <ArrangeLibrary
        owner={owner}
        start={filter.folder ?? ''}
        close={(changed) => {
          arrange(false);
          if (changed) {
            change({ order: 'team' });
            directory.reload();
          }
        }}
      />
    );
  if (label)
    return <FolderLabel owner={owner} location={label} close={() => showLabel(undefined)} />;
  if (exporting && owner.supervise)
    return <ExportAll owner={owner} close={() => showExport(false)} />;
  if (importing && mayImport)
    return (
      <Suspense fallback={<p role="status">{t('Preparing manual import…')}</p>}>
        <ManualSet
          owner={owner}
          close={() => {
            showImport(false);
            directory.reload();
          }}
        />
      </Suspense>
    );

  return (
    <>
      <LeanHeading title={t('Approved procedures')} back={busy ? undefined : back}>
        {layout?.snapshot && owner.supervise && (
          <button type="button" disabled={busy || loading} onClick={() => arrange(true)}>
            <ArrowDownUp size={16} />
            {t('Arrange library')}
          </button>
        )}
        {mayImport && (
          <button type="button" disabled={busy} onClick={() => showImport(true)}>
            {t('Import manuals')}
          </button>
        )}
        {owner.supervise && (
          <button type="button" disabled={busy} onClick={() => showExport(true)}>
            <Archive size={15} /> {t('Export all')}
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            clear();
            directory.reload();
          }}
        >
          <RefreshCw size={16} />
          {t('Refresh')}
        </button>
        {owner.supervise && (
          <button
            type="button"
            disabled={busy}
            onClick={() => showLabel(requestLabel)}
            title={t('Preview a QR label employees scan to request a new instruction')}
          >
            <QrCode size={16} />
            {t('Request QR label')}
          </button>
        )}
      </LeanHeading>
      <div className="lean-body lean-stack pl-library">
        <fieldset className="lean-toolbar pl-filter" disabled={busy}>
          <label className="lean-grow">
            {t('Search approved instructions')}
            <input
              type="search"
              maxLength={96}
              placeholder={t('Example: bracket & weld')}
              value={state.search}
              onChange={(e) => change({}, e.target.value)}
            />
          </label>
          <label>
            {t('Station')}
            <select value={filter.station} onChange={(e) => change({ station: e.target.value })}>
              <option value="">{t('All stations')}</option>
              {stations.map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </label>
          <label className="pl-location">
            {t('Folder')}
            <select
              value={filter.folder ?? '/'}
              onChange={(event) =>
                change({ folder: event.target.value === '/' ? null : event.target.value })
              }
            >
              <option value="/">
                {t('All folders (')}
                {rows.length})
              </option>
              <option value="">
                {t('Unfiled (')}
                {unfiled})
              </option>
              {missingFolder && <option value={missingFolder}>{missingFolder} (0)</option>}
              {folders.map((f) => (
                <option key={f.path} value={f.path}>
                  {shownPath(layout, f.path)} ({f.count})
                </option>
              ))}
            </select>
          </label>
          <label>
            {t('Tag')}
            <select value={filter.tag} onChange={(e) => change({ tag: e.target.value })}>
              <option value="">{t('All tags')}</option>
              {tags.map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </label>
          <label>
            {t('Sort by')}
            <select
              value={filter.order === 'team' && !layout ? 'number' : filter.order}
              onChange={(e) => change({ order: e.target.value as Filters['order'] })}
            >
              {layout && <option value="team">{t('Team order')}</option>}
              <option value="number">{t('Procedure ID')}</option>
              <option value="name">{t('Title')}</option>
              <option value="changed">{t('Recently changed')}</option>
              <option value="review">{t('Review date')}</option>
            </select>
          </label>
          <button type="button" onClick={() => change(allFolders, '')}>
            {t('Clear filters')}
          </button>
          {pictures && book && (
            <button
              type="button"
              disabled={loading || unresolved || !visible.length}
              onClick={() => {
                applyFolder(book, filter, query);
                pictures();
              }}
            >
              {t('Show approved results in Pictures')}
            </button>
          )}
        </fieldset>
        {!!directory.error && <LeanLoading {...directory} />}
        {unresolved && (
          <LeanProblem
            message={t(
              'This code has no approved instructions in this library. Check the label or browse the folders.',
            )}
          />
        )}
        {task.error ? (
          <LeanProblem message={task.error} />
        ) : (
          message && (
            <div role="status" className="lean-line lean-note">
              {archiveMessage(message, t)}
              {busy && canCancelArchive(message) && (
                <button type="button" onClick={() => active.current?.abort()}>
                  {t('Cancel export')}
                </button>
              )}
            </div>
          )
        )}
        <fieldset className="pl-library-grid" disabled={busy} aria-busy={loading}>
          <nav className="pl-tree" aria-label={t('Folder list')}>
            <div className="pl-tree-title">{t('Folders')}</div>
            {folderButton(t('All folders'), null, rows.length)}
            {folderButton(t('Unfiled'), '', unfiled)}
            {missingFolder && folderButton(missingFolder, missingFolder, 0)}
            {folders.map((f) => folderButton(f.name, f.path, f.count, f.depth))}
          </nav>
          <section className="pl-main">
            <div className="lean-line pl-head">
              <h3>
                {filter.folder === null
                  ? t('All folders')
                  : shownPath(layout, filter.folder) || t('Unfiled')}{' '}
                {!loading && (
                  <small>
                    {visible.length} {visible.length === 1 ? t('instruction') : t('instructions')}
                  </small>
                )}
              </h3>
              {owner.supervise && chosen && !directory.data?.governed && (
                <VisitorLinks owner={owner} title={chosen.name} target={{ folder: chosen.name }} />
              )}
              {owner.supervise && chosen && (
                <button
                  type="button"
                  onClick={() => showLabel(chosen)}
                  title={t('Preview a QR label for this folder and its subfolders')}
                >
                  <QrCode size={15} />
                  {t('Folder QR label')}
                </button>
              )}
            </div>
            {owner.supervise && (
              <div className="lean-actions pl-bar">
                <button
                  type="button"
                  disabled={loading || !visible.length}
                  onClick={() => {
                    clear();
                    if (picked.length !== visible.length) select(visible.map(selectionKey));
                  }}
                >
                  {picked.length && picked.length === visible.length ? (
                    <>
                      <X size={15} />
                      {t('Clear selection')}
                    </>
                  ) : (
                    <>
                      <CheckSquare size={15} />
                      {t('Select all shown')}
                    </>
                  )}
                </button>
                {visible.length > revisionLimit && (
                  <button
                    type="button"
                    onClick={() => {
                      clear();
                      select(visible.slice(0, revisionLimit).map(selectionKey));
                    }}
                  >
                    {t('Select first')} {revisionLimit}
                  </button>
                )}
                {picked.length ? (
                  <>
                    <strong>
                      {picked.length} {t('selected')}
                    </strong>
                    <button
                      type="button"
                      className="lean-primary"
                      disabled={picked.length > revisionLimit}
                      onClick={() => review({ rows: picked })}
                    >
                      <PencilLine size={15} />
                      {t('Revise selected')}
                    </button>
                    {(directory.data?.sites?.length ?? 0) > 1 && (
                      <button
                        type="button"
                        disabled={picked.length > revisionLimit}
                        onClick={() => review({ rows: picked, mode: 'copy' })}
                      >
                        <CopyPlus size={15} aria-hidden />
                        {t('Copy selected to another site')}
                      </button>
                    )}
                    {picked.length > revisionLimit && (
                      <small role="status">
                        {t('Choose up to')} {revisionLimit}{' '}
                        {t('procedures per review. You can still export the full selection.')}
                      </small>
                    )}
                    <button
                      type="button"
                      onClick={saveZip}
                      title={t('Includes Word copies, media, translations and revision data')}
                    >
                      <Archive size={15} />
                      {t('Export ZIP')}
                    </button>
                    {picked.length !== visible.length && (
                      <button type="button" onClick={clear}>
                        {t('Clear selection')}
                      </button>
                    )}
                  </>
                ) : (
                  <small>
                    {t(
                      'Select instructions to revise titles, station, layout, folders, tags or review dates. You can also export the selection.',
                    )}
                    <span className="pl-drag-hint">
                      {' '}
                      {t('Drag onto a folder to review a move.')}
                    </span>
                  </small>
                )}
              </div>
            )}
            {directory.error ? null : loading ? (
              <p role="status" className="pl-empty">
                {t('Loading instructions…')}
              </p>
            ) : (
              <DirectoryRows
                key={JSON.stringify([query, filter])}
                rows={visible}
                layout={layout}
                checked={checked}
                supervisor={owner.supervise}
                onOpen={open}
                onSelect={pick}
                onDrag={startDrag}
              />
            )}
          </section>
        </fieldset>
      </div>
    </>
  );
}
