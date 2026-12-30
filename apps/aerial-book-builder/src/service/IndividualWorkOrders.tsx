import { RecoveryHelp } from './guides/PageHelp';
import { quantityAttributes } from '../lib/quantityAttributes';
import { useSessionWork } from './sessionWork';
import { hasPermission } from './userAccess';
import { LookupDialog } from './LookupDialog';
import { DispatchPacketLink } from './DispatchPacketLink';
import { PartNumberLink, PartNumberList } from './PartNumberLink';
import {
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useContext,
  useDeferredValue,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  ClipboardList,
  FileText,
  Layers,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import PartTypeBadge, { PartTypeAssignmentBadge } from './PartTypeBadge';
import {
  PartTypeCheckbox,
  togglePartRow,
  usePartTypeSelection,
  type PartTypeSelection,
} from './partTypeSelection';
import { prepareRowRange } from '../lib/rowSelection';
import { SelectedPartTypes } from './SelectedPartTypes';
import { StockTargetWarning } from './StockTargetWarning';
import { WorkflowPartEditor } from './WorkflowPartEditor';
import { loadPartDraft } from './workflowPartDraft';
import type { InventorySession } from './inventorySession';
import type { PolicyCommands } from './policyCommands';
import { PolicyRecovery, type PolicyDraft } from './PolicyEditor';
import { RecoveryTarget } from './RecoveryTarget';
import { sameContext } from '../lib/remoteProtocol';
import { PageHeader } from '../components/PageHeader';
import { WorkspaceStatus } from './WorkspaceStatus';
import { useSourceCheck } from './sourceCheck';
import { PartTypePaletteContext } from './partTypePalette';
import { useTableKeyNav } from '../hooks/useTableKeyNav';
import { ServiceIndividualSession, type IndividualSessionState } from './individualSession';
import BookOverlapCheck from './BookOverlapCheck';
import { GeneratedPacketStatus, SheetLookup } from './WorkOrderLookup';
import type { IndividualSeparateRequest } from './generated/types.gen';
import {
  assemblyResults,
  manualComponentRequirement,
  parseManualQuantity,
  sameManualSelection,
  type DirectComponent,
  type ManualItem,
} from './individualRows';
import { sameIndividualBasis, type IndividualBasis } from './individualProtocol';
import {
  individualFileAction,
  individualSelection,
  type IndividualFileAction,
} from './individualFiles';
import type {
  AssemblyRow,
  IndividualPreparationView,
  IndividualWorkResponse,
} from './generated/types.gen';

const button = 'workspace-button';
const quantityHint = 'Enter a whole quantity of at least 1 that fits in this field.';
type QuantityIssue = (part: string, invalid: boolean) => void;
const input =
  'rounded border border-surface-3 bg-surface-1 px-3 py-2 text-sm text-lift focus-visible:outline-2 focus-visible:outline-accent';
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 20 });
const IndividualPrinting = lazy(() => import('./IndividualPrinting'));
const IndividualPrintHistory = lazy(() => import('./IndividualPrintHistory'));
const labels = { table: 'BOM', prepare: 'Preparation', generate: 'PDF' };
const occupying = (state: string) => ['queued', 'running', 'uncertain'].includes(state);
const problemLabels = {
  root_unavailable: 'Drawing library unavailable',
  no_association: 'No associated drawing',
  custom_file_missing: 'Custom drawing missing',
  file_missing: 'Drawing missing',
  unreadable_file: 'Drawing could not be read',
};
const exclusionLabels = {
  explicit_exclusion: 'Drawing explicitly excluded',
  purchased_raw_material: 'Drawing excluded by purchased/raw-material classification',
};
const failures: Partial<Record<NonNullable<IndividualWorkResponse['error']>, string>> = {
  no_units: 'The selected part was not found in the retained source.',
  source_now_stale:
    'The snapshot reached its age limit after review. Prepare again and review its warning.',
  warnings_changed: 'The warnings changed. Review a new preparation.',
  preparation_unavailable: 'The retained preparation could not be verified.',
  cleanup_unverified: 'Work may still be running. Its capacity and history remain reserved.',
  worker_lost: 'Work was interrupted. Nothing was repeated automatically.',
  deadline_exceeded: 'Work exceeded its deadline. Its inputs and history are preserved.',
  artifact_limit: 'The generated packet exceeds the supported PDF size or page limit.',
  table_limit: 'This BOM exceeds the supported calculation size.',
};

type WorkflowProps = {
  inventory: InventorySession;
  commands: PolicyCommands | null;
  visible: boolean;
  partRequest?: { part: string; request: number };
};
type EditType = (part: string) => void;
export default function IndividualWorkOrders({
  instanceId,
  ...props
}: WorkflowProps & { instanceId: string }) {
  const [session] = useState(() => {
    try {
      return new ServiceIndividualSession(instanceId, window.localStorage);
    } catch {
      return null;
    }
  });
  return session ? (
    <Workspace session={session} {...props} />
  ) : (
    <p className="p-6 text-steel" role="alert">
      Work Order recovery storage is unavailable. Restore device storage and reopen the app.
    </p>
  );
}
function Workspace({
  session,
  inventory,
  commands,
  visible,
  partRequest,
}: WorkflowProps & { session: ServiceIndividualSession }) {
  const [printHistory, setPrintHistory] = useState(false);
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const [quantityIssues, setQuantityIssues] = useState<ReadonlySet<string>>(new Set());
  const quantityIssue = useCallback<QuantityIssue>((part, invalid) => {
    setQuantityIssues((previous) => {
      if (previous.has(part) === invalid) return previous;
      const next = new Set(previous);
      if (invalid) next.add(part);
      else next.delete(part);
      return next;
    });
  }, []);
  useSessionWork('work-orders', 'pending', state.pending.length);
  // A normal selection is already saved in this employee’s local draft journal.
  useSessionWork(
    'work-orders',
    quantityIssues.size || (state.storageError && state.draft.length) ? 'draft' : null,
  );
  const shared = useSyncExternalStore(inventory.subscribe, inventory.getSnapshot);
  const [editor, setEditor] = useState<PolicyDraft | null>(null);
  const [editError, setEditError] = useState('');
  const editRequest = useRef(0);
  const context = state.basis?.expected_context;
  const editable =
    !!commands &&
    visible &&
    state.online &&
    !state.blocked &&
    shared.online &&
    !shared.blocked &&
    !!context &&
    !!shared.view &&
    hasPermission(shared.view, shared.access, 'assign_part_types') &&
    sameContext(shared.view.context, context);
  useEffect(() => {
    if (!editable) {
      setEditor(null);
      setEditError('');
    }
    const invalidate = () => {
      editRequest.current++;
    };
    return invalidate;
  }, [editable, context?.actor_sid, context?.instance_id]);
  const edit = editable
    ? async (part: string) => {
        const request = ++editRequest.current;
        const trigger = document.activeElement;
        setEditError('');
        try {
          const draft = await loadPartDraft(part, context, inventory);
          if (request === editRequest.current)
            setEditor({
              ...draft,
              returnFocus: trigger instanceof HTMLElement ? trigger : undefined,
            });
        } catch (error) {
          if (request === editRequest.current)
            setEditError(error instanceof Error ? error.message : 'Could not open the part type.');
        }
      }
    : undefined;
  useEffect(() => session.setCatalogVisible(visible), [session, visible]);
  useEffect(() => session.start(), [session]);
  const active = state.pending.length > 0 || state.references.some((row) => occupying(row.state));
  const disabled =
    quantityIssues.size > 0 ||
    !state.online ||
    state.blocked ||
    state.storageError ||
    state.busy ||
    !session.catalogReadyForDraft() ||
    active ||
    state.indexFull ||
    state.historyFull;
  const previewKey =
    state.basis && state.draft.length
      ? JSON.stringify([
          state.basis,
          state.library,
          state.freshness?.is_stale,
          state.draft.map(({ part_number, qty }) => [part_number, qty]),
        ])
      : '';
  const attempted = useRef('');
  useEffect(() => {
    if (!previewKey) {
      attempted.current = '';
      return;
    }
    if (!visible || disabled || attempted.current === previewKey) return;
    const timer = window.setTimeout(() => {
      if (attempted.current === previewKey) return;
      attempted.current = previewKey;
      void session.preview();
    }, 350);
    return () => window.clearTimeout(timer);
  }, [visible, disabled, previewKey, session]);
  // An edit in another workspace can change both row badges and the captured preview.
  const changedSource =
    state.basis &&
    shared.view &&
    sameContext(shared.view.context, context) &&
    (BigInt(shared.view.policy_revision) > BigInt(state.basis.policy_revision) ||
      shared.view.generation_id !== state.basis.generation_id ||
      shared.view.result.planning.as_of_date !== state.basis.business_date)
      ? [
          shared.view.generation_id,
          shared.view.policy_revision,
          shared.view.result.planning.as_of_date,
        ].join(':')
      : '';
  const selection = usePartTypeSelection(
    editable && state.basis ? JSON.stringify([context, state.basis.generation_id]) : null,
  );
  const bulkEditable =
    editable && !changedSource && shared.view?.policy_revision === state.basis?.policy_revision;
  useEffect(() => {
    if (visible && changedSource) void session.refreshCatalog();
  }, [changedSource, visible, session]);
  return (
    <section
      className="work-orders flex h-full min-h-0 flex-col"
      aria-label="Individual Work Orders"
    >
      <PageHeader
        icon={ClipboardList}
        title="Work Orders"
        badge={
          <WorkspaceStatus
            online={state.online}
            blocked={state.blocked}
            pending={!state.online && !state.catalog.length && (state.loading || !state.message)}
            live={false}
          >
            {state.blocked
              ? 'Access unavailable'
              : state.online
                ? 'Connected'
                : state.catalog.length
                  ? 'Offline · cached assemblies'
                  : state.loading || !state.message
                    ? 'Connecting…'
                    : 'Shared assemblies unavailable'}
          </WorkspaceStatus>
        }
        actions={
          <button
            className={button}
            disabled={state.loading || state.busy || state.blocked}
            onClick={() => void session.refreshCatalog()}
          >
            <RefreshCw size={14} className="mr-2 inline" />
            Refresh assemblies
          </button>
        }
      />
      {visible && !state.blocked && (
        <RecoveryTarget
          context={context}
          workflow="work-orders"
          selected={state.selectedId}
          online={state.online}
          original={
            state.selected?.pdf && state.selected.job_id === state.selectedId
              ? () => individualSelection(state.selected!)
              : undefined
          }
          canOpen={(id) => state.references.some((row) => row.job_id === id)}
          open={(id) => {
            if (state.busy || state.reading) return;
            attempted.current = previewKey;
            void session.select(id);
          }}
          printHistory={() => setPrintHistory(true)}
        />
      )}
      {state.message && (
        <p
          className="shrink-0 border-b border-surface-3 px-6 py-3 text-sm text-steel"
          role={state.blocked || state.storageError ? 'alert' : 'status'}
        >
          {state.message}
        </p>
      )}
      {state.pending.length > 0 && !state.busy && (
        <section
          className="shrink-0 border-b border-surface-3 px-6 py-3"
          aria-label="Unconfirmed Work Order requests"
        >
          <h2 className="font-semibold text-warning">
            Check the saved request before starting another
          </h2>
          <RecoveryHelp topic="work-reply" />
          {state.pending.map((command) => (
            <div key={command.id} className="mt-2 flex flex-wrap items-center gap-3 text-sm">
              <span>
                {command.body.kind === 'bom' ? (
                  <>
                    BOM for <PartNumberLink partNumber={command.body.part_number} />
                  </>
                ) : command.body.kind === 'prepare' ? (
                  `${command.body.items.length} selected part(s)`
                ) : (
                  'PDF from retained preparation'
                )}
              </span>
              <button
                className={button}
                disabled={!state.online || state.busy || state.storageError}
                onClick={() => void session.recover(command.id)}
              >
                Check saved request
              </button>
            </div>
          ))}
        </section>
      )}
      {state.indexFull && (
        <p
          className="shrink-0 border-b border-surface-3 px-6 py-3 text-sm text-warning"
          role="status"
        >
          The device recovery index has reached its limit. New work is paused; existing requests and
          history remain available.
        </p>
      )}
      {commands &&
        visible &&
        !editor &&
        shared.view &&
        sameContext(shared.view.context, context) && (
          <PolicyRecovery commands={commands} view={shared.view} online={editable} />
        )}
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <AssemblyPicker
          state={state}
          session={session}
          partRequest={partRequest}
          visible={visible}
        />
        <div className="min-h-[400px] min-w-0 space-y-6 p-4 lg:min-h-0 lg:overflow-y-auto lg:p-6">
          {!state.blocked && <SheetLookup session={session} online={state.online} />}
          <Draft
            state={state}
            session={session}
            quantityIssue={quantityIssue}
            disabled={disabled}
            edit={edit}
            selection={selection}
            bulkEditable={bulkEditable}
            bulkEditor={
              bulkEditable && shared.view && commands ? (
                <SelectedPartTypes
                  parts={selection.parts}
                  view={shared.view}
                  commands={commands}
                  onClear={selection.clear}
                  onApplied={selection.clear}
                />
              ) : null
            }
          />
          {editError && (
            <p role="alert" className="text-sm text-warning">
              {editError}
            </p>
          )}
          {state.selected && (
            <SelectedWork
              job={state.selected}
              state={state}
              session={session}
              disabled={disabled}
            />
          )}
          {visible && state.online && !state.blocked && state.selected?.pdf && (
            <DispatchPacketLink job={state.selected} session={inventory} />
          )}
          <History
            state={state}
            session={session}
            onSelect={(id) => {
              attempted.current = previewKey;
              void session.select(id);
            }}
          />
          {state.basis?.expected_context &&
            !state.blocked &&
            (printHistory ? (
              <Suspense
                fallback={
                  <p role="status" className="text-sm text-steel">
                    Loading saved print history…
                  </p>
                }
              >
                <IndividualPrintHistory
                  key={`${state.basis.expected_context.instance_id}:${state.basis.expected_context.actor_sid}`}
                  context={state.basis.expected_context}
                  online={state.online}
                />
              </Suspense>
            ) : (
              <button
                className={button}
                disabled={!state.online}
                onClick={() => setPrintHistory(true)}
              >
                Print history and recovery
              </button>
            ))}
        </div>
      </div>
      {editable && commands && editor && (
        <WorkflowPartEditor
          key={editor.id}
          draft={editor}
          session={inventory}
          commands={commands}
          onClose={() => {
            setEditor(null);
            editor.returnFocus?.focus();
          }}
          onApplied={() => void session.refreshCatalog()}
        />
      )}
    </section>
  );
}

function AssemblyPicker({
  state,
  session,
  partRequest,
  visible,
}: {
  visible: boolean;
  state: IndividualSessionState;
  session: ServiceIndividualSession;
  partRequest?: WorkflowProps['partRequest'];
}) {
  const [query, setQuery] = useState(''),
    [type, setType] = useState(''),
    [selected, setSelected] = useState<string | null>(null);
  const [browseQuery, setBrowseQuery] = useState<string | null>(null);
  const lookup = useRef<HTMLInputElement>(null);
  const deferred = useDeferredValue(browseQuery ?? query);
  const [lastRequest, setLastRequest] = useState(0);
  if (partRequest && partRequest.request > lastRequest) {
    setLastRequest(partRequest.request);
    setType('');
    setSelected(partRequest.part);
    setQuery(partRequest.part);
  }
  const settingsTypes = useContext(PartTypePaletteContext);
  const partial = state.catalog.length < state.catalogTotal;
  const hasFirstPage = state.online && state.loaded > 0;
  useEffect(() => {
    if (!state.loading || !hasFirstPage || !partial || (!deferred.trim() && !type)) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void session.prioritizeAssemblies(deferred, type, controller.signal);
    }, 100);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [state.loading, hasFirstPage, partial, deferred, type, session, state.basis]);
  const matches = useMemo(
    () => assemblyResults(state.catalog, deferred, type),
    [state.catalog, deferred, type],
  );
  const types = useMemo(
    () =>
      [
        ...new Set([
          ...(settingsTypes ?? []).map((row) => row.name),
          ...state.catalog.map((row) => row.parttype),
        ]),
      ].sort((a, b) => a.localeCompare(b)),
    [settingsTypes, state.catalog],
  );
  const chosen = state.catalog.find((row) => row.partno === selected);
  return (
    <aside
      className="border-b border-surface-3 bg-surface-1 px-4 py-2"
      aria-label="Assembly search"
    >
      <div className="lookup-entry">
        <label htmlFor="direct-wo-assembly">Assembly part number</label>
        <form
          className="lookup-controls max-w-xl"
          onSubmit={(e) => {
            e.preventDefault();
            const exact = state.catalog.find(
              (row) => row.partno.toUpperCase() === query.trim().toUpperCase(),
            );
            if (exact) {
              setSelected(exact.partno);
              void session.loadComponents(exact.partno);
            } else setBrowseQuery(query);
          }}
        >
          <input
            id="direct-wo-assembly"
            ref={lookup}
            value={query}
            maxLength={256}
            placeholder="Part number"
            onChange={(e) => {
              setQuery(e.target.value);
              setSelected(null);
            }}
          />
          <button type="submit" disabled={!query.trim()}>
            Use part
          </button>
          <button type="button" onClick={() => setBrowseQuery(query)}>
            <Search size={15} aria-hidden="true" />
            Search assemblies
          </button>
        </form>
      </div>
      {browseQuery !== null && visible && !state.blocked && (
        <LookupDialog title="Search assemblies" onClose={() => setBrowseQuery(null)}>
          <div className="space-y-3 py-3">
            <p className="text-xs text-steel">
              Only parts marked as assemblies in PCMRP appear here.
            </p>
            <label className="block text-sm text-steel">
              Search assemblies
              <input
                className={`${input} mt-1 w-full`}
                value={browseQuery}
                maxLength={256}
                onChange={(event) => setBrowseQuery(event.target.value)}
                placeholder="Part number or description"
              />
            </label>
            <label className="block text-sm text-steel">
              Assembly type
              <select
                className={`${input} mt-1 w-full`}
                value={type}
                onChange={(event) => setType(event.target.value)}
              >
                <option value="">All types</option>
                {types.map((value) => (
                  <option key={value} value={value}>
                    {value || 'Unclassified'}
                  </option>
                ))}
              </select>
            </label>
            <p className="text-xs text-steel" aria-live="polite">
              {state.loading && !hasFirstPage && !state.catalog.length
                ? 'Loading assemblies…'
                : partial
                  ? `${number.format(matches.items.length)} ${matches.items.length === 1 ? 'match' : 'matches'} so far · ${number.format(state.catalog.length)} of ${number.format(state.catalogTotal)} assemblies loaded`
                  : `${number.format(matches.items.length)} ${matches.items.length === 1 ? 'assembly' : 'assemblies'}`}
            </p>
          </div>
          <AssemblyWindow
            rows={matches.items}
            searching={state.loading && (partial || !hasFirstPage)}
            partial={partial}
            selected={selected}
            warm={session.loadComponents}
            choose={(row) => {
              if (row.partno !== selected) void session.loadComponents(row.partno);
              setSelected(row.partno);
              setQuery(row.partno);
              setBrowseQuery(null);
            }}
          />
        </LookupDialog>
      )}
      {chosen && (
        <AddAssembly
          key={chosen.partno}
          row={chosen}
          add={(qty) => {
            if (session.add(chosen.partno, qty)) {
              setSelected(null);
              setQuery('');
              lookup.current?.focus();
            }
          }}
          disabled={state.blocked || state.storageError}
        />
      )}
    </aside>
  );
}
function AssemblyWindow({
  rows,
  searching,
  partial,
  selected,
  choose,
  warm,
}: {
  rows: readonly AssemblyRow[];
  searching: boolean;
  partial: boolean;
  selected: string | null;
  choose: (row: AssemblyRow) => void;
  warm: (part: string) => Promise<boolean>;
}) {
  const ref = useRef<HTMLDivElement>(null),
    id = useId();
  const [top, setTop] = useState(0),
    [height, setHeight] = useState(300);
  const rowHeight = 72;
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setHeight(entry.contentRect.height));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const keys = useTableKeyNav({
    rowCount: rows.length,
    rowHeight,
    scrollRef: ref,
    onEnter: (index) => choose(rows[index]),
    onSpace: (index) => choose(rows[index]),
  });
  const [hovered, setHovered] = useState('');
  const candidate = hovered || (keys.focusedIndex === null ? '' : rows[keys.focusedIndex]?.partno);
  useEffect(() => {
    if (!candidate) return;
    const timer = window.setTimeout(() => void warm(candidate), 100);
    return () => window.clearTimeout(timer);
  }, [candidate, warm]);
  const count = Math.ceil(height / rowHeight) + 8,
    start = Math.min(
      Math.max(0, rows.length - count),
      Math.max(0, Math.floor(top / rowHeight) - 4),
    );
  return (
    <div
      ref={ref}
      className="h-[min(43vh,28rem)] overflow-y-auto focus-visible:outline-2 focus-visible:outline-accent"
      role="listbox"
      aria-label="Assemblies"
      aria-activedescendant={keys.focusedIndex === null ? undefined : `${id}-${keys.focusedIndex}`}
      tabIndex={0}
      onKeyDown={keys.handleKeyDown}
      onScroll={(event) => setTop(event.currentTarget.scrollTop)}
    >
      {rows.length ? (
        <div className="relative" style={{ height: rows.length * rowHeight }}>
          {rows.slice(start, start + count).map((row, offset) => {
            const index = start + offset;
            return (
              <div
                id={`${id}-${index}`}
                role="option"
                aria-selected={selected === row.partno}
                onPointerEnter={(event) => {
                  if (event.pointerType === 'mouse') setHovered(row.partno);
                }}
                onPointerLeave={() => setHovered('')}
                key={row.partno}
                onClick={() => {
                  keys.setFocusedIndex(index);
                  choose(row);
                }}
                className={`absolute inset-x-0 cursor-pointer border-b border-surface-3 px-4 py-2 text-sm hover:bg-surface-2 ${selected === row.partno ? 'bg-surface-2' : ''} ${keys.focusedIndex === index ? 'ring-1 ring-sky ring-inset' : ''}`}
                style={{ top: index * rowHeight, height: rowHeight }}
              >
                <span
                  className="workspace-assembly-name flex items-center justify-between gap-2 font-mono text-lift"
                  title={row.partno}
                >
                  <PartNumberLink className="truncate" partNumber={row.partno} />{' '}
                  <PartTypeBadge typeName={row.parttype} />
                </span>
                <span className="block truncate text-xs text-steel" title={row.descript ?? ''}>
                  {row.descript || row.parttype || 'No description'}
                </span>
              </div>
            );
          })}
        </div>
      ) : (
        <p className="px-4 py-6 text-sm text-steel">
          {searching
            ? 'Finding assemblies…'
            : partial
              ? 'No matches in the assemblies loaded so far.'
              : 'No matching assemblies.'}
        </p>
      )}
    </div>
  );
}
function AddAssembly({
  row,
  add,
  disabled,
}: {
  row: AssemblyRow;
  add: (qty: number) => void;
  disabled: boolean;
}) {
  const [qty, setQty] = useState('1');
  const help = useId();
  const quantity = parseManualQuantity(qty);
  return (
    <form
      className="mt-2 flex flex-wrap items-end gap-4 border-t border-surface-3 py-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (quantity !== null && !disabled) add(quantity);
      }}
    >
      <p className="truncate font-mono text-sm" title={row.partno}>
        <PartNumberLink partNumber={row.partno} />
      </p>
      {row.stock_targets && (
        <div className="mt-2 text-xs text-steel">
          <p>
            Suggested replenishment{' '}
            <strong>{number.format(row.stock_targets.replenishment_quantity)}</strong> across all
            orders
          </p>
          <p>
            Shelf minimum {number.format(row.stock_targets.minimum)}
            {row.stock_targets.maximum != null &&
              ` · Maximum ${number.format(row.stock_targets.maximum)}`}
          </p>
          <StockTargetWarning targets={row.stock_targets} />
        </div>
      )}
      <div className="mt-2 flex items-end gap-2">
        <label className="min-w-0 flex-1 text-xs text-steel">
          Manual quantity
          <input
            autoFocus
            className={`${input} mt-1 w-full tabular-nums`}
            type="number"
            min={1}
            max={Number.MAX_SAFE_INTEGER}
            step={1}
            required
            aria-invalid={quantity === null}
            aria-describedby={quantity === null ? help : undefined}
            value={qty}
            onChange={(event) => setQty(event.target.value)}
          />
        </label>
        <button type="submit" className={button} disabled={disabled || quantity === null}>
          <Plus size={14} className="mr-1 inline" />
          Add
        </button>
      </div>
      {quantity === null && (
        <p id={help} role="status" className="text-sm text-warning">
          {quantityHint}
        </p>
      )}
    </form>
  );
}
function QuantityField({
  value,
  part,
  commit,
  disabled,
  quantityIssue,
}: {
  value: number;
  part: string;
  commit: (qty: number) => void;
  disabled: boolean;
  quantityIssue: QuantityIssue;
}) {
  const [text, setText] = useState<string | null>(null);
  const help = useId();
  const quantity = text === null ? value : parseManualQuantity(text);
  useEffect(() => () => quantityIssue(part, false), [part, quantityIssue]);
  function revert() {
    quantityIssue(part, false);
    setText(null);
  }
  return (
    <div className="space-y-1">
      <label className="flex items-center gap-2 text-xs text-steel">
        Quantity
        <input
          className={`${input} w-24 tabular-nums`}
          aria-label={`Quantity for ${part}`}
          type="number"
          min={1}
          max={Number.MAX_SAFE_INTEGER}
          step={1}
          required
          disabled={disabled}
          aria-invalid={quantity === null}
          aria-describedby={quantity === null ? help : undefined}
          value={text ?? String(value)}
          onChange={(event) => {
            const raw = event.currentTarget.value;
            setText(raw);
            quantityIssue(part, parseManualQuantity(raw) === null);
          }}
          onBlur={() => {
            if (quantity === null) return;
            if (quantity !== value) commit(quantity);
            setText(null);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur();
            if (event.key === 'Escape') {
              event.stopPropagation();
              revert();
            }
          }}
        />
      </label>
      {quantity === null && (
        <div className="max-w-64 text-xs text-warning">
          <p id={help} role="alert">
            {quantityHint} Preview paused. Saved quantity {value}.
          </p>
          <button type="button" className="underline" onClick={revert}>
            Keep {value} (Esc)
          </button>
        </div>
      )}
    </div>
  );
}
function Draft({
  state,
  session,
  disabled,
  quantityIssue,
  edit,
  selection,
  bulkEditable,
  bulkEditor,
}: {
  state: IndividualSessionState;
  session: ServiceIndividualSession;
  disabled: boolean;
  quantityIssue: QuantityIssue;
  edit?: EditType;
  selection: PartTypeSelection;
  bulkEditable: boolean;
  bulkEditor: ReactNode;
}) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const selectionPanel = useRef<HTMLElement>(null);
  const captured =
    state.selected?.reviewed &&
    state.references.find((row) => row.job_id === state.selectedId)?.intent;
  const different =
    captured?.kind === 'prepare' && !sameManualSelection(captured.items, state.draft);
  const earlier =
    state.selected && state.basis && !sameIndividualBasis(state.selected, state.basis);
  const currentCheck = useSourceCheck(state.basis?.expected_context, state.basis?.generation_id);
  const catalog = useMemo(
    () => new Map(state.catalog.map((row) => [row.partno, row])),
    [state.catalog],
  );
  const toggle = (part: string) => {
    const next = new Set(expanded);
    if (next.has(part)) next.delete(part);
    else {
      next.add(part);
      void session.loadComponents(part, true);
    }
    setExpanded(next);
  };
  const remove = (part: string) => {
    if (!session.remove(part) || !selection.parts.length) return;
    // A part can occur under several selected assemblies or be a selected root itself.
    const remaining = new Set<string>();
    for (const root of state.draft) {
      if (root.part_number === part) continue;
      remaining.add(root.part_number.trim().toUpperCase());
      const children =
        state.boms[root.part_number]?.root.children ?? state.components[root.part_number]?.rows;
      for (const child of children ?? []) remaining.add(child.part_number.trim().toUpperCase());
    }
    for (const selected of selection.parts) {
      if (!remaining.has(selected.trim().toUpperCase())) selection.toggle(selected);
    }
  };
  return (
    <section
      ref={selectionPanel}
      tabIndex={-1}
      className="workspace-panel"
      aria-label="Selected assemblies"
      data-part-type-list
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="workspace-section-title">
          <Layers size={18} aria-hidden="true" />
          Selected assemblies
        </h2>
        <div className="flex flex-wrap gap-2">
          {!!state.draft.length &&
            state.selected &&
            (different || earlier || state.selected.pdf) && (
              <button
                type="button"
                className={button}
                disabled={disabled || state.reading}
                onClick={() => void session.preview()}
              >
                Preview current selection
              </button>
            )}
          <button
            className={button}
            disabled={!state.draft.length || state.blocked || state.storageError}
            onClick={() => {
              if (session.clear()) selection.clear();
            }}
          >
            Clear selection
          </button>
          {!!state.draft.length &&
            (state.selected?.state === 'failed' ||
              state.selected?.state === 'cancelled' ||
              !!state.message) && (
              <button className={button} disabled={disabled} onClick={() => void session.prepare()}>
                Retry preview
              </button>
            )}
        </div>
      </div>
      {bulkEditor}
      {!state.draft.length ? (
        <div className="space-y-1 border-y border-surface-3 py-6 text-sm text-steel">
          <p className="font-semibold text-lift">
            Choose an assembly and enter its manual quantity.
          </p>
          <p>
            Use the part number or choose Search assemblies. To build two, enter 2 in Manual
            quantity and choose Add.
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          {state.draft.map((item) => (
            <DraftRow
              key={item.part_number}
              item={item}
              quantityIssue={quantityIssue}
              rows={
                state.boms[item.part_number]?.root.children ??
                state.components[item.part_number]?.rows
              }
              total={
                state.boms[item.part_number]?.root.children.length ??
                state.components[item.part_number]?.total
              }
              typeName={
                state.boms[item.part_number]?.root.ticket_type ??
                catalog.get(item.part_number)?.parttype
              }
              edit={edit}
              selection={bulkEditable && catalog.has(item.part_number) ? selection : undefined}
              remove={() => remove(item.part_number)}
              expanded={expanded.has(item.part_number)}
              basis={state.online ? state.basis : null}
              toggle={() => toggle(item.part_number)}
              session={session}
              busy={state.blocked || state.storageError}
            />
          ))}
        </div>
      )}
      {different && state.selectedId && (
        <SavedQuantities
          key={JSON.stringify([
            state.selectedId,
            state.draft.map((item) => [item.part_number, item.qty]),
          ])}
          count={state.draft.length}
          disabled={disabled || state.loading || state.reading}
          onCopy={() => {
            if (!session.useSavedQuantities(state.selectedId!)) return;
            selection.clear();
            setExpanded(new Set());
            selectionPanel.current?.focus();
          }}
        />
      )}
      {state.basis && (
        <p className="mt-3 text-xs text-steel">
          Planning date: {state.basis.business_date}
          {!currentCheck && state.freshness?.is_stale ? ' · Old or unknown capture time' : ''}
          {!currentCheck && state.freshness?.last_load
            ? ` · Source captured ${state.freshness.last_load}`
            : ''}
        </p>
      )}
      {!state.libraryReady && state.online && (
        <p className="mt-2 text-xs text-warning">
          No drawing generation is available. Preparation will report missing drawings for review.
        </p>
      )}
    </section>
  );
}
function SavedQuantities({
  count,
  disabled,
  onCopy,
}: {
  count: number;
  disabled: boolean;
  onCopy: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  return (
    <div className="mt-3 space-y-2 rounded border border-warning/50 p-3 text-sm">
      <p role="status">
        You opened a saved preview. Generating PDFs uses the saved quantities below.
        {count > 0 && ' Your current selection above is different.'}
      </p>
      {confirm ? (
        <div
          role="group"
          aria-label="Replace selected assemblies"
          className="flex flex-wrap items-center gap-2"
        >
          <p>
            Replace all {count} selected {count === 1 ? 'assembly' : 'assemblies'} with the saved
            list? The original preview stays in history.
          </p>
          <button type="button" className={button} onClick={onCopy} disabled={disabled}>
            Replace selection
          </button>
          <button type="button" className={button} onClick={() => setConfirm(false)}>
            Cancel
          </button>
        </div>
      ) : (
        <button
          type="button"
          className={button}
          onClick={count ? () => setConfirm(true) : onCopy}
          disabled={disabled}
        >
          Edit saved quantities
        </button>
      )}
    </div>
  );
}
function DraftRow({
  item,
  quantityIssue,
  rows,
  total,
  typeName,
  edit,
  selection,
  remove,
  expanded,
  basis,
  toggle,
  session,
  busy,
}: {
  item: ManualItem;
  quantityIssue: QuantityIssue;
  rows?: readonly DirectComponent[];
  total?: number;
  typeName?: string;
  edit?: EditType;
  selection?: PartTypeSelection;
  remove: () => void;
  expanded: boolean;
  basis: IndividualBasis | null;
  toggle: () => void;
  session: ServiceIndividualSession;
  busy: boolean;
}) {
  useEffect(() => {
    if (!expanded || !basis) return;
    void session.loadComponents(item.part_number, true);
    return () => session.stopComponentPaging(item.part_number, basis);
  }, [expanded, basis, session, item.part_number]);
  return (
    <article className="border-b border-surface-3 pb-3">
      <div
        className="flex flex-wrap items-center gap-3"
        data-row-checked={selection?.has(item.part_number) || undefined}
        onMouseDown={selection && !busy ? prepareRowRange : undefined}
        onClick={(event) => togglePartRow(event, selection)}
      >
        {selection && (
          <PartTypeCheckbox part={item.part_number} selection={selection} disabled={busy} />
        )}
        <button
          className="rounded p-1 hover:bg-surface-1 focus-visible:outline-2 focus-visible:outline-accent"
          aria-expanded={expanded}
          aria-label={`Components for ${item.part_number}`}
          onClick={toggle}
        >
          {expanded ? (
            <ChevronDown className="inline" size={16} />
          ) : (
            <ChevronRight className="inline" size={16} />
          )}
          <span className="text-xs">Components</span>
        </button>
        <span className="min-w-0 flex-1">
          <PartNumberLink
            className="block truncate font-mono text-sm"
            partNumber={item.part_number}
          />
          <span className="block truncate text-xs text-steel">{item.description}</span>
        </span>
        <PartTypeAssignmentBadge
          partNumber={item.part_number}
          typeName={typeName}
          onEdit={edit ? () => edit(item.part_number) : undefined}
        />
        <QuantityField
          part={item.part_number}
          value={item.qty}
          quantityIssue={quantityIssue}
          commit={(qty) => session.quantity(item.part_number, qty)}
          disabled={busy}
        />
        <button
          className={button}
          aria-label={`Remove ${item.part_number}`}
          disabled={busy}
          onClick={remove}
        >
          <Trash2 size={15} />
        </button>
      </div>
      {expanded &&
        (rows ? (
          <Components
            rows={rows}
            total={total}
            qty={item.qty}
            edit={edit}
            selection={selection}
            add={(index) => session.addComponent(item.part_number, index)}
            disabled={busy}
          />
        ) : (
          <p role="status" className="min-h-12 py-3 text-sm text-steel">
            Loading components…
          </p>
        ))}
    </article>
  );
}
function Components({
  rows,
  total,
  qty,
  add,
  edit,
  selection,
  disabled = false,
}: {
  rows: readonly DirectComponent[];
  total?: number;
  qty: number;
  add?: (index: number) => void;
  edit?: EditType;
  selection?: PartTypeSelection;
  disabled?: boolean;
}) {
  if (!rows.length) return <p className="py-3 text-sm text-steel">No direct components.</p>;
  return (
    <div className="mt-2 overflow-x-auto">
      {total !== undefined && rows.length < total && (
        <p role="status" className="mb-1 text-xs text-steel">
          {number.format(rows.length)} of {number.format(total)} components loaded
        </p>
      )}
      <table className="workspace-data work-components w-full min-w-[600px] text-left">
        <caption className="pb-2 text-left text-steel">
          Direct components · required for manual quantity {number.format(qty)}
        </caption>
        <thead className="border-b border-surface-3 text-steel">
          <tr>
            {selection && (
              <th className="w-8">
                <span className="sr-only">Select part</span>
              </th>
            )}
            {[
              'Part',
              'Description',
              'Part type',
              'Per unit',
              'Required',
              'On hand',
              ...(add ? [''] : []),
            ].map((label, index) => (
              <th key={index} className="px-2 py-2" data-number={index >= 3 && index <= 5}>
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((node, index) => (
            <tr
              key={`${node.part_number}:${index}`}
              className="border-b border-surface-3"
              data-row-checked={selection?.has(node.part_number) || undefined}
              onMouseDown={selection && !disabled ? prepareRowRange : undefined}
              onClick={(event) => togglePartRow(event, selection)}
            >
              {selection && (
                <td className="w-8 px-2">
                  <PartTypeCheckbox
                    part={node.part_number}
                    selection={selection}
                    disabled={disabled}
                  />
                </td>
              )}
              <td
                className="max-w-40 truncate px-2 py-2 font-mono"
                title={node.part_number}
                aria-label={node.part_number}
              >
                <PartNumberLink partNumber={node.part_number} />
              </td>
              <td className="max-w-56 truncate px-2 py-2" title={node.description}>
                {node.description}
              </td>
              <td className="px-2 py-2">
                <PartTypeAssignmentBadge
                  partNumber={node.part_number}
                  typeName={node.ticket_type}
                  onEdit={edit ? () => edit(node.part_number) : undefined}
                />
              </td>
              <td className="px-2 py-2 tabular-nums">{node.qty_per}</td>
              <td className="px-2 py-2 tabular-nums">
                {manualComponentRequirement(node, qty).toFixed()}
              </td>
              <td className="px-2 py-2 tabular-nums" {...quantityAttributes(node.on_hand)}>
                {node.on_hand}
              </td>
              {add && (
                <td className="px-2 py-2">
                  {node.part_assy.toUpperCase() === 'A' && node.qty_required > 0 && (
                    <button
                      className={button}
                      disabled={disabled}
                      onClick={() => add(index)}
                      aria-label={`Add component ${node.part_number}`}
                    >
                      Add assembly
                    </button>
                  )}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
function SelectedWork({
  job,
  state,
  session,
  disabled,
}: {
  job: IndividualWorkResponse;
  state: IndividualSessionState;
  session: ServiceIndividualSession;
  disabled: boolean;
}) {
  if (job.state === 'completed' && job.reviewed)
    return (
      <Preparation
        key={job.job_id}
        reviewed={job.reviewed}
        session={session}
        disabled={disabled}
        older={state.basis !== null && !sameIndividualBasis(job, state.basis)}
      />
    );
  if (job.state === 'completed' && job.pdf)
    return (
      <Generated
        key={job.job_id}
        job={job}
        session={session}
        online={state.online && !state.blocked}
      />
    );
  if (job.state === 'completed' && job.bom)
    return state.basis &&
      sameIndividualBasis(job, state.basis) &&
      state.boms[job.bom.root.part_number] ? null : (
      <section aria-label="Retained unit BOM">
        <h2 className="font-heading text-lg font-semibold">
          BOM for <PartNumberLink partNumber={job.bom.root.part_number} />
        </h2>
        <p className="mt-1 text-sm text-steel">One assembly · planning date {job.business_date}</p>
        {state.basis && !sameIndividualBasis(job, state.basis) && (
          <p className="mt-2 text-sm text-warning">
            This retained BOM uses an earlier source, classification or planning date.
          </p>
        )}
        <Components rows={job.bom.root.children} qty={1} />
      </section>
    );
  return (
    <section className="border-t border-surface-3 pt-4" aria-label="Work Order status">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-heading font-semibold">
          {labels[job.operation]} · {job.state}
        </h2>
        <button
          className={button}
          disabled={state.reading || state.blocked}
          onClick={() => void session.refreshSelected()}
        >
          Check status
        </button>
      </div>
      <p className="mt-2 text-sm text-steel">
        {job.error
          ? (failures[job.error] ?? 'Work could not finish. Its history and inputs are preserved.')
          : job.state === 'cancelled'
            ? 'This request was cancelled. Its history is preserved.'
            : 'This request is in progress. You can continue reviewing the selected assemblies.'}
      </p>
    </section>
  );
}
function Preparation({
  reviewed,
  session,
  disabled,
  older,
}: {
  reviewed: IndividualPreparationView;
  session: ServiceIndividualSession;
  disabled: boolean;
  older: boolean;
}) {
  const [accepted, setAccepted] = useState(false);
  const [separate, setSeparate] = useState<IndividualSeparateRequest | null>();
  const warnings = reviewed.warning_ids.length > 0;
  return (
    <section className="workspace-panel work-review" aria-label="Review captured Work Orders">
      <h2 className="workspace-section-title">
        <ClipboardCheck size={18} aria-hidden="true" />
        Review captured Work Orders
      </h2>
      {older && (
        <p className="mt-2 text-sm text-warning">
          This preparation retains an earlier source, classification or planning date. Generation
          uses these captured inputs.
        </p>
      )}
      <p className="mt-1 text-sm text-steel">
        {reviewed.packets.length} {reviewed.packets.length === 1 ? 'packet' : 'packets'} in the
        order shown · planning date {reviewed.planning.as_of_date}
      </p>
      <p className="mt-1 text-sm text-steel">
        Preparation only. Generating or printing these packets does not authorize production.
      </p>
      <div className="mt-4 space-y-5">
        {reviewed.packets.map((packet) => (
          <article key={packet.part_number}>
            <h3
              className="font-semibold"
              aria-label={`${packet.part_number} · quantity ${number.format(packet.qty)}`}
            >
              <PartNumberLink className="font-mono" partNumber={packet.part_number} /> · quantity{' '}
              {number.format(packet.qty)}
            </h3>
            <p className="mt-1 text-sm text-steel">
              {packet.root.description} <PartTypeBadge typeName={packet.root.ticket_type} />
            </p>
            <p className="mt-2 text-xs text-steel">
              Work Order first
              {packet.drawing_exclusion
                ? ` · ${exclusionLabels[packet.drawing_exclusion]}`
                : packet.drawings.length
                  ? ` · ${packet.drawings.map((drawing, index) => `Drawing ${index + 1}: ${drawing.page_count} page(s)`).join(' · ')}`
                  : ' · No drawing included'}
            </p>
            <details className="mt-2">
              <summary className="cursor-pointer text-sm text-steel">Captured components</summary>
              <Components rows={packet.root.children} qty={packet.qty} />
            </details>
          </article>
        ))}
      </div>
      {reviewed.skipped.length > 0 && (
        <div className="mt-4 text-sm text-warning">
          <h3 className="font-semibold">Skipped parts</h3>
          <ul className="mt-1 list-inside list-disc">
            {reviewed.skipped.map((row) => (
              <li key={row.part_number}>
                <PartNumberLink partNumber={row.part_number} /> — {row.reason}
              </li>
            ))}
          </ul>
        </div>
      )}
      {!!reviewed.packets.length && (
        <BookOverlapCheck session={session} reviewed={reviewed} onSeparate={setSeparate} />
      )}
      {warnings && (
        <div className="mt-4 space-y-2 border border-warning/40 bg-surface-1 p-4 text-sm">
          <h3 className="font-semibold text-warning">Review the retained warnings</h3>
          {reviewed.warning_ids.some((id) => id.endsWith(':source')) && (
            <p>
              The source capture was old or unavailable when these Work Orders were reviewed.
              {reviewed.source.last_load &&
                ` Source captured ${new Date(reviewed.source.last_load).toLocaleString()}.`}
            </p>
          )}
          {reviewed.missing_drawings.length > 0 && (
            <p>
              Missing drawings: <PartNumberList parts={reviewed.missing_drawings} />
            </p>
          )}
          {reviewed.drawing_problems.length > 0 && (
            <ul className="list-inside list-disc">
              {reviewed.drawing_problems.map((row, index) => (
                <li key={index}>
                  <PartNumberLink partNumber={row.part_number} />: {problemLabels[row.reason]}
                  {row.filename ? ` (${row.filename})` : ''}
                </li>
              ))}
            </ul>
          )}
          <label className="flex items-start gap-2 pt-2">
            <input
              type="checkbox"
              className="mt-1 accent-accent"
              checked={accepted}
              onChange={(event) => setAccepted(event.target.checked)}
            />
            Generate using this retained preparation, including the listed source and drawing
            warnings.
          </label>
        </div>
      )}
      <button
        className="workspace-primary mt-4"
        disabled={
          disabled || !reviewed.packets.length || (warnings && !accepted) || separate === null
        }
        onClick={() => void session.generate(accepted, separate ?? undefined)}
      >
        <FileText size={16} aria-hidden="true" />
        Generate retained PDFs
      </button>
    </section>
  );
}
function Generated({
  job,
  online,
  session,
}: {
  job: IndividualWorkResponse;
  online: boolean;
  session: ServiceIndividualSession;
}) {
  const pdf = job.pdf!;
  const [printing, setPrinting] = useState(false);
  return (
    <section className="border-t border-surface-3 pt-5" aria-label="Generated Work Order PDFs">
      <h2 className="font-heading text-lg font-semibold">Generated PDFs</h2>
      {job.separate_request && (
        <p className="mt-2 break-words text-sm">
          Separate request · Book {job.separate_request.book_job_id} · packet{' '}
          {job.separate_request.packet_number} · {job.separate_request.reason}
        </p>
      )}
      <p className="mt-1 text-sm text-steel">
        {pdf.packets.length} packet(s) · {pdf.artifact.page_count} pages · retained manual
        quantities and drawing order
      </p>
      <div className="mt-3 divide-y divide-surface-3">
        <OriginalRow job={job} label="combined PDF" />
        <div className="pt-3">
          <h3 className="text-sm font-semibold">Individual packets</h3>
          {pdf.packets.map((packet) => (
            <OriginalRow
              key={packet.artifact.artifact_id}
              job={job}
              artifactId={packet.artifact.artifact_id}
              label={`${packet.part_number} · quantity ${packet.qty}`}
              caption={
                <>
                  <PartNumberLink partNumber={packet.part_number} /> · quantity {packet.qty}
                </>
              }
            />
          ))}
        </div>
      </div>
      {printing ? (
        <Suspense
          fallback={
            <p className="mt-4 text-sm text-steel" role="status">
              Loading packet printing…
            </p>
          }
        >
          <IndividualPrinting
            selection={individualSelection(job)}
            packetCount={pdf.packets.length}
            online={online}
          />
        </Suspense>
      ) : (
        <button className={`${button} mt-4`} onClick={() => setPrinting(true)}>
          Print packet group
        </button>
      )}
      <GeneratedPacketStatus job={job} session={session} online={online} />
    </section>
  );
}
function OriginalRow({
  job,
  label,
  caption,
  artifactId,
}: {
  job: IndividualWorkResponse;
  label: string;
  caption?: React.ReactNode;
  artifactId?: string;
}) {
  const [busy, setBusy] = useState(false),
    [note, setNote] = useState('');
  const run = async (action: IndividualFileAction) => {
    setBusy(true);
    setNote('');
    try {
      const selected = individualSelection(job, artifactId);
      if (action !== 'download' && !(await individualFileAction('status', selected)))
        await individualFileAction('download', selected);
      const result = await individualFileAction(action, selected);
      setNote(
        action === 'save'
          ? result
            ? 'Original saved.'
            : 'Save cancelled.'
          : action === 'open'
            ? 'Original opened.'
            : 'Verified device copy is ready.',
      );
    } catch (error) {
      setNote(
        error instanceof Error
          ? error.message
          : 'The original is unavailable. Existing copies and history are preserved.',
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="py-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="min-w-0 break-words text-sm">{caption ?? label}</span>
        <div className="flex flex-wrap gap-2">
          <button
            className={button}
            aria-label={`Download ${label}`}
            disabled={busy}
            onClick={() => void run('download')}
          >
            Download
          </button>
          <button
            className={button}
            aria-label={`View ${label}`}
            disabled={busy}
            onClick={() => void run('open')}
          >
            View
          </button>
          <button
            className={button}
            aria-label={`Save ${label}`}
            disabled={busy}
            onClick={() => void run('save')}
          >
            Save
          </button>
        </div>
      </div>
      {(busy || note) && (
        <p className="mt-2 text-xs text-steel" role="status">
          {busy ? 'Checking the retained original…' : note}
        </p>
      )}
    </div>
  );
}
function History({
  state,
  session,
  onSelect,
}: {
  state: IndividualSessionState;
  session: ServiceIndividualSession;
  onSelect: (id: string) => void;
}) {
  if (!state.references.length) return null;
  return (
    <details className="border-t border-surface-3 pt-4">
      <summary className="cursor-pointer font-heading font-semibold">
        Work Order history · {state.references.length}
      </summary>
      <p className="mt-2 text-xs text-steel">
        Reopen a previous preview or generated PDF from this device.
      </p>
      {!state.references.length ? (
        <p className="mt-3 text-sm text-steel">No retained Work Orders on this device yet.</p>
      ) : (
        <ul className="mt-3 divide-y divide-surface-3">
          {state.references.map((row) => (
            <li key={row.job_id} className="flex flex-wrap items-center justify-between gap-2 py-3">
              <div className="min-w-0">
                <button
                  className="min-w-0 rounded text-left text-sm hover:text-sky focus-visible:outline-2 focus-visible:outline-accent"
                  disabled={state.reading || state.blocked}
                  aria-current={state.selectedId === row.job_id ? 'true' : undefined}
                  onClick={() => onSelect(row.job_id)}
                >
                  <span className="font-semibold">
                    {labels[row.operation]} · {row.state}
                  </span>
                </button>
                <span className="block text-xs text-steel">
                  {row.intent.kind === 'bom' ? (
                    <PartNumberLink partNumber={row.intent.part_number} />
                  ) : row.intent.kind === 'prepare' ? (
                    <>
                      {row.intent.items.slice(0, 3).map((item, index) => (
                        <span key={item.part_number}>
                          {index > 0 && ', '}
                          <PartNumberLink partNumber={item.part_number} /> × {item.qty}
                        </span>
                      ))}
                      {row.intent.items.length > 3 && ` + ${row.intent.items.length - 3} more`}
                    </>
                  ) : (
                    'Retained preparation'
                  )}{' '}
                  · {row.business_date} · {new Date(row.at).toLocaleTimeString()}
                </span>
              </div>
              <button
                className={button}
                disabled={occupying(row.state) || state.busy || state.reading || state.storageError}
                onClick={() => session.forget(row.job_id)}
                aria-label={`Forget ${labels[row.operation]} history ${row.job_id}`}
              >
                Forget entry
              </button>
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}
