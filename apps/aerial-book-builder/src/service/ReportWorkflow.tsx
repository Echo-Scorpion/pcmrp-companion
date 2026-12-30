import { RecoveryHelp } from './guides/PageHelp';
import { quantityAttributes } from '../lib/quantityAttributes';
import { useSessionWork } from './sessionWork';
import { PartNumberLink } from './PartNumberLink';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import PartTypeBadge from './PartTypeBadge';
import {
  ChartNoAxesColumn,
  ChevronDown,
  ChevronRight,
  History,
  PanelTopClose,
  Printer,
  RefreshCw,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import { WorkspaceStatus } from './WorkspaceStatus';
import { ServiceReportSession } from './reportSession';
import type { InventorySession } from './inventorySession';
import type { ReportReference } from './reportProtocol';
import { reportFileAction, reportSelection } from './reportFiles';
import { RecoveryTarget } from './RecoveryTarget';
import {
  editableReport,
  formatReportEntries,
  reportRows,
  reportScope,
  reportTotals,
  reportTypes,
  type UnitType,
} from './reportRows';
import { sameContext } from '../lib/remoteProtocol';
import ReportPrinting from './ReportPrinting';
import OpenOrderPicker from './OpenOrderPicker';
import ReportComponents from './ReportComponents';
import SavedReportComparison from './SavedReportComparison';
import { selectionKey } from './reportPrintProtocol';
import type { ReportTableBody, ReportTableView, ReportWorkResponse } from './generated/types.gen';

const button = 'workspace-button';
const input =
  'rounded border border-surface-3 bg-surface-1 px-3 py-2 text-sm text-lift focus-visible:outline-2 focus-visible:outline-accent';
const labels = { table: 'Table', prepare: 'Preparation', generate: 'PDF' };
const units: [UnitType, string][] = [
  ['aerial', 'Aerials'],
  ['kit', 'Kits'],
  ['part_order', 'Part orders'],
  ['decal', 'Decals'],
];
const activeState = (value: string) => ['queued', 'running', 'uncertain'].includes(value);
function scopeKey(scope: Pick<ReportTableBody, 'sales_order' | 'aerials' | 'unit_types'>) {
  return JSON.stringify([scope.sales_order ?? [], scope.aerials ?? [], scope.unit_types ?? []]);
}
const failures: Partial<Record<NonNullable<ReportWorkResponse['error']>, string>> = {
  no_units: 'No matching units were found in the retained source.',
  stale_table: 'The table changed. Calculate and review a current table.',
  invalid_rows: 'The selected rows no longer match this table. Review the selection.',
  source_now_stale:
    'The snapshot reached its age limit after review. Check the source and prepare again.',
  warnings_changed: 'The source warning changed. Review a new preparation.',
  preparation_unavailable: 'This retained preparation could not be verified.',
  table_limit: 'This table exceeds the supported size. Select fewer Sales Orders or roots.',
  artifact_limit: 'This PDF exceeds the supported size or page limit. Select fewer rows.',
  cleanup_unverified:
    'Work may still be running. Its capacity stays reserved until cleanup is confirmed.',
  deadline_exceeded:
    'Report work exceeded its deadline. Its original inputs and history are preserved.',
  worker_lost: 'Report work was interrupted. It has not been repeated automatically.',
};

export default function ReportWorkflow({
  instanceId,
  active,
  inventory,
}: {
  instanceId: string;
  active: boolean;
  inventory: InventorySession;
}) {
  const [session] = useState(() => {
    try {
      return new ServiceReportSession(instanceId, window.localStorage);
    } catch {
      return null;
    }
  });
  return session ? (
    <ReportWorkspace session={session} active={active} inventory={inventory} />
  ) : (
    <p className="p-6 text-steel" role="alert">
      Report recovery storage is unavailable. Restore device storage and reopen the app.
    </p>
  );
}

function ReportWorkspace({
  session,
  active,
  inventory,
}: {
  session: ServiceReportSession;
  active: boolean;
  inventory: InventorySession;
}) {
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  useEffect(() => session.start(), [session]);
  const sharedBasis = useSyncExternalStore(inventory.subscribe, () => {
    const { online, view } = inventory.getSnapshot();
    const basis = state.basis;
    if (!online || !view || !basis || !sameContext(view.context, basis.expected_context)) return '';
    return view.policy_revision !== basis.policy_revision ||
      view.generation_id !== basis.generation_id ||
      view.result.planning.as_of_date !== basis.business_date
      ? [view.generation_id, view.policy_revision, view.result.planning.as_of_date].join(':')
      : '';
  });
  useEffect(() => {
    if (active && sharedBasis) void session.refreshBasis();
  }, [active, sharedBasis, session]);
  const [mode, setMode] = useState<'sales' | 'roots'>('sales');
  const [scopeText, setScopeText] = useState('');
  const [orderSelection, setOrderSelection] = useState<{
    orders: string[];
    generation: string;
  } | null>(null);
  const [unitTypes, setUnitTypes] = useState<UnitType[]>([]);
  const [inputError, setInputError] = useState('');
  const [printJob, setPrintJob] = useState<{ id: string; signal: AbortSignal } | null>(null);
  const continuation = useRef<AbortController | null>(null);
  function cancelContinuation() {
    continuation.current?.abort();
    continuation.current = null;
    setPrintJob(null);
  }
  function beginContinuation() {
    cancelContinuation();
    continuation.current = new AbortController();
    return continuation.current.signal;
  }
  useLayoutEffect(() => {
    if (
      !active ||
      !state.online ||
      state.blocked ||
      state.storageError ||
      state.selected?.state === 'uncertain'
    )
      continuation.current?.abort();
  }, [active, state.online, state.blocked, state.storageError, state.selected?.state]);
  useEffect(() => () => continuation.current?.abort(), []);
  const [scopeEditor, setScopeEditor] = useState<'initial' | 'opened' | 'closed'>('initial');
  const scopeField = useRef<HTMLTextAreaElement>(null);
  const focusEditor = useRef(false);
  const showScope =
    scopeEditor === 'opened' || (scopeEditor === 'initial' && state.selectedId === null);
  useLayoutEffect(() => {
    if (!showScope || !focusEditor.current) return;
    focusEditor.current = false;
    scopeField.current?.focus();
  }, [showScope]);
  const waiting =
    state.busy ||
    state.pending.length > 0 ||
    state.references.some((item) => activeState(item.state));
  const disabled =
    waiting || !state.online || state.blocked || state.storageError || state.historyFull;
  const draft = useMemo(() => {
    if (!scopeText.trim()) return { scope: null, error: '' };
    try {
      if (orderSelection && orderSelection.generation !== state.basis?.generation_id)
        return { scope: null, error: 'The open orders changed. Select the orders again.' };
      return {
        scope: reportScope(mode, orderSelection?.orders ?? scopeText, unitTypes),
        error: '',
      };
    } catch (error) {
      return {
        scope: null,
        error: error instanceof Error ? error.message : 'Check the selection.',
      };
    }
  }, [scopeText, orderSelection, mode, unitTypes, state.basis?.generation_id]);
  const draftKey = draft.scope && scopeKey(draft.scope);
  const basis = state.basis;
  const calculationKey =
    draftKey &&
    basis &&
    JSON.stringify([
      basis.expected_context,
      basis.generation_id,
      basis.policy_revision,
      basis.business_date,
      draftKey,
    ]);
  const reference = state.references.find((item) => item.job_id === state.selected?.job_id);
  const savedScope = reference?.table_request ? editableReport(reference.table_request) : null;
  const matchesDraft =
    !!reference?.table_request &&
    scopeKey(reference.table_request) === draftKey &&
    reference.generation_id === basis?.generation_id &&
    reference.policy_revision === basis.policy_revision &&
    reference.business_date === basis.business_date;
  const selected = scopeEditor === 'opened' && !matchesDraft ? null : state.selected;
  useSessionWork('reports', 'pending', state.pending.length);
  useSessionWork(
    'reports',
    showScope && !matchesDraft && !waiting && scopeText.trim() ? 'draft' : null,
  );
  const [lastAttempt, setLastAttempt] = useState<string | null>(null);
  useEffect(() => {
    if (
      !active ||
      scopeEditor !== 'opened' ||
      !draft.scope ||
      !calculationKey ||
      disabled ||
      matchesDraft ||
      lastAttempt === calculationKey
    )
      return;
    const scope = draft.scope;
    const timer = setTimeout(() => {
      setLastAttempt(calculationKey);
      void session.calculate(scope);
    }, 450);
    return () => clearTimeout(timer);
  }, [
    active,
    scopeEditor,
    draft.scope,
    calculationKey,
    disabled,
    matchesDraft,
    session,
    lastAttempt,
  ]);
  function editScope() {
    cancelContinuation();
    setScopeEditor('opened');
    setInputError('');
    setLastAttempt(null);
  }
  function historyEntry(item: ReportReference) {
    return (
      <li key={item.job_id}>
        <button
          className={`${button} w-full text-left ${item.job_id === state.selectedId ? 'bg-surface-2' : ''}`}
          aria-current={item.job_id === state.selectedId ? 'true' : undefined}
          disabled={state.busy}
          onClick={() => {
            cancelContinuation();
            setScopeEditor('closed');
            void session.select(item.job_id);
          }}
        >
          <span className="block text-lift break-words">{item.scope_label}</span>
          <span className="block text-xs text-steel">
            {labels[item.operation]} · {item.state}
          </span>
          <span className="block text-xs text-steel">{new Date(item.at).toLocaleString()}</span>
        </button>
      </li>
    );
  }
  const stale =
    !!selected &&
    !!state.basis &&
    (selected.generation_id !== state.basis.generation_id ||
      selected.policy_revision !== state.basis.policy_revision ||
      selected.business_date !== state.basis.business_date);
  return (
    <>
      <PageHeader
        icon={ChartNoAxesColumn}
        title="Production Reports"
        subtitle="Production Orders"
        badge={
          <WorkspaceStatus online={state.online} blocked={state.blocked}>
            {state.blocked
              ? 'Access unavailable'
              : state.online
                ? 'Connected'
                : selected
                  ? 'Offline · retained Report'
                  : 'Offline'}
          </WorkspaceStatus>
        }
        actions={
          <button
            className={button}
            disabled={state.blocked || state.busy}
            onClick={() => void session.refreshBasis()}
          >
            <RefreshCw size={14} aria-hidden="true" />
            {state.online ? 'Check source' : 'Reconnect'}
          </button>
        }
      />
      {active && !state.blocked && (
        <RecoveryTarget
          context={state.basis?.expected_context}
          workflow="reports"
          selected={selected?.job_id}
          online={state.online}
          original={selected?.pdf ? () => reportSelection(selected) : undefined}
          canOpen={(id) => state.references.some((row) => row.job_id === id)}
          open={(id) => {
            if (state.busy || state.reading) return;
            cancelContinuation();
            setScopeEditor('closed');
            void session.select(id);
          }}
        />
      )}
      {state.message && (
        <p className="px-6 py-2 text-sm text-steel border-b border-surface-3" role="status">
          {state.message}
        </p>
      )}
      {state.storageError && (
        <p className="px-6 py-2 text-sm text-amber-300" role="alert">
          Device recovery storage needs attention. New requests are paused; existing server work and
          originals are preserved.
        </p>
      )}
      {state.historyFull && (
        <p className="px-6 py-2 text-sm text-amber-300" role="status">
          Device Report history is full. Existing records and originals remain available.
          Already-retained requests can still be recovered.
        </p>
      )}
      {!state.blocked && (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_240px] min-h-full">
            <div className="workspace-report-main min-w-0 p-6 space-y-6">
              {!showScope && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    className={button}
                    onClick={() => {
                      focusEditor.current = true;
                      editScope();
                      setOrderSelection(null);
                      setScopeText('');
                      setUnitTypes([]);
                    }}
                  >
                    New Report
                  </button>
                  {savedScope && (
                    <button
                      className={button}
                      onClick={() => {
                        focusEditor.current = true;
                        editScope();
                        setOrderSelection(null);
                        setMode(savedScope.mode);
                        setScopeText(savedScope.text);
                        setUnitTypes(savedScope.types);
                      }}
                    >
                      Edit selection
                    </button>
                  )}
                </div>
              )}
              {showScope && (
                <section className="workspace-panel report-selection space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="workspace-section-title">
                      <SlidersHorizontal size={17} aria-hidden="true" />
                      Report selection
                    </h2>
                    {state.selectedId && (
                      <button
                        className={button}
                        type="button"
                        onClick={() => setScopeEditor('closed')}
                      >
                        <PanelTopClose size={15} aria-hidden="true" />
                        Hide selection
                      </button>
                    )}
                  </div>
                  <p className="text-sm text-steel">
                    Choose orders or enter root parts. The table updates after you pause. Filter its
                    rows before you generate or print a PDF.
                  </p>
                  <div className="flex flex-wrap gap-3 items-center">
                    <label className="text-sm text-steel">
                      Select by{' '}
                      <select
                        aria-label="Report scope"
                        className={`${input} ml-2`}
                        value={mode}
                        onChange={(event) => {
                          editScope();
                          setMode(event.target.value as 'sales' | 'roots');
                          setOrderSelection(null);
                          setScopeText('');
                          setInputError('');
                        }}
                      >
                        <option value="sales">Sales Orders</option>
                        <option value="roots">Root parts</option>
                      </select>
                    </label>
                    {state.basis && (
                      <span className="text-xs text-steel">
                        Planning date: {state.basis.business_date}
                      </span>
                    )}
                  </div>
                  <label className="block text-sm text-steel">
                    {mode === 'sales' ? 'Sales Orders' : 'Root part numbers'}
                    <textarea
                      ref={scopeField}
                      className={`${input} mt-1 w-full resize-y`}
                      rows={2}
                      value={scopeText}
                      onChange={(event) => {
                        editScope();
                        setScopeText(event.target.value);
                        setOrderSelection(null);
                        setInputError('');
                      }}
                      placeholder={
                        mode === 'sales'
                          ? 'Enter Sales Order numbers, separated by commas or new lines'
                          : 'Enter root part numbers, separated by commas or new lines'
                      }
                    />
                  </label>
                  <p className="text-xs text-steel">
                    Separate numbers with commas or new lines. Put quotes around a number that
                    contains a comma.
                  </p>
                  {mode === 'sales' && state.online && state.basis && (
                    <fieldset disabled={state.blocked}>
                      <OpenOrderPicker
                        context={state.basis.expected_context}
                        selected={orderSelection?.orders ?? draft.scope?.sales_order ?? []}
                        onSelect={(orders, generation) => {
                          editScope();
                          if (
                            generation !== state.basis?.generation_id ||
                            (orderSelection && orderSelection.generation !== generation)
                          ) {
                            setOrderSelection(null);
                            setScopeText('');
                            setInputError('The open orders changed. Select the orders again.');
                            void session.refreshBasis();
                            return;
                          }
                          setInputError('');
                          setOrderSelection(orders.length ? { orders, generation } : null);
                          setScopeText(formatReportEntries(orders));
                        }}
                      />
                    </fieldset>
                  )}
                  <fieldset className="flex flex-wrap gap-x-4 gap-y-2 text-sm text-steel">
                    <legend className="mb-1">
                      Unit types <span className="text-xs">(all when none are selected)</span>
                    </legend>
                    {units.map(([value, label]) => (
                      <label key={value} className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={unitTypes.includes(value)}
                          onChange={(event) => {
                            editScope();
                            setUnitTypes((current) =>
                              event.target.checked
                                ? [...current, value]
                                : current.filter((item) => item !== value),
                            );
                          }}
                        />
                        {label}
                      </label>
                    ))}
                  </fieldset>
                  {scopeEditor === 'opened' &&
                    draft.scope &&
                    (!matchesDraft ||
                      selected?.state === 'failed' ||
                      selected?.state === 'cancelled') &&
                    !state.pending.length &&
                    (!disabled && !state.reading ? (
                      <button
                        className={button}
                        onClick={() => {
                          setLastAttempt(calculationKey);
                          void session.calculate(draft.scope!);
                        }}
                      >
                        {lastAttempt === calculationKey || matchesDraft
                          ? 'Retry calculation'
                          : 'Calculate now'}
                      </button>
                    ) : (
                      <p className="text-sm text-steel" role="status">
                        {waiting || state.reading
                          ? 'Loading report rows…'
                          : 'Calculation paused. Check the Report status above.'}
                      </p>
                    ))}
                  {(inputError || draft.error) && (
                    <p role="alert" className="text-sm text-amber-300">
                      {inputError || draft.error}
                    </p>
                  )}
                </section>
              )}
              {!!state.pending.length && (
                <section
                  className="border border-amber-500/40 rounded p-4 space-y-3"
                  aria-label="Unconfirmed Report requests"
                >
                  <h2 className="font-semibold text-lift">Request awaiting confirmation</h2>
                  <p className="text-sm text-steel">
                    Recover the same retained request to check its outcome. Opening this page never
                    submits it again automatically.
                  </p>
                  {state.pending.map((command) => (
                    <button
                      className={button}
                      key={command.id}
                      disabled={state.busy || !state.online || state.storageError}
                      onClick={async () => {
                        cancelContinuation();
                        if (await session.recover(command.id)) setScopeEditor('closed');
                      }}
                    >
                      Recover {labels[command.body.kind].toLowerCase()} request
                    </button>
                  ))}
                </section>
              )}
              {selected && reference && (
                <section className="workspace-panel space-y-3" aria-label="Selected Report">
                  <div className="flex flex-wrap justify-between gap-3">
                    <div>
                      <h2 className="font-semibold text-lift">
                        {labels[selected.operation]} — {reference.scope_label}
                      </h2>
                      <p className="text-xs text-steel">
                        Planning date: {selected.business_date}
                        {reference.visible_count !== null
                          ? ` · ${reference.visible_count} captured rows`
                          : ''}
                      </p>
                    </div>
                    {!activeState(selected.state) ? (
                      <button
                        className={button}
                        disabled={state.busy || state.reading}
                        onClick={() => {
                          cancelContinuation();
                          if (session.moveHistory(selected.job_id)) {
                            setScopeEditor('initial');
                            setScopeText('');
                            setOrderSelection(null);
                          }
                        }}
                      >
                        <Trash2 size={14} className="inline" aria-hidden="true" /> Remove from
                        history
                      </button>
                    ) : (
                      <button
                        className={button}
                        disabled={state.reading || !state.online}
                        onClick={() => void session.refreshSelected()}
                      >
                        Check status
                      </button>
                    )}
                  </div>
                  {selected.state === 'completed' && state.online && !state.blocked && (
                    <SavedReportComparison
                      key={`compare-${selected.job_id}`}
                      selected={reference}
                      references={state.references}
                      session={session}
                    />
                  )}
                  {activeState(selected.state) && (
                    <p className="rounded bg-surface-2 p-3 text-sm text-steel" role="status">
                      {selected.state === 'queued'
                        ? 'Queued for Report work.'
                        : selected.state === 'running'
                          ? 'Report work is running. You can continue using Inventory.'
                          : 'The result is uncertain. Work will not be repeated automatically.'}
                      {selected.state === 'uncertain' && <RecoveryHelp topic="report-result" />}
                    </p>
                  )}
                  {selected.error && (
                    <p className="text-sm text-amber-300" role="alert">
                      {failures[selected.error] ??
                        'Report work could not finish. Its original inputs and history are preserved.'}
                    </p>
                  )}
                  {selected.state === 'cancelled' && (
                    <p className="text-sm text-steel">
                      This request was cancelled. Its history is preserved.
                    </p>
                  )}
                  {selected.operation === 'table' && selected.table && (
                    <ReportRows
                      key={'ReportRows:' + selected.job_id}
                      job={selected}
                      online={state.online}
                      table={selected.table}
                      salesOrders={reference.table_request?.sales_order ?? []}
                      disabled={disabled || stale}
                      stale={stale}
                      prepare={async (visible, needsOnly, types, print, search) => {
                        setScopeEditor('closed');
                        const signal = beginContinuation();
                        const completed = await session.createPdf(
                          visible,
                          needsOnly,
                          types,
                          signal,
                          search,
                        );
                        const result = session.getSnapshot().selected;
                        if (
                          !signal.aborted &&
                          print &&
                          result &&
                          (completed ||
                            (result.operation === 'prepare' && result.reviewed?.warning_ids.length))
                        )
                          setPrintJob({ id: result.job_id, signal });
                      }}
                    />
                  )}
                  {selected.operation === 'prepare' && selected.reviewed && (
                    <PreparedReport
                      key={'PreparedReport:' + selected.job_id}
                      job={selected}
                      disabled={disabled}
                      generate={async (accepted) => {
                        const print = printJob?.id === selected.job_id && !printJob.signal.aborted;
                        const signal = beginContinuation();
                        if (
                          (await session.finishGeneration(accepted, signal)) &&
                          !signal.aborted &&
                          print
                        )
                          setPrintJob({ id: session.getSnapshot().selectedId!, signal });
                      }}
                    />
                  )}
                  {selected.operation === 'generate' && selected.pdf && (
                    <DeviceReport
                      key={'DeviceReport:' + selected.job_id}
                      job={selected}
                      online={state.online}
                      openForPrint={
                        active && printJob?.id === selected.job_id && !printJob.signal.aborted
                      }
                      onPrintOpened={() => setPrintJob(null)}
                    />
                  )}
                </section>
              )}
              {!state.selected && state.selectedId && scopeEditor !== 'opened' && (
                <p className="text-sm text-steel" role="status">
                  {state.reading
                    ? 'Reading the retained Report…'
                    : 'The retained Report is unavailable. Its history is preserved; reconnect and check status.'}
                </p>
              )}
            </div>
            <aside
              className="workspace-side border-t lg:border-t-0 lg:border-l border-surface-3 p-4"
              aria-label="Report history"
            >
              <h2 className="workspace-section-title mb-3">
                <History size={16} aria-hidden="true" /> Generated reports
              </h2>
              {!state.references.some((item) => item.operation === 'generate') && (
                <p className="text-sm text-steel">Generated PDFs appear here.</p>
              )}
              <ol className="space-y-2">
                {state.references.filter((item) => item.operation === 'generate').map(historyEntry)}
              </ol>
              {state.references.some((item) => item.operation !== 'generate') && (
                <details className="mt-4 text-sm text-steel">
                  <summary>Previous calculations</summary>
                  <ol className="space-y-2 pt-2">
                    {state.references
                      .filter((item) => item.operation !== 'generate')
                      .map(historyEntry)}
                  </ol>
                </details>
              )}
              {state.removed.length > 0 && (
                <details className="mt-4 text-sm text-steel">
                  <summary>Removed reports ({state.removed.length})</summary>
                  <ul className="space-y-2 pt-2">
                    {state.removed.map((item) => (
                      <li key={item.job_id} className="rounded border border-surface-3 p-2">
                        <p>
                          {labels[item.operation]} · {item.scope_label}
                        </p>
                        <p className="text-xs">{new Date(item.at).toLocaleString()}</p>
                        <button
                          className={button}
                          disabled={state.busy || state.reading || state.historyFull}
                          onClick={() => {
                            cancelContinuation();
                            if (session.moveHistory(item.job_id, true)) {
                              setScopeEditor('closed');
                              void session.select(item.job_id);
                            }
                          }}
                        >
                          Restore
                        </button>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </aside>
          </div>
        </div>
      )}
    </>
  );
}

function ReportRows({
  job,
  online,
  table,
  salesOrders,
  disabled,
  stale,
  prepare,
}: {
  job: ReportWorkResponse;
  online: boolean;
  table: ReportTableView;
  salesOrders: readonly string[];
  disabled: boolean;
  stale: boolean;
  prepare: (
    visible: string[],
    needsOnly: boolean,
    types: string[],
    print: boolean,
    search: string,
  ) => void;
}) {
  const [search, setSearch] = useState('');
  const [needsOnly, setNeedsOnly] = useState(true);
  const [types, setTypes] = useState<string[]>([]);
  const [page, setPage] = useState(0);
  const [inspected, setInspected] = useState<string | null>(null);
  const choices = useMemo(() => reportTypes(table.items), [table.items]);
  const filtered = useMemo(
    () => reportRows(table.items, search, needsOnly, types),
    [table.items, search, needsOnly, types],
  );
  const pages = Math.max(1, Math.ceil(filtered.length / 200)),
    current = Math.min(page, pages - 1);
  const shown = filtered.slice(current * 200, (current + 1) * 200);
  const selectedRow = shown.find((row) => row.part_number === inspected);
  const totals = useMemo(() => reportTotals(filtered), [filtered]);
  return (
    <div className="space-y-3">
      {stale && (
        <p className="text-sm text-amber-300" role="alert">
          The source, policy or planning date changed. Calculate and review a current table before
          preparing.
        </p>
      )}
      <div className="flex flex-wrap gap-3 items-center">
        <label className="text-sm text-steel">
          Search rows{' '}
          <input
            className={`${input} ml-2`}
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(0);
            }}
          />
        </label>
        <label className="flex gap-2 items-center text-sm text-steel">
          <input
            type="checkbox"
            checked={needsOnly}
            onChange={(event) => {
              setNeedsOnly(event.target.checked);
              setPage(0);
            }}
          />
          Needs manufacturing only
        </label>
      </div>
      <label className="block text-sm text-steel">
        Type filter · Ctrl-click to select several{' '}
        <select
          multiple
          aria-label="Report row types"
          className={`${input} mt-1 block min-w-48`}
          size={Math.min(4, Math.max(2, choices.length))}
          value={types}
          onChange={(event) => {
            setTypes(Array.from(event.target.selectedOptions, (option) => option.value));
            setPage(0);
          }}
        >
          {choices.map((type) => (
            <option key={type} value={type}>
              {type}
            </option>
          ))}
        </select>
      </label>
      <div className="flex flex-wrap gap-3 items-center">
        <button
          className={button}
          onClick={() => {
            setTypes([]);
            setPage(0);
          }}
          disabled={!types.length}
        >
          All types
        </button>
        <button
          className={button}
          disabled={!search && !types.length && !needsOnly}
          onClick={() => {
            setSearch('');
            setNeedsOnly(false);
            setTypes([]);
            setPage(0);
          }}
        >
          Clear row filters
        </button>
        <p className="text-xs text-steel" role="status">
          {filtered.length} filtered rows. Preparation includes every filtered row across pages.
          Expand a part to see orders, material limits and components.
        </p>
        <button
          className={`${button} bg-surface-2 text-lift`}
          disabled={disabled}
          onClick={() =>
            prepare(
              filtered.map((item) => item.part_number),
              needsOnly,
              types,
              false,
              search,
            )
          }
        >
          Generate PDF
        </button>
        <button
          className={`${button} workspace-primary`}
          disabled={disabled}
          onClick={() =>
            prepare(
              filtered.map((item) => item.part_number),
              needsOnly,
              types,
              true,
              search,
            )
          }
        >
          <Printer size={15} className="inline" aria-hidden="true" /> Print report
        </button>
      </div>
      <div
        className="max-h-[45vh] overflow-auto border border-surface-3 rounded focus-visible:outline-2 focus-visible:outline-accent"
        role="region"
        aria-label="Report rows"
        tabIndex={0}
      >
        <table
          className="workspace-data report-quantities w-full text-sm whitespace-nowrap"
          aria-label="Production Report quantities"
        >
          <thead className="sticky top-0 bg-surface-2 text-steel">
            <tr>
              {[
                'Part number',
                'Description',
                'Part type',
                'Qty required',
                'Eligible on hand',
                'To make',
                'Lead days',
              ].map((title) => (
                <th className="px-3 py-2 text-left font-medium" scope="col" key={title}>
                  {title}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((item) => (
              <tr className="border-t border-surface-3" key={item.part_number}>
                <td className="px-3 py-2 font-mono">
                  <button
                    className="workspace-disclosure"
                    disabled={!online}
                    title="Review order contributions, material limits and components"
                    aria-label={`View components of ${item.part_number}`}
                    aria-expanded={inspected === item.part_number}
                    onClick={() =>
                      setInspected(inspected === item.part_number ? null : item.part_number)
                    }
                  >
                    {inspected === item.part_number ? (
                      <ChevronDown size={15} aria-hidden="true" />
                    ) : (
                      <ChevronRight size={15} aria-hidden="true" />
                    )}
                  </button>{' '}
                  <PartNumberLink partNumber={item.part_number} />
                </td>
                <td className="px-3 py-2 max-w-96 truncate" title={item.description}>
                  {item.description}
                </td>
                <td className="px-3 py-2">
                  <PartTypeBadge typeName={item.ticket_type} />
                </td>
                <td className="px-3 py-2 tabular-nums">{item.qty_required}</td>
                <td className="px-3 py-2 tabular-nums" {...quantityAttributes(item.on_hand)}>
                  {item.on_hand}
                </td>
                <td
                  className="px-3 py-2 tabular-nums"
                  {...quantityAttributes(item.net_needed, 'needed')}
                >
                  {item.net_needed}
                </td>
                <td className="px-3 py-2 tabular-nums" title={item.lead_source}>
                  {item.lead_days}
                </td>
              </tr>
            ))}
          </tbody>
          {!!filtered.length && (
            <tfoot className="border-t border-surface-3 font-medium">
              <tr>
                <th colSpan={3} scope="row" className="px-3 py-2 text-left">
                  Filtered totals
                </th>
                <td className="px-3 py-2">{totals.required}</td>
                <td className="px-3 py-2">{totals.onHand}</td>
                <td className="px-3 py-2">{totals.toMake}</td>
                <td />
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      {selectedRow && online && (
        <ReportComponents
          key={selectedRow.part_number}
          job={job}
          row={selectedRow}
          salesOrders={salesOrders}
          stale={stale}
          close={() => setInspected(null)}
        />
      )}
      {!filtered.length && (
        <p className="text-sm text-steel">
          No rows match. Preparing now retains an empty selection.
        </p>
      )}
      <div className="flex flex-wrap justify-between gap-3">
        <div className="flex gap-2 items-center">
          <button
            className={button}
            disabled={current === 0}
            onClick={() => setPage((value) => Math.max(0, value - 1))}
          >
            Previous
          </button>
          <span className="text-xs text-steel" aria-live="polite">
            Page {current + 1} of {pages}
            {filtered.length > 0 &&
              ' · Rows ' + (current * 200 + 1) + '–' + (current * 200 + shown.length)}
          </span>
          <button
            className={button}
            disabled={current + 1 >= pages}
            onClick={() => setPage((value) => value + 1)}
          >
            Next
          </button>
        </div>
      </div>
    </div>
  );
}

function PreparedReport({
  job,
  disabled,
  generate,
}: {
  job: ReportWorkResponse;
  disabled: boolean;
  generate: (accepted: boolean) => void;
}) {
  const [accepted, setAccepted] = useState(false);
  const review = job.reviewed!;
  const warning = review.warning_ids.length > 0;
  return (
    <div className="space-y-3 rounded border border-surface-3 p-4">
      <p className="text-sm text-steel">
        The reviewed rows and quantities are retained. Generation uses this preparation.
        {review.source.last_load &&
          ` Source captured ${new Date(review.source.last_load).toLocaleString()}.`}
      </p>
      {warning && (
        <label className="flex gap-3 items-start text-sm text-amber-300">
          <input
            type="checkbox"
            checked={accepted}
            onChange={(event) => setAccepted(event.target.checked)}
          />
          <span>
            The snapshot had an old or unknown capture time, or PCMRP was offline. I have reviewed
            that warning and want to generate from this preparation.
          </span>
        </label>
      )}
      <button
        className={`${button} bg-surface-2 text-lift`}
        disabled={disabled || (warning && !accepted)}
        onClick={() => generate(accepted)}
      >
        Generate original PDF
      </button>
    </div>
  );
}

function DeviceReport({
  job,
  online,
  openForPrint,
  onPrintOpened,
}: {
  job: ReportWorkResponse;
  online: boolean;
  openForPrint: boolean;
  onPrintOpened: () => void;
}) {
  const selected = useMemo(() => reportSelection(job), [job]);
  const [available, setAvailable] = useState(false);
  const [busy, setBusy] = useState(true);
  const [printOptions, setPrintOptions] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => {
    let active = true;
    void reportFileAction('status', selected)
      .then((value) => {
        if (active) setAvailable(value);
      })
      .catch(() => {
        if (active) setMessage('The saved PDF could not be checked.');
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [selected]);
  const acting = useRef(false);
  async function act(action: 'print' | 'open' | 'save') {
    if (busy || acting.current) return;
    acting.current = true;
    setBusy(true);
    setMessage('');
    if (action === 'print') setPrintOptions(true);
    try {
      if (!available) {
        setMessage('Retrieving the PDF…');
        await reportFileAction('download', selected);
        setAvailable(true);
        setMessage('');
      }
      if (action !== 'print') {
        const result = await reportFileAction(action, selected);
        setMessage(
          action === 'open'
            ? 'Opened in your PDF viewer.'
            : result
              ? 'Saved the verified original.'
              : 'Save cancelled.',
        );
      }
    } catch (error) {
      setMessage(
        typeof error === 'string'
          ? error
          : error instanceof Error
            ? error.message
            : 'The PDF could not be opened. Try again.',
      );
    } finally {
      acting.current = false;
      setBusy(false);
    }
  }
  useEffect(() => {
    if (openForPrint && !busy && online) {
      onPrintOpened();
      void act('print');
    }
  });
  return (
    <div className="space-y-3">
      <p className="text-sm text-lift">
        Production report PDF · {selected.artifact.page_count}{' '}
        {selected.artifact.page_count === 1 ? 'page' : 'pages'} ·{' '}
        {(selected.artifact.byte_length / 1024).toFixed(1)} KiB
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          className={`${button} workspace-primary`}
          disabled={busy || !online}
          onClick={() => void act('print')}
        >
          <Printer size={15} className="inline" aria-hidden="true" /> Print report
        </button>
        <button
          className={button}
          disabled={busy || (!online && !available)}
          onClick={() => void act('open')}
        >
          View PDF
        </button>
        <button
          className={button}
          disabled={busy || (!online && !available)}
          onClick={() => void act('save')}
        >
          Save PDF
        </button>
      </div>
      {message && (
        <p className="text-sm text-steel" role="status">
          {message}
        </p>
      )}
      <ReportPrinting
        key={selectionKey(selected)}
        selection={selected}
        online={online}
        originalAvailable={available}
        expanded={printOptions}
      />
    </div>
  );
}
