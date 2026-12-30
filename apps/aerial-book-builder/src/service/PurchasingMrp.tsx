import { quantityAttributes } from '../lib/quantityAttributes';
import { UserAccessContext, hasPermission, canViewPurchasing } from './userAccess';
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { flushSync } from 'react-dom';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  ArrowUpRight,
  CircleHelp,
  ClipboardList,
  Printer,
  ShoppingCart,
  Truck,
  X,
} from 'lucide-react';
import { quoteSeedFromRow, SupplierQuoteNavigation } from './supplierQuoteSeed';
import { PageHeader } from '../components/PageHeader';
import { PurchasingFind, type ShortageMatch } from './PurchasingFind';
import { DeliveryRiskReview, ReceiptFlag } from './DeliveryRiskReview';
import { PurchasingQuantityDetail } from './PurchasingQuantityDetail';
import { PurchasingSuppliers } from './PurchasingSuppliers';
import { ReplenishmentAction } from './ReplenishmentAction';
import { OrderNeed } from './ReplenishmentEvidence';
import { StartDate, StartFilter } from './StartFilter';
import { PlanReviewButton } from './PlanReviewDialog';
import { scheduleShortages } from './planStarts';
import ExcelExport from './ExcelExport';
import { planningWorkbook } from './planningExcel';
import { planningPartNumber } from './deliveryEvidence';
import { formatPurchasingQuantity as count } from './purchasingEvidence';
import { PartTypeAssignmentBadge, type PartTypeColors } from './PartTypeBadge';
import { PartNumberLink } from './PartNumberLink';
import {
  PartTypeCheckbox,
  togglePartRow,
  usePartTypeSelection,
  type PartTypeSelection,
} from './partTypeSelection';
import { prepareRowRange } from '../lib/rowSelection';
import { SelectedPartTypes } from './SelectedPartTypes';
import { StockTargetWarning } from './StockTargetWarning';
import { isAssignment, type PolicyCommands, type PolicyCommandState } from './policyCommands';
import { sameContext } from '../lib/remoteProtocol';
import type { PolicyDraft } from './PolicyEditor';
import { WorkflowPartEditor } from './WorkflowPartEditor';
import { PartTypePaletteContext, PartTypeRegistryContext } from './partTypePalette';
import { PurchasingSource } from './PurchasingSource';
import { useSourceCheck } from './sourceCheck';
import type { InventorySession } from './inventorySession';
import type { InventoryResponse, InventoryRow, PartType } from './generated/types.gen';
import type { Workflow } from './workspacePages';
import {
  reconcileBoardFilters,
  shortageDestination,
  shortageDestinationLabels,
  visibleOnBoard,
  type BoardTypeFilter,
} from './shortageRouting';
import { loadPurchasingPlan, planningBasis, type PurchasingPlan } from './purchasingPlan';
import { useCurrentShortcut } from './workspaceShortcuts';
import { WorkspaceVisitContext, useVisitScroll } from './workspaceVisit';
import './purchasingMrp.css';

const typeName = (row: InventoryRow) => row.parttype.trim() || 'Unspecified';
const rowHeight = 54;
// Both boards display the same complete service result. Retain one verified plan per sign-in session.
const completedPlans = new WeakMap<InventorySession, { key: string; plan: PurchasingPlan }>();

function planKey(basis: string, freshness: PurchasingPlan['freshness']) {
  return JSON.stringify([basis, freshness.offline, freshness.is_stale]);
}

type Applied = PolicyCommandState['lastApplied'];
type PartDetail = 'quantity' | 'suppliers';
type Board = 'mrp' | 'shortages';
type OpenDestination = (destination: Workflow, part: string) => void;
type DisplayPlan = {
  plan: PurchasingPlan;
  cutoff: string | null;
  rows: InventoryRow[];
  risks: InventoryRow[] | null;
  filter: string;
  part?: string;
  assignments: ReadonlyMap<string, string | null>;
};
const noChanges = () => () => {};
const noReceipt = () => null;

function effectiveType(row: InventoryRow, assignments: DisplayPlan['assignments']) {
  return assignments.has(row.partno) ? (assignments.get(row.partno) ?? '') : typeName(row);
}

function ShortageAction({
  row,
  definition,
  onOpen,
  disabled,
}: {
  row: InventoryRow;
  definition?: PartType;
  onOpen?: OpenDestination;
  disabled: boolean;
}) {
  const destination = shortageDestination(definition, row);
  const label = shortageDestinationLabels[destination];
  return (
    <button
      type="button"
      className="mrp-row-link"
      aria-label={`Open ${label} for ${row.partno}`}
      disabled={disabled || !onOpen}
      onClick={() => onOpen?.(destination, row.partno)}
    >
      {label} <ArrowUpRight size={14} aria-hidden="true" />
    </button>
  );
}

function useConfirmedAssignments(
  owner: string | null,
  planRevision: string | undefined,
  applied: Applied,
) {
  const [pending, setPending] = useState<{ owner: string | null; changes: NonNullable<Applied>[] }>(
    {
      owner,
      changes: [],
    },
  );
  useLayoutEffect(() => {
    setPending((previous) => {
      const changes =
        owner && planRevision && previous.owner === owner
          ? previous.changes.filter((change) => BigInt(change.revision) > BigInt(planRevision))
          : [];
      const edit = applied?.intent.edit;
      if (
        owner &&
        planRevision &&
        applied &&
        BigInt(applied.revision) > BigInt(planRevision) &&
        (edit?.kind === 'classification' || edit?.kind === 'classify-selection') &&
        !changes.some((change) => change.id === applied.id)
      )
        changes.push(applied);
      if (
        previous.owner === owner &&
        changes.length === previous.changes.length &&
        changes.at(-1) === previous.changes.at(-1)
      )
        return previous;
      return { owner, changes };
    });
  }, [owner, planRevision, applied]);
  return useMemo(() => {
    const overrides = new Map<string, string | null>();
    if (pending.owner !== owner || !planRevision) return overrides;
    for (const change of pending.changes) {
      if (BigInt(change.revision) <= BigInt(planRevision)) continue;
      const edit = change.intent.edit;
      if (edit.kind === 'classification') overrides.set(edit.part_number, edit.ticket_type);
      if (edit.kind === 'classify-selection')
        for (const part of edit.part_numbers) overrides.set(part, edit.ticket_type);
    }
    return overrides;
  }, [pending, owner, planRevision]);
}

function ShortageTable({
  selection,
  selectedParts,
  board,
  onCutoff,
  onOpenDestination,
  definitions,
  viewport,
  report,
  findTarget,
  onDetail,
  active,
  view,
  session,
  commands,
  current,
  applied,
  connected,
  palette,
  status,
  hasError,
  confirmed,
  canWrite,
  policyRevision,
}: {
  selection: PartTypeSelection;
  selectedParts: string[];
  board: Board;
  onCutoff: (cutoff: string | null) => void;
  onOpenDestination?: OpenDestination;
  definitions: ReadonlyMap<string, PartType>;
  viewport: React.RefObject<HTMLDivElement | null>;
  report: DisplayPlan;
  findTarget: ShortageMatch | null;
  onDetail: (kind: PartDetail, part: string, trigger: HTMLButtonElement) => void;
  active: boolean;
  view: InventoryResponse | null;
  session: InventorySession;
  commands: PolicyCommands | null;
  current: boolean;
  applied: Applied;
  connected: boolean;
  palette?: PartTypeColors;
  status: ReactNode;
  hasError: boolean;
  confirmed: boolean;
  canWrite: boolean;
  policyRevision: string;
}) {
  const sourceCheck = useSourceCheck(view?.context, view?.generation_id);
  const matchingCheck = view && planningBasis(view) === report.plan.basis ? sourceCheck : null;
  const [printing, setPrinting] = useState<{
    report: DisplayPlan;
    check: typeof matchingCheck;
  } | null>(null);
  const printReport = printing?.report;
  const [editor, setEditor] = useState<(PolicyDraft & { openedAfter?: string }) | null>(null);
  const access = useContext(UserAccessContext);
  const editable =
    active &&
    !!commands &&
    !!view &&
    hasPermission(view, access, 'assign_part_types') &&
    !printReport;
  const openQuote = useContext(SupplierQuoteNavigation);
  const buyer = canViewPurchasing(view, access);
  const quoteEnabled = buyer && !!openQuote && board === 'mrp' && active && !!view && !printReport;
  const selectable = editable || quoteEnabled;
  const canSelect = selectable && connected;
  const canAssign = editable && connected && canWrite;
  const submittedBulk = useRef<string | null>(null);
  const registry = useContext(PartTypeRegistryContext);
  const registered = useSyncExternalStore(
    registry?.subscribe ?? noChanges,
    registry?.getSnapshot ?? noReceipt,
  );
  const needsRegistry = selectedParts.length > 0 && canAssign;
  const actor = view?.context;
  useEffect(() => {
    if (needsRegistry && actor) registry?.observe(actor, policyRevision);
  }, [needsRegistry, actor, policyRevision, registry]);
  const currentRegistry =
    actor &&
    registered &&
    registered.role === view?.role &&
    sameContext(registered.context, actor) &&
    BigInt(registered.revision) >= BigInt(policyRevision)
      ? registered
      : null;
  useLayoutEffect(() => {
    if (applied?.id !== submittedBulk.current || applied?.intent.edit.kind !== 'classify-selection')
      return;
    submittedBulk.current = null;
    selection.remove(applied.intent.edit.part_numbers);
  }, [applied, selection]);
  const closeEditor = useCallback(() => {
    setEditor(null);
    const trigger = editor?.returnFocus;
    if (trigger?.isConnected && !trigger.matches(':disabled')) {
      trigger.focus({ preventScroll: true });
      if (document.activeElement === trigger) return;
    }
    viewport.current?.focus({ preventScroll: true });
  }, [editor, viewport]);
  useLayoutEffect(() => {
    if (!editor || !applied || editor.openedAfter === applied.id) return;
    const edit = applied.intent.edit;
    if (
      ('part_number' in edit && edit.part_number === editor.part.partno) ||
      (edit.kind === 'type-default' && edit.name === editor.part.parttype)
    ) {
      setEditor(null);
      viewport.current?.focus({ preventScroll: true });
    }
  }, [applied, editor, viewport]);
  const edit =
    editable && view
      ? (part: InventoryRow) => {
          const trigger = document.activeElement;
          setEditor({
            id: part.partno,
            part: current ? part : { partno: part.partno },
            view,
            policyRevision,
            openedAfter: applied?.id,
            returnFocus: trigger instanceof HTMLElement ? trigger : undefined,
          });
        }
      : undefined;
  useEffect(() => {
    if (!active || !current) return;
    const before = () => flushSync(() => setPrinting({ report, check: matchingCheck }));
    const after = () => setPrinting(null);
    window.addEventListener('beforeprint', before);
    window.addEventListener('afterprint', after);
    return () => {
      window.removeEventListener('beforeprint', before);
      window.removeEventListener('afterprint', after);
    };
  }, [active, current, report, matchingCheck]);
  const shown = printReport ?? report;
  const shownPart = shown.part;
  const partKey = useCallback((index: number) => shown.rows[index].partno, [shown.rows]);
  const virtualizer = useVirtualizer({
    count: shown.rows.length,
    getItemKey: partKey,
    getScrollElement: () => viewport.current,
    estimateSize: () => rowHeight,
    overscan: 8,
  });
  const windowRows = virtualizer.getVirtualItems();
  // The old first visible part remains at the same offset when the server adds or removes
  // earlier shortages. If it leaves the filter, use the nearest surviving part below it.
  const anchor = useRef<{ rows: InventoryRow[]; index: number; inset: number } | null>(null);
  const rememberPosition = () => {
    if (!viewport.current || printReport || !active) return;
    const offset = viewport.current.scrollTop;
    const item = virtualizer.getVirtualItemForOffset(offset);
    anchor.current = item
      ? { rows: shown.rows, index: item.index, inset: offset - item.start }
      : null;
  };
  useLayoutEffect(() => {
    const old = anchor.current;
    if (!old || !active || printReport || old.rows === shown.rows || !viewport.current) return;
    const positions = new Map(shown.rows.map((row, index) => [row.partno, index]));
    let index: number | undefined;
    for (let n = old.index; n < old.rows.length && index === undefined; n++)
      index = positions.get(old.rows[n].partno);
    for (let n = old.index - 1; n >= 0 && index === undefined; n--)
      index = positions.get(old.rows[n].partno);
    const offset =
      index === undefined ? 0 : (virtualizer.getOffsetForIndex(index, 'start')?.[0] ?? 0);
    viewport.current.scrollTop = offset + (index === undefined ? 0 : old.inset);
    rememberPosition();
  });
  const revealed = useRef<ShortageMatch | null>(null);
  useLayoutEffect(() => {
    if (!findTarget) {
      revealed.current = null;
      return;
    }
    if (!active || printReport || findTarget === revealed.current) return;
    const index = shown.rows.findIndex((row) => row.partno === findTarget.part);
    if (index < 0) return;
    revealed.current = findTarget;
    virtualizer.scrollToIndex(index, { align: 'center' });
  }, [findTarget, active, printReport, shown.rows, virtualizer]);
  // On Back, restore the actual viewport after the virtualizer restores its search match.
  useVisitScroll(
    viewport,
    JSON.stringify([board, report.plan.basis, report.filter]),
    active && !printReport,
  );
  const first = printReport ? 0 : (windowRows[0]?.index ?? 0);
  const end = printReport ? shown.rows.length : (windowRows.at(-1)?.index ?? -1) + 1;
  const leadingSpace = windowRows[0]?.start ?? 0;
  const trailingSpace = virtualizer.getTotalSize() - (windowRows.at(-1)?.end ?? 0);
  const showTargets = useMemo(() => shown.rows.some((row) => row.stock_targets), [shown.rows]);
  const showDestination = board === 'shortages' && !printReport;
  const columns = (showTargets ? 11 : 10) + Number(buyer && !printReport) + Number(showDestination);
  return (
    <>
      <div className="mrp-toolbar">
        <div className="mrp-summary">
          <h2>
            {count(shown.rows.length)} {shown.rows.length === 1 ? 'shortage' : 'shortages'}
          </h2>
          {(!shownPart || printReport) && <span>{shown.filter}</span>}
          {!shownPart && !printReport && <StartFilter cutoff={shown.cutoff} onChange={onCutoff} />}
          {active && !printReport && current && view && (
            <PlanReviewButton
              key={'PlanReviewButton:' + shown.plan.basis}
              view={view}
              onAccessLost={session.denyAccess}
            />
          )}
          {active && !printReport && (
            <DeliveryRiskReview
              key={'DeliveryRiskReview:' + shown.plan.basis}
              rows={shown.risks}
              disabled={!current}
              onInspect={(part, trigger) => onDetail('quantity', part, trigger)}
            />
          )}
        </div>
        {selectedParts.length > 0 && (editable || quoteEnabled) && (
          <div className="mrp-selection-actions">
            {quoteEnabled && selectedParts.length > 0 && (
              <button
                type="button"
                className="settings-button"
                disabled={!connected || !current || selectedParts.length > 25}
                title={
                  selectedParts.length > 25
                    ? 'Choose up to 25 parts per quote preparation.'
                    : undefined
                }
                onClick={() => {
                  const selected = new Set(selectedParts);
                  const [first, ...additionalParts] = report.rows
                    .filter((row) => selected.has(row.partno))
                    .map((row) => ({ ...quoteSeedFromRow(row), fromMrp: true }));
                  if (first) openQuote({ ...first, additionalParts, suggestSuppliers: true });
                }}
              >
                <ShoppingCart size={16} /> Quote selected ({selectedParts.length})
              </button>
            )}
            {quoteEnabled && selectedParts.length > 25 && (
              <span role="status">Choose up to 25 parts per quote preparation.</span>
            )}
            {quoteEnabled && !editable && selectedParts.length > 0 && (
              <button type="button" className="settings-button" onClick={selection.clear}>
                Clear selection
              </button>
            )}
            {editable && commands && view && selectedParts.length > 0 && (
              <fieldset className="mrp-edit-controls" disabled={!canAssign}>
                <PartTypePaletteContext.Provider value={currentRegistry?.types}>
                  <SelectedPartTypes
                    parts={selectedParts}
                    view={view}
                    policyRevision={currentRegistry?.revision ?? policyRevision}
                    commands={commands}
                    onClear={selection.clear}
                    onRetained={(id) => {
                      submittedBulk.current = id;
                    }}
                  />
                </PartTypePaletteContext.Provider>
                {registered?.failed && (
                  <button
                    className="mrp-retry"
                    type="button"
                    onClick={() => {
                      void registry?.read(view.context, policyRevision).catch(() => {});
                    }}
                  >
                    Retry part types
                  </button>
                )}
              </fieldset>
            )}
          </div>
        )}
      </div>
      {active && (
        <PurchasingSource
          plan={shown.plan}
          observation={printing ? printing.check : matchingCheck}
          printing={!!printing}
          confirmed={confirmed}
          hasError={hasError}
          status={status}
        />
      )}
      <div
        className="mrp-viewport"
        ref={viewport}
        tabIndex={0}
        role="region"
        aria-label="Shortage list"
        aria-busy={!current}
        onScroll={rememberPosition}
      >
        <table
          className={`workspace-data mrp-table${showTargets ? ' mrp-with-targets' : ''}${showDestination ? ' mrp-with-destination' : ''}`}
          aria-label={board === 'shortages' ? 'Production shortages' : 'Material requirements'}
          data-part-type-list
          aria-rowcount={shown.rows.length + 1}
        >
          <thead>
            <tr>
              <th scope="col">Part number</th>
              <th scope="col">Description</th>
              <th scope="col">Part type</th>
              <th
                scope="col"
                title="Open order quantities and the components needed for those orders"
              >
                Order demand
              </th>
              <th
                scope="col"
                title="Shelf minimum and components needed to restore other items to their minimum"
              >
                Shelf requirement
              </th>
              <th scope="col">Eligible stock</th>
              <th scope="col">Open PO</th>
              <th scope="col">Supply applied</th>
              <th scope="col" title="Quantity needed to cover demand and restore the shelf minimum">
                Shortage
              </th>
              {showTargets && (
                <th scope="col" title="Replenish to minimum. Maximum is the upper shelf limit.">
                  Shelf min / max
                </th>
              )}
              <th scope="col" className="mrp-order-column">
                Make or buy
              </th>
              {showDestination && (
                <th scope="col" className="mrp-destination-column">
                  Open in
                </th>
              )}
              {buyer && !printReport && (
                <th scope="col" className="mrp-supplier-column">
                  Suppliers
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {first > 0 && (
              <tr aria-hidden="true">
                <td colSpan={columns} style={{ height: leadingSpace }} />
              </tr>
            )}
            {shown.rows.slice(first, end).map((row, i) => (
              <tr
                key={row.partno}
                data-index={first + i}
                data-row-stripe={(first + i) % 2 === 0 ? 'odd' : 'even'}
                ref={printReport ? undefined : virtualizer.measureElement}
                aria-rowindex={first + i + 2}
                className="mrp-row"
                data-find-hit={(!printReport && row.partno === findTarget?.part) || undefined}
                data-row-checked={(selectable && selection.has(row.partno)) || undefined}
                onMouseDown={canSelect ? prepareRowRange : undefined}
                onClick={canSelect ? (event) => togglePartRow(event, selection) : undefined}
              >
                <th scope="row">
                  {selectable && (
                    <span className="mrp-select">
                      <PartTypeCheckbox
                        part={row.partno}
                        label={
                          quoteEnabled
                            ? `Select ${row.partno}${editable ? ' for part type change or quote' : ' for quote'}`
                            : undefined
                        }
                        selection={selection}
                        disabled={!canSelect}
                      />
                    </span>
                  )}
                  <PartNumberLink partNumber={row.partno} />
                </th>
                <td
                  className={shown.cutoff !== null ? 'mrp-ranked' : undefined}
                  title={row.descript ?? undefined}
                >
                  <span className="mrp-description">{row.descript || '—'}</span>
                  {(!printReport || shown.cutoff !== null) && <OrderNeed row={row} />}
                  {shown.cutoff !== null && <StartDate row={row} asOf={shown.plan.asOf} />}
                </td>
                <td>
                  <PartTypeAssignmentBadge
                    partNumber={row.partno}
                    typeName={
                      shown.assignments.has(row.partno)
                        ? (shown.assignments.get(row.partno) ?? 'Loading PCMRP type…')
                        : row.parttype
                    }
                    partTypes={palette}
                    disabled={!canAssign}
                    onEdit={edit ? () => edit(row) : undefined}
                  />
                </td>
                <td>{count(row.order_demand!)}</td>
                <td>{count(row.shelf_demand!)}</td>
                <td {...quantityAttributes(row.planning_eligible_on_hand)}>
                  {row.planning_eligible_on_hand != null && count(row.planning_eligible_on_hand)}
                </td>
                <td>
                  {count(row.open_purchase_supply)}
                  {!printReport && <ReceiptFlag risk={row.delivery_risk} />}
                </td>
                <td>{count(row.allocated_supply)}</td>
                <td data-short="true">
                  {count(
                    row.stock_targets?.shortage_to_minimum ?? row.to_make,
                    row.purchase_sizing?.stock_unit,
                  )}
                  {row.stock_targets && ' to min'}
                  {row.stock_targets &&
                    row.stock_targets.replenishment_quantity !==
                      row.stock_targets.shortage_to_minimum && (
                      <small>
                        Replenish{' '}
                        {count(
                          row.stock_targets.replenishment_quantity,
                          row.purchase_sizing?.stock_unit,
                        )}
                      </small>
                    )}
                </td>
                {showTargets && (
                  <td>
                    {row.stock_targets
                      ? `${count(row.stock_targets.minimum)} / ${row.stock_targets.maximum == null ? '—' : count(row.stock_targets.maximum)}`
                      : '—'}
                    <StockTargetWarning targets={row.stock_targets} />
                    {row.purchase_sizing?.above_maximum_stock != null && (
                      <small className="whitespace-normal">
                        {row.purchase_sizing.status === 'unknown_pack' && 'At least '}
                        {count(
                          row.purchase_sizing.above_maximum_stock,
                          row.purchase_sizing.stock_unit,
                        )}{' '}
                        over max
                      </small>
                    )}
                  </td>
                )}
                <td>
                  {printReport ? (
                    <ReplenishmentAction row={row} />
                  ) : (
                    <button
                      className="mrp-explain"
                      type="button"
                      aria-haspopup="dialog"
                      title="Why this quantity?"
                      disabled={!active || !current}
                      onClick={(event) => onDetail('quantity', row.partno, event.currentTarget)}
                    >
                      <span>
                        <ReplenishmentAction row={row} />
                      </span>
                      <CircleHelp aria-hidden="true" size={14} />
                      <span className="sr-only">Why this quantity for {row.partno}?</span>
                    </button>
                  )}
                </td>
                {showDestination && (
                  <td className="mrp-destination-column">
                    <ShortageAction
                      row={row}
                      definition={definitions.get(
                        effectiveType(row, shown.assignments).toUpperCase(),
                      )}
                      onOpen={onOpenDestination}
                      disabled={!active || !current}
                    />
                  </td>
                )}
                {buyer && !printReport && (
                  <td className="mrp-supplier-column">
                    <button
                      type="button"
                      className="mrp-row-link"
                      aria-label={`Suppliers for ${row.partno}`}
                      aria-haspopup="dialog"
                      disabled={!active || !current}
                      onClick={(event) => onDetail('suppliers', row.partno, event.currentTarget)}
                    >
                      <Truck size={14} aria-hidden="true" /> View
                    </button>
                  </td>
                )}
              </tr>
            ))}
            {end < shown.rows.length && (
              <tr aria-hidden="true">
                <td colSpan={columns} style={{ height: trailingSpace }} />
              </tr>
            )}
          </tbody>
        </table>
        {!shown.rows.length && (
          <p className="mrp-empty">
            {shownPart
              ? `No shortage for part ${shownPart} in this planning run.`
              : shown.cutoff
                ? 'No shortages through this start date. Restore the full list for later starts.'
                : shown.filter === 'All part types'
                  ? 'No shortages for this planning run.'
                  : 'No shortages for the selected part types.'}
            {!printReport && !shown.cutoff && !!shown.risks?.length && (
              <> Quantities are covered. Open Delivery risks to check the receipt dates.</>
            )}
            {shownPart && !printReport && (
              <button
                type="button"
                className="mrp-retry"
                disabled={!current}
                onClick={(event) => onDetail('quantity', shownPart, event.currentTarget)}
              >
                View quantity details
              </button>
            )}
          </p>
        )}
      </div>
      {editor && editable && view && commands && (
        <WorkflowPartEditor
          key={editor.id}
          draft={editor}
          session={session}
          commands={commands}
          workspaceRecovery
          onClose={closeEditor}
        />
      )}
    </>
  );
}

export default function PurchasingMrp({
  active,
  session,
  commands,
  variant = 'mrp',
  partRequest,
  onClearPartRequest,
  onOpenDestination,
}: {
  active: boolean;
  session: InventorySession;
  commands: PolicyCommands | null;
  variant?: Board;
  partRequest?: { part: string; request: number };
  onClearPartRequest: () => void;
  onOpenDestination?: OpenDestination;
}) {
  const commandState = useSyncExternalStore(
    commands?.subscribe ?? noChanges,
    commands?.getSnapshot ?? noReceipt,
  );
  const receipt = commandState?.lastApplied;
  const key = useSyncExternalStore(session.subscribe, () => {
    const { blocked, online, view, lastRead } = session.getSnapshot();
    if (blocked) return 'blocked';
    if (lastRead === 'busy') return 'busy';
    if (!online && lastRead !== 'pending') return 'offline';
    if (!view) return '';
    return planKey(planningBasis(view), view.freshness);
  });
  const { view } = session.getSnapshot();
  const access = useContext(UserAccessContext);
  const buyer = canViewPurchasing(view, access);
  const quote = useContext(SupplierQuoteNavigation);
  const owner = view && JSON.stringify([view.context, view.role]);
  const applied =
    view && receipt && sameContext(receipt.intent.expected_context, view.context) ? receipt : null;
  const minimumRevision =
    applied && view && BigInt(applied.revision) > BigInt(view.policy_revision)
      ? applied.revision
      : view?.policy_revision;
  const available = !!key && key !== 'blocked' && key !== 'offline' && key !== 'busy';
  const awaitingConfirmation =
    !!view &&
    !!commandState?.pending.some((command) =>
      sameContext(command.body.expected_context, view.context),
    );
  // The provider only supplies types for the current Inventory role and policy revision.
  const palette = useContext(PartTypePaletteContext);
  const registry = useContext(PartTypeRegistryContext);
  const registryState = useSyncExternalStore(
    registry?.subscribe ?? noChanges,
    registry?.getSnapshot ?? noReceipt,
  );
  const viewport = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<BoardTypeFilter[]>([]);
  const filters = useMemo(() => selected.map(({ name }) => name), [selected]);
  const boardJump = useContext(WorkspaceVisitContext)?.board;
  const [usedBoard, setUsedBoard] = useState<number>();
  if (active && boardJump?.page === variant && boardJump.request !== usedBoard) {
    setUsedBoard(boardJump.request);
    setSelected(boardJump.types.map((name) => ({ name, fromShortcut: true })));
  }
  useCurrentShortcut(active, {
    page: variant,
    types: !partRequest?.part && filters.length ? filters : undefined,
  });
  const [cutoff, setCutoff] = useState<string | null>(null);
  const [findTarget, setFindTarget] = useState<ShortageMatch | null>(null);
  const [explanation, setExplanation] = useState<{
    kind: PartDetail;
    owner: string | null;
    part: string;
    trigger: HTMLButtonElement | null;
    exact: boolean;
  } | null>(null);
  const closeDetail = () => {
    setExplanation(null);
    if (explanation?.trigger?.isConnected && !explanation.trigger.disabled)
      explanation.trigger.focus({ preventScroll: true });
    else viewport.current?.focus({ preventScroll: true });
  };
  useEffect(() => {
    if (!active || key === 'blocked' || explanation?.owner !== owner) setExplanation(null);
  }, [active, key, owner, explanation?.owner]);
  const [retry, setRetry] = useState(0);
  // Classifications change the planner's snapshot as well as its revision. The receipt
  // supplies the new label immediately. Inventory supplies the new snapshot for one
  // coherent read of all shortages after the write.
  const waitingForInventory = !!view && minimumRevision !== view.policy_revision;
  const requestKey = JSON.stringify([key, retry]);
  const [result, setResult] = useState<{
    key: string;
    owner: string;
    plan?: PurchasingPlan;
    error?: string;
  } | null>(null);
  const complete = !waitingForInventory && result?.key === requestKey;
  useEffect(() => {
    const { view, online, blocked } = session.getSnapshot();
    if (!online || blocked || !view) {
      completedPlans.delete(session);
      return;
    }
    if (!active || complete || waitingForInventory || !owner || key === 'busy') return;
    const controller = new AbortController();
    const cached = completedPlans.get(session);
    const read =
      cached?.key === key
        ? Promise.resolve(cached.plan)
        : loadPurchasingPlan(
            view.context,
            view.role,
            controller.signal,
            session.denyAccess,
            minimumRevision,
          );
    const basis = planningBasis(view);
    void read
      .then(async (plan) => {
        const latest = session.getSnapshot().view;
        if (controller.signal.aborted || !latest || planningBasis(latest) !== basis) return;
        if (plan.basis !== basis) {
          // A restarted read may have caught a publication ahead of Inventory.
          // Reuse its pages only after Inventory confirms that exact planning identity.
          completedPlans.set(session, { key: planKey(plan.basis, plan.freshness), plan });
          await session.refreshForPlanning();
          const refreshed = session.getSnapshot().view;
          if (refreshed && planningBasis(refreshed) === basis)
            throw new Error(
              'Inventory and the purchasing plan differ. Retry for the latest complete run.',
            );
          return;
        }
        completedPlans.set(session, { key, plan });
        setResult({ key: requestKey, owner, plan });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          setResult({
            key: requestKey,
            owner,
            error:
              error instanceof Error ? error.message : 'The purchasing plan could not be loaded.',
          });
      });
    return () => controller.abort();
  }, [active, complete, waitingForInventory, key, requestKey, owner, minimumRevision, session]);
  // Publish rows and their exact visibility settings together. A failed replacement
  // must leave the previous report, filter choices and type colors intact.
  const [board, setBoard] = useState<{
    owner: string;
    plan: PurchasingPlan;
    types: readonly PartType[];
  } | null>(null);
  const matching =
    available &&
    complete &&
    view &&
    result.owner === owner &&
    result.plan?.basis === planningBasis(view)
      ? result.plan
      : undefined;
  if (owner && matching && palette && (board?.plan !== matching || board.types !== palette)) {
    setBoard({ owner, plan: matching, types: palette });
    setSelected((current) => reconcileBoardFilters(current, palette, variant));
  } else if (board && (key === 'blocked' || board.owner !== owner)) setBoard(null);
  const plan = board?.plan;
  const displayPalette = board?.types;
  const ready = !!matching && plan === matching && !!palette && palette === displayPalette;
  const current = ready && !awaitingConfirmation;
  const definitions = useMemo(
    () => new Map(displayPalette?.map((type) => [type.name.trim().toUpperCase(), type])),
    [displayPalette],
  );
  // Keep consecutive part-type edits available during their own recalculation.
  const assigning =
    !!plan &&
    !!applied &&
    isAssignment(applied.intent.edit) &&
    applied.revision === minimumRevision &&
    BigInt(applied.revision) > BigInt(plan.revision) &&
    view?.generation_id === plan.generation &&
    view.result.planning.as_of_date === plan.asOf;
  const part = partRequest?.part;
  const assignments = useConfirmedAssignments(owner, plan?.revision, applied);
  const isVisible = useCallback(
    (name: string) => visibleOnBoard(definitions.get(name.trim().toUpperCase()), variant),
    [definitions, variant],
  );
  const rowType = useCallback(
    (row: InventoryRow) => {
      const name = effectiveType(row, assignments);
      return definitions.get(name.toUpperCase())?.name ?? name;
    },
    [assignments, definitions],
  );
  const types = useMemo(() => {
    const names = new Set(displayPalette?.map((type) => type.name));
    for (const row of plan?.rows ?? []) {
      const name = rowType(row);
      if (name) names.add(name);
    }
    return [...names].filter(isVisible).sort((a, b) => a.localeCompare(b));
  }, [displayPalette, plan, rowType, isVisible]);
  const removed = filters.filter((name) => !types.includes(name));
  const report = useMemo(() => {
    if (!plan || !displayPalette) return;
    const visible = plan.rows.filter((row) => {
      if (part) return planningPartNumber(row.partno) === part;
      const name = rowType(row);
      return isVisible(name) && (!filters.length || filters.includes(name));
    });
    const through = part ? null : cutoff;
    const scope = part ? `Part ${part}` : filters.length ? filters.join(', ') : 'All part types';
    return {
      plan,
      cutoff: through,
      assignments,
      part,
      rows: scheduleShortages(
        visible.filter((row) => row.to_make > 0),
        through,
      ),
      risks: plan.deliveryAvailable ? visible.filter((row) => row.delivery_risk) : null,
      filter:
        through === null
          ? scope
          : `${scope} · Latest start${through ? ' through ' + through : ''} · Calendar days rounded up · Undated work stays visible · Delivery risks keep all dates`,
    };
  }, [plan, displayPalette, assignments, filters, rowType, isVisible, part, cutoff]);
  const partOrder = useMemo(() => report?.rows.map((row) => row.partno) ?? [], [report?.rows]);
  const selectable =
    (commands && hasPermission(view, access, 'assign_part_types')) ||
    (buyer && quote && variant === 'mrp');
  const selection = usePartTypeSelection(
    active && selectable && view && report
      ? JSON.stringify([variant, view.context, view.role, view.generation_id, report.filter])
      : null,
    partOrder,
  );
  const listed = useMemo(() => new Set(partOrder), [partOrder]);
  const selectedParts = selection.parts.filter((number) => listed.has(number));
  const explainedPart = planningPartNumber(explanation?.part);
  const explainedRow = explainedPart
    ? report?.plan.rows.find((row) => planningPartNumber(row.partno) === explainedPart)
    : undefined;
  const settingsUnavailable =
    !palette && registryState?.failed && view && sameContext(registryState.context, view.context);
  const error =
    key === 'blocked'
      ? 'Access to the shared purchasing plan is unavailable.'
      : key === 'offline'
        ? plan
          ? 'Service disconnected. Showing a local copy of the previous plan.'
          : 'Reconnect to the shared service to view the purchasing plan.'
        : (complete && result.error) ||
          (settingsUnavailable && 'Could not load the part type settings for this screen.');
  const retryAction = key !== 'blocked' && (
    <button
      className="mrp-retry"
      onClick={() => {
        completedPlans.delete(session);
        setRetry(retry + 1);
        void session.refresh();
        if (settingsUnavailable && view)
          void registry?.read(view.context, view.policy_revision).catch(() => {});
      }}
    >
      Retry
    </button>
  );
  const confirmed =
    !!applied &&
    commandState?.outcome === 'applied' &&
    commandState.confirmedCommandId === applied.id;
  const planStatus = error ? (
    <>
      {error} {key !== 'offline' && 'Showing the previous plan.'} {retryAction}
    </>
  ) : key === 'busy' ? (
    <span>
      The shared service is busy. Showing the previous plan until quantities are verified.
    </span>
  ) : !current ? (
    <span>
      {awaitingConfirmation ? 'Saving change.' : 'Updating requirements.'} Showing quantities and
      recommendations from the previous plan.
    </span>
  ) : null;
  return (
    <>
      <PageHeader
        icon={variant === 'shortages' ? ClipboardList : ShoppingCart}
        title={variant === 'shortages' ? 'Shortages' : 'Purchasing MRP'}
        actions={
          <>
            <PurchasingFind
              boardName={variant === 'shortages' ? 'Shortages' : 'Purchasing'}
              key={key === 'blocked' ? 'blocked' : 'browse'}
              active={active}
              rows={report?.rows}
              unavailable={!!error}
              assignments={assignments}
              onMatch={setFindTarget}
              onOpenExact={
                current
                  ? (kind, part, trigger) =>
                      setExplanation({ kind, owner, part, trigger, exact: true })
                  : undefined
              }
            />
            {active && (
              <ExcelExport
                title="Save all rows in this filtered plan"
                source={report}
                disabled={!current || !report}
                quickDisabled={!report?.rows.length}
                scope="Current plan results"
                alternatives={
                  report
                    ? [
                        ...(selectedParts.length
                          ? [
                              {
                                label:
                                  'Checked parts (' + selectedParts.length.toLocaleString() + ')',
                                load: () =>
                                  planningWorkbook(
                                    variant,
                                    {
                                      ...report,
                                      rows: report.rows.filter((row) => selection.has(row.partno)),
                                      filter: report.filter + ' · Checked parts',
                                    },
                                    rowType,
                                  ),
                              },
                            ]
                          : []),
                        ...(filters.length || part || cutoff
                          ? [
                              {
                                label: 'All shortages on this board',
                                hint: 'Keeps the board’s part type settings. Ignores your search, part type and date filters.',
                                load: () =>
                                  planningWorkbook(
                                    variant,
                                    {
                                      ...report,
                                      rows: scheduleShortages(
                                        report.plan.rows.filter(
                                          (row) => row.to_make > 0 && isVisible(rowType(row)),
                                        ),
                                        cutoff === null ? null : '',
                                      ),
                                      filter: 'All shortages visible on this board',
                                    },
                                    rowType,
                                  ),
                              },
                            ]
                          : []),
                      ]
                    : []
                }
                workbook={() => planningWorkbook(variant, report!, rowType)}
              />
            )}
            <button
              className="workspace-primary mrp-print"
              disabled={!current}
              onClick={() => window.print()}
            >
              <Printer size={16} aria-hidden="true" /> Print
            </button>
          </>
        }
      />
      {error && !report && (
        <div className="mrp-empty" role="alert">
          {error} {retryAction}
        </div>
      )}
      {!report && !error && (
        <p className="mrp-empty" role="status">
          Loading material requirements…
        </p>
      )}
      {report && (
        <>
          {part ? (
            <fieldset className="mrp-filters">
              <legend>Part number</legend>
              <button
                type="button"
                aria-label={`Clear part filter for ${part}`}
                title="Clear part filter"
                onClick={onClearPartRequest}
              >
                {part} <X size={14} className="inline" aria-hidden="true" />
              </button>
            </fieldset>
          ) : (
            <fieldset className="mrp-filters">
              <legend>Part types</legend>
              {removed.length > 0 && displayPalette && (
                <span role="status">
                  Unavailable part types · {removed.join(', ')}. Choose All part types to clear.
                </span>
              )}
              <button type="button" aria-pressed={!filters.length} onClick={() => setSelected([])}>
                All part types
              </button>
              {types.map((name) => (
                <button
                  key={name}
                  type="button"
                  aria-pressed={filters.includes(name)}
                  onClick={() =>
                    setSelected(
                      filters.includes(name)
                        ? selected.filter((item) => item.name !== name)
                        : [...selected, { name }],
                    )
                  }
                >
                  {name}
                </button>
              ))}
            </fieldset>
          )}
          <ShortageTable
            selection={selection}
            selectedParts={selectedParts}
            key={JSON.stringify([owner, part, filters])}
            board={variant}
            onCutoff={setCutoff}
            onOpenDestination={onOpenDestination}
            definitions={definitions}
            viewport={viewport}
            report={report}
            findTarget={findTarget}
            onDetail={(kind, target, trigger) =>
              setExplanation({ kind, owner, part: target, trigger, exact: !!part })
            }
            active={active}
            view={session.getSnapshot().view}
            session={session}
            commands={commands}
            current={current}
            applied={applied}
            connected={available && !error && (ready || assigning)}
            palette={displayPalette}
            status={planStatus}
            hasError={!!error}
            confirmed={confirmed}
            canWrite={
              !!commandState &&
              !commandState.busy &&
              !commandState.pending.length &&
              !commandState.storageError
            }
            policyRevision={minimumRevision!}
          />
          {explanation?.kind === 'quantity' && explanation.owner === owner && active && view && (
            <PurchasingQuantityDetail
              buyer={buyer}
              part={explanation.part}
              row={explainedRow}
              exact={explanation.exact}
              basis={report.plan.basis}
              view={view}
              current={current}
              connected={available}
              refresh={session.refresh}
              onAccessLost={session.denyAccess}
              onClose={closeDetail}
            />
          )}
          {buyer &&
            explanation?.kind === 'suppliers' &&
            explanation.owner === owner &&
            active &&
            view && (
              <PurchasingSuppliers
                part={explanation.part}
                row={explainedRow}
                view={view}
                current={current}
                onAccessLost={session.denyAccess}
                onClose={closeDetail}
              />
            )}
        </>
      )}
    </>
  );
}
