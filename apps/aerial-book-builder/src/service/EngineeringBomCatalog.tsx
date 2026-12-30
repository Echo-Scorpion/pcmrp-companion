import { catalogSearchDelay } from './catalogSearchDelay';
import {
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
  type ReactNode,
} from 'react';
import {
  ArrowDown,
  ArrowUp,
  CalendarDays,
  Copy,
  GitFork,
  ListFilter,
  Plus,
  Search,
} from 'lucide-react';
import { sidecarCall } from '../hooks/useSidecar';
import { BomCatalogUnavailable, readBomWorkspace } from './engineeringWorkspaceClient';
import type { BomCatalogPage, BomCatalogRow, DiscoverBoms } from './generated/types.gen';
import { BomBuildDateDialog } from './BomReadinessDialog';
import PartTypeBadge from './PartTypeBadge';
import { PartTypePaletteContext } from './partTypePalette';
import DuplicateBomDialog from './DuplicateBomDialog';
import NewBomDialog from './NewBomDialog';
import AssemblyCopyDialog from './AssemblyCopyDialog';
import type { CopyStart } from './DirectCopyPreview';
import type { LookupOwner } from './inventoryLookup';
import { sourceKind } from './engineeringBomLines';
import ExcelExport from './ExcelExport';
import { catalogStatus, catalogWorkbook } from './bomCatalogExcel';

type Authority = Parameters<typeof readBomWorkspace>[0];
type Criteria = Pick<Required<DiscoverBoms>, 'sort' | 'descending' | 'filter' | 'query'> &
  Pick<DiscoverBoms, 'category' | 'status'>;
const defaults: Criteria = {
  sort: 'part_number',
  descending: false,
  filter: 'assemblies',
  query: '',
};
const rowHeight = 43;
const block = 50;
const limit = 200;
export type CatalogNavigation = () => () => void;

export default function EngineeringBomCatalog({
  authority,
  owner,
  active,
  revision,
  onOpen,
  navigation,
  parentRequest,
  canDuplicate,
  canAssignType = false,
}: {
  authority: Authority;
  owner: LookupOwner;
  active: boolean;
  revision: number;
  onOpen: (part: string) => void;
  navigation: Ref<CatalogNavigation>;
  parentRequest?: ReactNode;
  canDuplicate: boolean;
  canAssignType?: boolean;
}) {
  const [direct, setDirect] = useState('');
  const [copying, setCopying] = useState<boolean | CopyStart>(false);
  const [duplicate, setDuplicate] = useState('');
  const [dated, setDated] = useState<BomCatalogRow>();
  const [creating, setCreating] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [assemblyFilterAvailable, setAssemblyFilterAvailable] = useState(true);
  const categories = useContext(PartTypePaletteContext) ?? [];
  const [offset, setOffset] = useState(0);
  const [criteria, setCriteria] = useState(defaults);
  const [search, setSearch] = useState('');
  const [found, setFound] = useState<{
    key: string;
    criteriaKey: string;
    offset: number;
    page: BomCatalogPage;
  }>();
  const [failure, setFailure] = useState<{ key: string; message: string; unsupported: boolean }>();
  const [practiceAvailable, setPracticeAvailable] = useState(false);
  const [opening, setOpening] = useState(false);
  const [launchError, setLaunchError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const restoreTop = useRef(0);
  const [resultCount, setResultCount] = useState({ criteria: '', total: 0 });
  const criteriaKey = JSON.stringify([criteria, revision]);
  const key = JSON.stringify([criteriaKey, offset, attempt]);
  const total = resultCount.criteria === criteriaKey ? resultCount.total : 0;
  function changeCriteria(next: Criteria) {
    restoreTop.current = 0;
    if (list.current) list.current.scrollTop = 0;
    setOffset(0);
    setCriteria(next);
  }
  function open(part: string) {
    onOpen(part);
  }
  const error = failure?.key === key ? failure.message : '';
  const unavailable = failure?.key === key && failure.unsupported;
  useEffect(() => {
    if (!unavailable) return;
    let live = true;
    void sidecarCall<{ available: boolean }>('service.engineering.practice-available', {})
      .then((value) => {
        if (live) setPracticeAvailable(value.available);
      })
      .catch(() => {
        if (live) setPracticeAvailable(false);
      });
    return () => {
      live = false;
    };
  }, [unavailable]);
  async function openPractice() {
    setOpening(true);
    setLaunchError(false);
    try {
      await sidecarCall('service.engineering.open-practice', {});
    } catch {
      setLaunchError(true);
    } finally {
      setOpening(false);
    }
  }
  const loading = active && !error && found?.key !== key;
  useEffect(() => {
    if (criteria.query === search.trim()) return;
    const timer = window.setTimeout(() => {
      restoreTop.current = 0;
      if (list.current) list.current.scrollTop = 0;
      setOffset(0);
      setCriteria((prev) => ({ ...prev, query: search.trim() }));
    }, catalogSearchDelay(search));
    return () => window.clearTimeout(timer);
  }, [search, criteria.query]);
  useEffect(() => {
    if (!active) return;
    const task = new AbortController();
    void readBomWorkspace(
      authority,
      { action: 'discover', ...criteria, limit, offset },
      task.signal,
    )
      .then((page) => {
        if (task.signal.aborted) return;
        if (page.action !== 'discover') throw new Error('Unexpected BOM catalog response.');
        setFailure(undefined);
        setResultCount({ criteria: criteriaKey, total: page.total });
        setFound({ key, criteriaKey, offset, page });
      })
      .catch((e) => {
        if (task.signal.aborted) return;
        // Earlier services can still show the full BOM catalog when the new filter is unavailable.
        if (
          e instanceof BomCatalogUnavailable &&
          criteria.filter === 'assemblies' &&
          !criteria.category &&
          !criteria.status
        ) {
          setAssemblyFilterAvailable(false);
          setOffset(0);
          setCriteria((current) => ({ ...current, filter: 'all' }));
          return;
        }
        setFailure({
          key,
          message:
            e instanceof BomCatalogUnavailable && (criteria.category || criteria.status)
              ? 'This service does not support advanced BOM filters yet. Clear those filters to browse.'
              : e instanceof Error
                ? e.message
                : 'Could not load BOMs.',
          unsupported: e instanceof BomCatalogUnavailable && !criteria.category && !criteria.status,
        });
      });
    return () => task.abort();
  }, [authority, active, criteria, criteriaKey, key, offset]);
  useLayoutEffect(() => {
    if (found?.key === key && list.current && restoreTop.current) {
      list.current.scrollTop = restoreTop.current;
      restoreTop.current = 0;
    }
  }, [found, key, active]);
  useImperativeHandle(
    navigation,
    () => () => {
      const top = list.current?.scrollTop ?? 0;
      return () => {
        restoreTop.current = top;
        setSearch(search);
        setOffset(offset);
        setCriteria(criteria);
      };
    },
    [search, criteria, offset],
  );
  if (unavailable && practiceAvailable) {
    return (
      <section className="bom-catalog p-4" aria-label="BOM search">
        <h2>Walk through the new BOM editor in UTEM-Practice</h2>
        <p>
          Open the local practice company to edit and release BOMs. Your shared saved work stays
          available in this window.
        </p>
        <div>
          <button
            className="workspace-primary"
            disabled={opening}
            onClick={() => void openPractice()}
          >
            Open UTEM-Practice
          </button>
        </div>
        {launchError && <p role="alert">Open the UTEM-Practice shortcut on your desktop.</p>}
        {parentRequest}
      </section>
    );
  }
  // Keep the last window of rows in place while the next scroll request is in flight.
  const page = found?.criteriaKey === criteriaKey ? found.page : null;
  const pageOffset = page && found ? found.offset : 0;
  const columns = 7;
  function sort(field: Criteria['sort']) {
    changeCriteria({
      ...criteria,
      sort: field,
      descending: criteria.sort === field && !criteria.descending,
    });
  }
  const Dir = criteria.descending ? ArrowDown : ArrowUp;
  return (
    <section className="bom-catalog" aria-label="BOM search">
      <div className="bom-open-bar" role="group" aria-label="BOM catalog actions">
        <form
          className="bom-direct-open"
          onSubmit={(event) => {
            event.preventDefault();
            if (direct.trim()) open(direct.trim().toUpperCase());
          }}
        >
          <label>
            BOM part number
            <input
              value={direct}
              onChange={(e) => setDirect(e.target.value)}
              placeholder="Enter a part number"
              maxLength={128}
            />
          </label>
          <button className="workspace-primary" disabled={!direct.trim()}>
            Open BOM
          </button>
        </form>
        {canDuplicate && (
          <button type="button" className="settings-button" onClick={() => setCreating(true)}>
            <Plus size={16} aria-hidden /> New BOM
          </button>
        )}
        {canDuplicate && (
          <button type="button" className="settings-button" onClick={() => setCopying(true)}>
            <GitFork size={16} aria-hidden /> Copy assembly
          </button>
        )}
        <button
          className="settings-button"
          type="button"
          onClick={() => {
            setSearch('');
            changeCriteria({ ...defaults, filter: 'drafts' });
          }}
        >
          Engineering revision register
        </button>
        {active && (
          <ExcelExport
            key={JSON.stringify([criteriaKey, search.trim()])}
            title="Save all matching BOMs and their revision status"
            source={page}
            disabled={loading || !!error || !page || criteria.query !== search.trim()}
            quickDisabled={!page?.total}
            alternatives={
              criteria.query || criteria.category || criteria.status
                ? [
                    {
                      label: 'All in this catalog',
                      hint: 'Keeps the Show list and sort. Clears search, status and part type for this workbook only.',
                      load: (signal, progress) =>
                        catalogWorkbook(
                          authority,
                          { ...criteria, query: '', category: undefined, status: undefined },
                          null,
                          0,
                          signal,
                          progress,
                        ),
                    },
                  ]
                : []
            }
            workbook={(signal, progress) =>
              catalogWorkbook(authority, criteria, page!, pageOffset, signal, progress)
            }
          />
        )}
        {parentRequest}
      </div>
      {active && (
        <section className="bom-catalog-browser" aria-label="Browse BOMs">
          <div className="bom-catalog-filters">
            <label className="bom-picker">
              <span>Find a BOM</span>
              <span className="bom-search">
                <Search size={15} />
                <input
                  type="search"
                  placeholder="Part number, description or category"
                  value={search}
                  maxLength={256}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </span>
            </label>
            <label>
              Show
              <select
                value={criteria.filter}
                onChange={(e) =>
                  changeCriteria({ ...criteria, filter: e.target.value as Criteria['filter'] })
                }
              >
                <option value="all">All BOMs</option>
                {assemblyFilterAvailable && (
                  <option value="assemblies">Assemblies and drafts</option>
                )}
                <option value="drafts">Companion drafts</option>
                <option value="source">pc/MRP BOMs</option>
                <option value="inventory">All inventory parts</option>
              </select>
            </label>
            <button
              type="button"
              className="settings-button"
              aria-expanded={advanced}
              onClick={() => setAdvanced(!advanced)}
            >
              <ListFilter size={15} /> Advanced filters
              {(criteria.status || criteria.category) && ' •'}
            </button>
          </div>
          {advanced && (
            <div className="bom-catalog-filters">
              <label>
                Part category
                <select
                  value={criteria.category ?? ''}
                  onChange={(e) =>
                    changeCriteria({ ...criteria, category: e.target.value || undefined })
                  }
                >
                  <option value="">All categories</option>
                  {categories.map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Revision status
                <select
                  value={criteria.status ?? ''}
                  onChange={(e) =>
                    changeCriteria({
                      ...criteria,
                      status: (e.target.value as Criteria['status']) || undefined,
                    })
                  }
                >
                  <option value="">All statuses</option>
                  {(
                    [
                      'source',
                      'preliminary',
                      'submitted',
                      'approved',
                      'verified',
                      'retired',
                      'requested',
                    ] as const
                  ).map((status) => (
                    <option key={status} value={status}>
                      {status === 'source'
                        ? 'pc/MRP source'
                        : status[0].toUpperCase() + status.slice(1)}
                    </option>
                  ))}
                </select>
              </label>
              {(criteria.status || criteria.category) && (
                <button
                  type="button"
                  className="settings-button"
                  onClick={() =>
                    changeCriteria({ ...criteria, category: undefined, status: undefined })
                  }
                >
                  Clear advanced filters
                </button>
              )}
            </div>
          )}
          {error && (
            <p role="alert" className="bom-error">
              {error}{' '}
              <button className="bom-link" onClick={() => setAttempt((n) => n + 1)}>
                Retry search
              </button>
            </p>
          )}
          <div
            className="bom-grid bom-catalog-grid"
            ref={list}
            aria-busy={loading}
            onScroll={(e) => {
              const row = Math.floor(e.currentTarget.scrollTop / rowHeight);
              setOffset(Math.max(0, (Math.floor(row / block) - 1) * block));
            }}
          >
            <table aria-label="BOM search results">
              <thead>
                <tr>
                  {(['part_number', 'description'] as const).map((f) => (
                    <th
                      key={f}
                      aria-sort={
                        criteria.sort === f
                          ? criteria.descending
                            ? 'descending'
                            : 'ascending'
                          : 'none'
                      }
                    >
                      <button onClick={() => sort(f)}>
                        {f === 'part_number' ? 'Part number' : 'Description'}{' '}
                        {criteria.sort === f && <Dir size={13} />}
                      </button>
                    </th>
                  ))}
                  <th>Part category</th>
                  <th>
                    pc/MRP kind<span className="bom-catalog-compact-revision">Revision</span>
                  </th>
                  <th className="bom-catalog-revision">Source revision</th>
                  <th>Status</th>
                  <th scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {pageOffset > 0 && (
                  <tr aria-hidden="true" className="bom-catalog-spacer">
                    <td colSpan={columns} style={{ height: pageOffset * rowHeight }} />
                  </tr>
                )}
                {page?.rows.map((row, index) => (
                  <tr
                    key={row.part_number}
                    data-stripe={(pageOffset + index) % 2}
                    onClick={() => open(row.part_number)}
                  >
                    <th scope="row">
                      <button
                        className="bom-link"
                        onClick={(e) => {
                          e.stopPropagation();
                          open(row.part_number);
                        }}
                      >
                        {row.part_number}
                      </button>
                    </th>
                    <td title={row.description}>{row.description}</td>
                    <td>
                      <PartTypeBadge typeName={row.part_category} />
                    </td>
                    <td>
                      {sourceKind(row.part_kind)}
                      {row.source_revision && (
                        <small className="bom-catalog-compact-revision">
                          Rev. {row.source_revision}
                        </small>
                      )}
                    </td>
                    <td className="bom-catalog-revision">{row.source_revision || '—'}</td>
                    <td>
                      {catalogStatus(row)}
                      {row.revision_label ? ' · ' + row.revision_label : ''}
                    </td>
                    <td className="bom-catalog-action">
                      {(row.has_source || row.draft_revision > 0) && (
                        <>
                          <button
                            type="button"
                            className="settings-button br-date"
                            title="Check build date"
                            aria-label={'Check build date for ' + row.part_number}
                            onClick={(event) => {
                              event.stopPropagation();
                              setDated(row);
                            }}
                          >
                            <CalendarDays size={14} aria-hidden="true" />
                            <span>Build date</span>
                          </button>
                          {canDuplicate && (
                            <button
                              type="button"
                              className="settings-button br-duplicate"
                              title="Duplicate BOM"
                              aria-label={'Duplicate BOM ' + row.part_number}
                              onClick={(event) => {
                                event.stopPropagation();
                                setDuplicate(row.part_number);
                              }}
                            >
                              <Copy size={14} aria-hidden="true" /> <span>Duplicate</span>
                            </button>
                          )}
                        </>
                      )}
                    </td>
                  </tr>
                ))}
                {total > pageOffset + (page?.rows.length ?? 0) && (
                  <tr aria-hidden="true" className="bom-catalog-spacer">
                    <td
                      colSpan={columns}
                      style={{
                        height: (total - pageOffset - (page?.rows.length ?? 0)) * rowHeight,
                      }}
                    />
                  </tr>
                )}
              </tbody>
            </table>
            {loading && !page && (
              <p role="status" className="bom-empty">
                Searching BOMs…
              </p>
            )}
            {page?.total === 0 && (
              <p className="bom-empty">
                No matches. Try part of the assembly number or description.
                {canDuplicate &&
                  criteria.filter !== 'inventory' &&
                  ' To start a bill of materials (BOM) for an existing part, choose All inventory parts.'}
              </p>
            )}
          </div>
          <p className="bom-catalog-count" role="status">
            {total.toLocaleString()} matching {total === 1 ? 'BOM' : 'BOMs'}
          </p>
        </section>
      )}
      {active && canDuplicate && copying && (
        <AssemblyCopyDialog
          start={typeof copying === 'object' ? copying : undefined}
          owner={owner}
          authority={authority}
          canAssignType={canAssignType}
          onClose={() => setCopying(false)}
        />
      )}
      {active && dated && (
        <BomBuildDateDialog authority={authority} row={dated} onClose={() => setDated(undefined)} />
      )}
      {active && canDuplicate && creating && (
        <NewBomDialog
          owner={owner}
          authority={authority}
          canAssignType={canAssignType}
          onClose={() => setCreating(false)}
          onOpen={(part) => {
            setCreating(false);
            setAttempt((n) => n + 1);
            open(part);
          }}
        />
      )}
      {active && canDuplicate && duplicate && (
        <DuplicateBomDialog
          onSeparate={(start) => {
            setDuplicate('');
            setCopying(start);
          }}
          authority={authority}
          partNumber={duplicate}
          onClose={() => setDuplicate('')}
          onOpen={(part) => {
            setDuplicate('');
            setAttempt((n) => n + 1);
            open(part);
          }}
        />
      )}
    </section>
  );
}
