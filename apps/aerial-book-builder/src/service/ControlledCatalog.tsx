import { useDocumentTypes } from './documentFiling/useDocumentTypes';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  Expand,
  Files,
  Folder,
  LayoutGrid,
  List,
  Minimize2,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { libraryIndex, menuKey } from './workspaceMenuKeys';
import type { ControlledRights } from './ControlledAccess';
import { wordMime } from './procedureManuals/manual';
import type { ControlledDesk } from './ControlledVisit';
import { ControlledDetailView } from './ControlledDetailView';
import { PublicationStatus } from './ControlledFacts';
import { ControlledFilters } from './ControlledFilters';
import { ControlledThumbnail } from './ControlledThumbnail';
import { useControlledLoad } from './useControlledTask';
import { reference, scopeText, selectionFor, workflow } from './controlledModel';
import {
  filterDescription,
  groupedQuery,
  thumbnailQueue,
  statusGroups,
  type LibraryDetail,
  type LibraryItem,
  type LibraryQuery,
} from './controlledLibrary';
import { libraryWorkbook } from './controlledExcel';
import ExcelExport from './ExcelExport';
import type { WorkSelection } from './controlledClient';
import type { ControlledReceipt, ControlledScope } from './generated/types.gen';

type CatalogProps = ControlledRights &
  ControlledDesk & {
    query: LibraryQuery;
    selected?: WorkSelection;
    grid: boolean;
    setGrid: (grid: boolean) => void;
    browse: (query: LibraryQuery, selection?: WorkSelection) => void;
    select: (selection: WorkSelection) => void;
    edit: (basis?: LibraryDetail, restore?: boolean, startWordEdit?: boolean) => void;
    saved: (receipt: ControlledReceipt, message: string, scope?: ControlledScope) => void;
    drill: (current: WorkSelection, next: LibraryQuery, selection?: WorkSelection) => void;
    goBack?: () => void;
  };

function isSelected(item: LibraryItem, selection?: WorkSelection) {
  return item.link
    ? selection?.link_id === item.link.link_id
    : selection?.code === item.publication.code &&
        (!selection.revision || selection.revision === item.publication.revision);
}

function moveFocus(event: KeyboardEvent<HTMLUListElement>) {
  const key = menuKey(event.nativeEvent);
  if (!key || !['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key))
    return;
  const options = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>('button.cd-item'),
  );
  const current = options.indexOf(event.target as HTMLButtonElement);
  if (current < 0) return;
  const firstTop = options[0].getBoundingClientRect().top;
  const nextRow = options.findIndex(
    (option) => Math.abs(option.getBoundingClientRect().top - firstTop) > 1,
  );
  const index = libraryIndex(
    key,
    current,
    options.length,
    nextRow > 0 ? nextRow : options.length,
    getComputedStyle(event.currentTarget).direction === 'rtl',
  );
  if (index !== undefined) {
    event.preventDefault();
    options[index].focus();
  }
}

function Row({
  item,
  grid,
  selected,
  select,
  client,
  queue,
}: Pick<CatalogProps, 'grid' | 'selected' | 'select' | 'client'> & {
  item: LibraryItem;
  queue: ReturnType<typeof thumbnailQueue>;
}) {
  const { publication: p, link, card } = item;
  const scope = scopeText(link?.scope ?? p.scope);
  const date = link?.updated ?? link?.issued ?? p.approved;
  const group = card?.organization;
  return (
    <li>
      <button
        type="button"
        className="cd-item"
        aria-pressed={isSelected(item, selected)}
        onClick={() => select(selectionFor(item))}
      >
        {grid && <ControlledThumbnail client={client} queue={queue} item={item} />}
        <span className="cd-item-top">
          <span>{reference(p)}</span>
          <PublicationStatus publication={p} />
        </span>
        <strong>{p.title}</strong>
        {scope && <span className="cd-item-work">{scope}</span>}
        <span className="cd-item-meta">
          {workflow(item)}
          {link?.exceptions.length ? ' · Exception' : ''}
          {!link &&
            card &&
            (p.kind === 'form'
              ? ' · ' + card.field_count + (card.field_count === 1 ? ' field' : ' fields')
              : ' · ' +
                (card.file?.media_type === wordMime
                  ? 'DOCX'
                  : card.file?.media_type.split('/')[1].toUpperCase()))}
          {' · '}
          <time dateTime={date.at} title={new Date(date.at).toLocaleString()}>
            {new Date(date.at).toLocaleDateString()}
          </time>
        </span>
        {group?.folder && (
          <span className="cd-item-folder">
            <Folder size={13} />
            {group.folder}
          </span>
        )}
        {card?.review_due && <span className="cd-flag">Review due · {group?.review_on}</span>}
      </button>
    </li>
  );
}

export function ControlledCatalog(props: CatalogProps) {
  const {
    client,
    query,
    selected,
    grid,
    setGrid,
    browse,
    select,
    edit,
    supervisor,
    saved,
    drill,
    goBack,
  } = props;
  const forms = client.system === 'forms';
  const types = useDocumentTypes();
  const linked = query.view === 'links';
  const history = query.view === 'history';
  const catalogLabel = forms ? 'Templates' : 'Library';
  const linkedLabel = forms ? 'Issued forms' : 'Pinned to work';
  const { data, error, retry } = useControlledLoad((signal) =>
    client.list({ ...query, include_summary: true }, signal),
  );
  const { summary } = data ?? {};
  const folders = summary?.folders ?? [];
  const [queue] = useState(thumbnailQueue);
  const [filters, setFilters] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const expandButton = useRef<HTMLButtonElement>(null);
  const showList = useRef<HTMLButtonElement>(null);
  const [search, setSearch] = useState(query.search ?? '');
  const [initial, setInitial] = useState<WorkSelection>();
  const searchBox = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLElement>(null);
  const offset = query.offset ?? 0;
  const count = data?.items.length ?? 0;
  const page = (offset: number) => browse({ ...query, offset });
  const filterText = filterDescription(query, types);
  const selectedGroup = query.state ?? query.status ?? 'all';
  const filtered = !!(query.search || filterText || selectedGroup !== 'all');
  const clear = () => browse({ view: query.view, code: query.code, revision: query.revision });
  // Keep the exact initial revision or issue across rechecks and reordering.
  if (!selected && !initial && data?.items[0]) setInitial(selectionFor(data.items[0]));
  const selection = selected ?? initial;
  const current = data?.items.find((item) => isSelected(item, selection));
  function expand(value: boolean) {
    setExpanded(value);
    requestAnimationFrame(() => (value ? showList : expandButton).current?.focus());
  }
  useEffect(() => {
    if (!expanded) return;
    function restore(event: globalThis.KeyboardEvent) {
      if (
        event.key === 'Escape' &&
        !event.defaultPrevented &&
        !document.querySelector('dialog[open]')
      ) {
        event.preventDefault();
        expand(false);
      }
    }
    document.addEventListener('keydown', restore);
    return () => document.removeEventListener('keydown', restore);
  }, [expanded]);
  useEffect(() => {
    function focusSearch(e: globalThis.KeyboardEvent) {
      if (
        e.defaultPrevented ||
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        e.key !== '/' ||
        document.querySelector('dialog[open]') ||
        (e.target instanceof HTMLElement &&
          (e.target.isContentEditable || e.target.closest('input,select,textarea')))
      )
        return;
      if (searchBox.current?.getClientRects().length) {
        e.preventDefault();
        searchBox.current.focus();
        searchBox.current.select();
      }
    }
    document.addEventListener('keydown', focusSearch);
    return () => document.removeEventListener('keydown', focusSearch);
  }, []);
  useEffect(() => {
    if (!data || !selected) return;
    list.current
      ?.querySelector('.cd-item[aria-pressed="true"]')
      ?.scrollIntoView({ block: 'nearest' });
  }, [data, selected, grid]);
  return (
    <>
      {expanded && (
        <div className="cd-trail">
          <button
            ref={showList}
            type="button"
            className="workspace-button"
            aria-keyshortcuts="Escape"
            onClick={() => expand(false)}
          >
            <Minimize2 size={16} /> Show list
          </button>
          {current && (
            <strong>
              {reference(current.publication)} · {current.publication.title}
            </strong>
          )}
          {current?.link && <span>{scopeText(current.link.scope)}</span>}
        </div>
      )}
      <div className="cd-controls" hidden={expanded}>
        <div className="cd-bar">
          <nav aria-label="Record type">
            <button
              type="button"
              aria-pressed={query.view === 'catalog' && !query.code}
              onClick={() => browse({ view: 'catalog' })}
            >
              {catalogLabel}
            </button>
            <button
              type="button"
              aria-pressed={linked && !query.code}
              onClick={() => browse({ view: 'links' })}
            >
              {linkedLabel}
            </button>
          </nav>
          <form
            role="search"
            className="cd-search"
            onSubmit={(event) => {
              event.preventDefault();
              browse({ ...query, search: search.trim(), offset: 0 });
            }}
          >
            <input
              ref={searchBox}
              aria-label="Search records"
              aria-keyshortcuts="/"
              type="search"
              value={search}
              maxLength={120}
              placeholder={
                linked ? 'Job, serial, part or words…' : 'Number, title, part or instructions…'
              }
              title="Press / to search. Use words in any order, then press Enter."
              onChange={(e) => setSearch(e.target.value)}
            />
            <button type="submit" className="workspace-button">
              <Search size={16} />
              Search
            </button>
            <button
              type="button"
              className="workspace-button"
              aria-haspopup="dialog"
              onClick={() => setFilters(true)}
            >
              <SlidersHorizontal size={16} />
              Filters
            </button>
            {filtered && (
              <button type="button" className="workspace-button" onClick={clear}>
                <X size={15} />
                Clear
              </button>
            )}
          </form>
        </div>
        {filters && (
          <ControlledFilters
            query={query}
            forms={forms}
            summary={summary}
            close={() => setFilters(false)}
            apply={(next) => {
              setFilters(false);
              browse(next);
            }}
          />
        )}
        <div className="cd-filterbar">
          <div
            className="cd-group-buttons"
            role="group"
            aria-label={linked ? 'Work groups' : 'Approval groups'}
          >
            {statusGroups(query, forms).map(({ key, label }) => (
              <button
                type="button"
                key={key}
                aria-pressed={key === selectedGroup}
                aria-label={label}
                aria-description={
                  summary ? String(summary.counts[key]) + ' matching records' : undefined
                }
                title={
                  key === 'review'
                    ? 'Work using a superseded or withdrawn revision'
                    : key === 'due'
                      ? 'An approved revision has reached its review date'
                      : undefined
                }
                onClick={() => browse(groupedQuery(query, key))}
              >
                {label}
                {summary && <span>{summary.counts[key]}</span>}
              </button>
            ))}
          </div>
          <div className="cd-actions cd-view">
            {(folders.length > 0 || query.folder != null) && (
              <select
                aria-label="Browse by folder"
                title={query.folder || 'Choose a folder'}
                className="cd-folders"
                value={query.folder == null ? 'all' : 'folder:' + query.folder}
                onChange={(event) => {
                  const value = event.target.value;
                  if (value === 'more') return setFilters(true);
                  browse({
                    ...query,
                    folder: value === 'all' ? undefined : value.slice(7),
                    offset: 0,
                  });
                }}
              >
                <option value="all">All folders</option>
                <option value="folder:">Unfiled</option>
                {query.folder && !folders.includes(query.folder) && (
                  <option value={'folder:' + query.folder}>{query.folder}</option>
                )}
                {folders.map((name) => (
                  <option key={name} value={'folder:' + name}>
                    {name}
                  </option>
                ))}
                {summary?.more_folders && <option value="more">Find another folder…</option>}
              </select>
            )}
            {!forms && (
              <select
                aria-label="Document type filter"
                value={query.type_id ?? query.kind ?? ''}
                onChange={(e) =>
                  browse({
                    ...query,
                    kind:
                      types.length === 3
                        ? (e.target.value as LibraryQuery['kind']) || undefined
                        : undefined,
                    type_id: types.length > 3 ? e.target.value || undefined : undefined,
                    offset: 0,
                  })
                }
              >
                <option value="">All types</option>
                {types.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            )}
            <select
              aria-label="Sort records"
              value={query.order ?? 'recent'}
              onChange={(e) =>
                browse({ ...query, order: e.target.value as LibraryQuery['order'], offset: 0 })
              }
            >
              <option value="recent">Newest first</option>
              <option value="oldest">Oldest first</option>
              <option value="number">Number</option>
              <option value="title">Title</option>
              <option value="review">Review date</option>
            </select>
            <div role="group" aria-label="Browse records" className="cd-layout">
              <button
                type="button"
                title="List view"
                aria-label="List view"
                aria-pressed={!grid}
                onClick={() => setGrid(false)}
              >
                <List size={18} />
              </button>
              <button
                type="button"
                title="Grid view"
                aria-label="Grid view"
                aria-pressed={grid}
                onClick={() => setGrid(true)}
              >
                <LayoutGrid size={17} />
              </button>
              <button
                type="button"
                ref={expandButton}
                title="Expand record and hide the list"
                aria-label="Expand record"
                disabled={!selection}
                onClick={() => expand(true)}
              >
                <Expand size={16} />
              </button>
            </div>
          </div>
        </div>
        {(query.code || filterText || query.search) && (
          <div className="cd-trail cd-actions">
            {query.code && (
              <button
                type="button"
                className="workspace-button"
                onClick={goBack ?? (() => browse({ view: 'catalog' }))}
              >
                <ArrowLeft size={16} />
                {goBack ? 'Back to results' : 'Back to ' + catalogLabel.toLowerCase()}
              </button>
            )}
            {query.code && (
              <strong>
                {query.code} ·{' '}
                {history
                  ? 'Revision history'
                  : linked
                    ? 'Work using revision ' + query.revision
                    : 'Latest revision'}
              </strong>
            )}
            {query.search && <span>Matching “{query.search}”</span>}
            {filterText && <span>{filterText}</span>}
          </div>
        )}
      </div>
      <div className="cd-split" data-grid={grid} data-expanded={expanded}>
        <section
          className="cd-list"
          hidden={expanded}
          ref={list}
          aria-label={linked ? 'Work records' : 'Approved revisions'}
        >
          {error ? (
            <div role="alert">
              {error}{' '}
              <button type="button" className="workspace-button" onClick={retry}>
                Retry list
              </button>
            </div>
          ) : !data ? (
            <p role="status" className="cd-message">
              Loading…
            </p>
          ) : (
            <>
              <div className="cd-list-count">
                <span role="status">
                  {offset || data.next_offset !== null
                    ? (count ? String(offset + 1) + '–' + (offset + count) : '0') +
                      (summary ? ' of ' + summary.total : '')
                    : count}{' '}
                  {linked ? 'work record' : 'revision'}
                  {(summary?.total ?? count) === 1 ? '' : 's'}
                </span>
                {(offset > 0 || data.next_offset !== null) && (
                  <div className="cd-actions">
                    <button
                      type="button"
                      className="workspace-button"
                      disabled={!offset}
                      aria-label="Previous page"
                      onClick={() => page(Math.max(0, offset - 30))}
                    >
                      <ChevronLeft size={16} />
                    </button>
                    <button
                      type="button"
                      className="workspace-button"
                      disabled={data.next_offset === null}
                      aria-label="Next page"
                      onClick={() => page(data.next_offset!)}
                    >
                      <ChevronRight size={16} />
                    </button>
                  </div>
                )}
                {supervisor && summary && summary.total > 0 && (
                  <ExcelExport
                    title="Export every matching record, including later pages"
                    source={summary}
                    workbook={(signal, progress) =>
                      libraryWorkbook(client, query, summary, signal, progress)
                    }
                  />
                )}
              </div>
              {data.items.length ? (
                <ul onKeyDown={moveFocus} className={grid ? 'cd-tiles' : undefined}>
                  {data.items.map((item) => (
                    <Row
                      key={
                        item.link?.link_id ??
                        item.publication.code + '/' + item.publication.revision
                      }
                      item={item}
                      grid={grid}
                      selected={selection}
                      select={select}
                      client={client}
                      queue={queue}
                    />
                  ))}
                </ul>
              ) : (
                <p className="cd-message">
                  {offset ? 'No records on this page. Go back one page.' : 'No matching records.'}
                </p>
              )}
            </>
          )}
        </section>
        <section
          className="cd-detail"
          aria-label="Selection"
          key={JSON.stringify(selection)}
          onChangeCapture={(event) => {
            if (
              (event.target as HTMLElement).closest('form') &&
              !(event.target as HTMLElement).closest('dialog')
            )
              props.setDirty(true);
          }}
        >
          {selection ? (
            <ControlledDetailView
              {...props}
              selection={selection}
              history={(code) => drill(selection, { view: 'history', code })}
              follow={(next) =>
                next.link_id
                  ? select(next)
                  : drill(selection, { view: 'catalog', code: next.code }, next)
              }
              usage={(code, revision) => drill(selection, { view: 'links', code, revision })}
              organize={(filter) => browse({ ...query, ...filter, offset: 0 })}
              revise={edit}
              saved={saved}
            />
          ) : (
            data && (
              <div className="cd-empty cd-stack">
                {forms ? <ClipboardCheck size={30} /> : <Files size={30} />}
                <h2>
                  {filtered || query.code
                    ? 'No matching records'
                    : linked
                      ? forms
                        ? 'No forms issued here'
                        : 'No pinned documents here'
                      : forms
                        ? 'No templates here'
                        : 'No approved documents here'}
                </h2>
                {filtered ? (
                  <>
                    <p>
                      Try fewer words or remove a filter. Check the work references above if you
                      opened this page from a job.
                    </p>
                    <button type="button" className="workspace-button" onClick={clear}>
                      Clear filters
                    </button>
                  </>
                ) : linked ? (
                  <>
                    <p>
                      {supervisor
                        ? forms
                          ? 'Choose an approved template and issue it to a job, serial and operation.'
                          : 'Choose an approved revision to pin to this work.'
                        : 'Ask a supervisor to link an approved revision to this work.'}
                    </p>
                    <button
                      type="button"
                      className="workspace-button"
                      onClick={() => browse({ view: 'catalog' })}
                    >
                      {forms ? 'Browse templates' : 'Browse documents'}
                    </button>
                  </>
                ) : (
                  <>
                    <p>
                      {!supervisor
                        ? 'Ask a supervisor to add the first approved revision.'
                        : forms
                          ? 'Start with an inspection. Add measurements, checks and signoffs. Approve the template before issuing a copy to a job.'
                          : 'Choose a drawing, SOP or checklist. Check the original, approve a revision, then pin that copy to work.'}
                    </p>
                    {supervisor && (
                      <button type="button" className="workspace-button" onClick={() => edit()}>
                        {forms ? 'Design a form' : 'Add a document'}
                      </button>
                    )}
                  </>
                )}
              </div>
            )
          )}
        </section>
      </div>
    </>
  );
}
