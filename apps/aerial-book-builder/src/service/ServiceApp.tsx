import { PageBackContext, type PageBack } from './documentFiling/workspaceBack';
import { isBomEditorPage, isSystemPage, workflowLabels } from './workspacePages';
import { WorkspacePanel } from './WorkspacePanel';
import { companyScreens } from './companyScreens';
import {
  CompanyNavigation,
  canFollow,
  destinationProps,
  type CompanyLink,
  type CompanyTarget,
} from './companyLinks';
import type { ProcedureLink, RefillLink } from './leanHooks';
import { useBomOwner } from './useBomOwner';
import { workflowScreen } from './workflowScreen';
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
import { useVirtualizer } from '@tanstack/react-virtual';
import { Clock3, Package, RefreshCw, Tags } from 'lucide-react';
import type { DrawingLocation } from './DrawingLibrary';
import type { BomNavigation } from './EngineeringBomEditor';
import { WorkspaceNavigation, type Workflow } from './WorkspaceNavigation';
import { useNavigationPreference } from './navigationPreference';
import { InterfaceLanguageFrame } from './interfaceLanguage/InterfaceLanguageFrame';
import { useUiText } from './interfaceLanguage';
import { InventoryPartNavigation } from './partNavigation';
import { OrderNavigation, type OrderLink } from './purchaseNavigation';
import { SupplierQuoteNavigation, type SupplierQuoteSeed } from './supplierQuoteSeed';
import { WorkspaceVisitContext, type WorkspaceVisit } from './workspaceVisit';
import {
  ShortcutContext,
  shortcutKey,
  systemAccessFor,
  allowedShortcut,
  type Shortcut,
} from './workspaceShortcuts';
import type { RecordMatch } from './workspaceFinder';
import { canFindTask, type WorkspaceTask } from './workspaceTasks';
import './workspace.css';
import './workspaceSidebar.css';
import './inventoryWorkspace.css';
import './productionWorkspace.css';
import { PartTypePalette } from './PartTypePaletteProvider';
import LiveSourceStatus from './LiveSourceStatus';
import { useSourceCheck } from './sourceCheck';

import { UserAccessContext, canPreparePurchases, hasPermission } from './userAccess';
import { PageHeader } from '../components/PageHeader';
import { WorkspaceStatus } from './WorkspaceStatus';
import { InventoryFilters } from '../components/InventoryFilters';
import { InventoryTable } from '../components/InventoryTable';
import ExcelExport from './ExcelExport';
import { inventoryScopes, inventoryWorkbook } from './inventoryExcel';
import { CopyableText } from '../components/CopyableText';
import { PartNumberLink } from './PartNumberLink';
import { useTableKeyNav } from '../hooks/useTableKeyNav';
import { useDiffHighlight } from '../hooks/useDiffHighlight';
import {
  COLUMNS,
  INV_DIFF_FIELDS,
  ROW_HEIGHT,
  type InventoryPart,
  type ColumnFilter,
  type SortField,
} from '../pages/inventoryTypes';
import { validIndividualPart } from './individualIdentity';
import { InventorySession, sameInventoryList, type InventoryRangePoint } from './inventorySession';
import InventoryAdvancedSearch from './InventoryAdvancedSearch';
import { listInventoryFilterValues } from './client';
import type { InventoryQuery, InventoryResponse } from './generated/types.gen';
import { sameContext } from '../lib/remoteProtocol';
import { ServicePartDetail, type PartDetailTab } from './ServicePartDetail';
import { SelectedPartTypes } from './SelectedPartTypes';
import { PolicyCommands } from './policyCommands';
import { PolicyEditor, PolicyRecovery, type PolicyDraft } from './PolicyEditor';
import { ServiceSettings, type SettingsSection } from './ServiceSettings';
import { SuggestionBox } from './SuggestionBox';
import { EmployeeAccount } from './EmployeeAccount';
import { sidecarCall } from '../hooks/useSidecar';
import { SessionWork, SessionWorkContext, type WorkArea } from './sessionWork';
import { PolicyWork } from './SessionSummary';
import { OperatorReview } from './OperatorReview';
import { ActionMode } from './actionScope';
import { DesktopVersion } from './DesktopVersion';
import { LaunchSupport } from './LaunchSupport';
import { GuideDialog, HelpLauncher } from './guides/HelpLauncher';
import { GuideModeContext } from './guides/guideMode';
import { RecoveryHelp } from './guides/PageHelp';

type InventoryLocation = {
  query: InventoryQuery;
  selected: string | null;
  checked: ReadonlySet<string>;
  checkScope: string | undefined;
  scrollTop: number;
  scrollLeft: number;
  usageOpen: boolean;
  detailTab: PartDetailTab;
  detailScroll: number;
};
type InventoryNavigation = {
  capture: () => InventoryLocation;
  restore: (location: InventoryLocation) => void;
  showPart: (partNumber: string, inCurrentList: boolean) => void;
};
type WorkspaceLocation =
  | { tab: 'bom-editor' | 'bom-bulk'; restore?: () => void }
  | { tab: 'inventory'; location: InventoryLocation }
  | { tab: 'settings'; section: SettingsSection }
  | { tab: 'drawings'; request: number; bookmark?: DrawingLocation }
  | { tab: Exclude<Workflow, 'inventory' | 'settings' | 'drawings' | 'bom-editor' | 'bom-bulk'> };
type LinkFocus = { node: WeakRef<HTMLButtonElement>; label: string };
type InventoryCheckAnchor = InventoryRangePoint & { checked: boolean };

const headers = { 'X-PCMRP-Contract': 'companion-v1' } as const;
const emptyTypes: [] = [];
const noEdit = () => {};
const EngineeringBomEditor = workflowScreen(() => import('./EngineeringBomEditor'), 'BOM Editor');
const EngineeringParts = workflowScreen(() => import('./EngineeringParts'), 'Parts');
const EngineeringBomReviewQueue = workflowScreen(
  () => import('./EngineeringBomReviewQueue'),
  'ECNs',
);
const DrawingLibrary = workflowScreen(() => import('./DrawingLibrary'), 'drawings');
const VaultBrowser = workflowScreen(() => import('./VaultBrowser'), 'Vault');
const ReportWorkflow = workflowScreen(() => import('./ReportWorkflow'), 'Production Reports');
const ProductionBooks = workflowScreen(() => import('./ProductionBooks'), 'Production Books');
const IndividualWorkOrders = workflowScreen(() => import('./IndividualWorkOrders'), 'Work Orders');
const PurchasingMrp = workflowScreen(
  () => import('./PurchasingMrp'),
  ({ variant }) => (variant === 'shortages' ? 'Shortages' : 'Purchasing MRP'),
);
const SupplierQuotes = workflowScreen(() => import('./SupplierQuotes'), 'Supplier Quotes');
const PurchaseOrders = workflowScreen(() => import('./PurchaseOrders'), 'Purchase orders');
const screenCode: Partial<Record<Workflow, { preload: () => Promise<unknown> }>> = {
  'bom-editor': EngineeringBomEditor,
  'bom-bulk': EngineeringBomEditor,
  parts: EngineeringParts,
  ecns: EngineeringBomReviewQueue,
  drawings: DrawingLibrary,
  vault: VaultBrowser,
  reports: ReportWorkflow,
  books: ProductionBooks,
  'work-orders': IndividualWorkOrders,
  mrp: PurchasingMrp,
  shortages: PurchasingMrp,
  quotes: SupplierQuotes,
  'purchase-orders': PurchaseOrders,
  ...companyScreens,
};
function prepareScreen(page: Workflow) {
  void screenCode[page]?.preload();
}
const partLabel = (part: InventoryPart) => (
  <CopyableText text={part.partno}>
    <PartNumberLink partNumber={part.partno} />
  </CopyableText>
);
const TimingPanel =
  import.meta.env.VITE_SERVICE_ACCEPTANCE === 'true'
    ? lazy(() => import('./InventoryTimingPanel'))
    : null;

export default function ServiceApp({
  instanceId,
  practice = false,
  detachedPreview = false,
  desktopVersion,
}: {
  instanceId: string | null;
  practice?: boolean;
  detachedPreview?: boolean;
  desktopVersion?: string;
}) {
  const [identityEpoch, setIdentityEpoch] = useState(0);
  return (
    <main className="companion-workspace h-screen flex flex-col text-lift overflow-hidden">
      {practice && (
        <div className="px-4 py-1 bg-amber-100 text-amber-950 font-semibold">
          {detachedPreview
            ? 'Local preview · Changes stay in a separate copy of UTEM-Practice on this laptop.'
            : 'Changes in this window apply to UTEM-Practice on this laptop.'}
        </div>
      )}
      {instanceId ? (
        <EnrolledService
          key={instanceId + '/' + identityEpoch}
          instanceId={instanceId}
          practice={practice}
          detachedPreview={detachedPreview}
          desktopVersion={desktopVersion}
          onIdentityChanged={() => setIdentityEpoch((epoch) => epoch + 1)}
        />
      ) : (
        <section className="p-8" role="alert">
          <h1 className="text-xl font-semibold">Service setup is incomplete</h1>
          {desktopVersion && <DesktopVersion version={desktopVersion} preview={detachedPreview} />}
          <LaunchSupport cause={practice ? 'practice' : 'setup'} />
          <HelpLauncher placement="sidebar" className="settings-button mt-4" />
          <GuideDialog current="basics" />
        </section>
      )}
    </main>
  );
}

function EnrolledService({
  instanceId,
  practice,
  detachedPreview,
  desktopVersion,
  onIdentityChanged,
}: {
  instanceId: string;
  practice: boolean;
  detachedPreview: boolean;
  desktopVersion?: string;
  onIdentityChanged: () => void;
}) {
  const inventoryNavigation = useRef<InventoryNavigation>(null);
  const accountDialog = useRef<{ open: () => void }>(null);
  const suggestionButton = useRef<HTMLButtonElement>(null);
  const bomNavigation = useRef<BomNavigation>(null);
  const drawingNavigation = useRef<() => DrawingLocation>(null);
  const [drawingSearch, setDrawingSearch] = useState<{
    partNumber: string;
    published?: boolean;
    request: number;
    bookmark?: DrawingLocation;
  }>({ partNumber: '', request: 0 });
  const [inventory] = useState(() => new InventorySession(instanceId));
  useEffect(() => inventory.start(), [inventory]);
  const actorSid = useSyncExternalStore(inventory.subscribe, inventory.getActorSid);
  const access = useSyncExternalStore(
    inventory.subscribe,
    () => inventory.getSnapshot().access ?? null,
  );
  const accessBlocked = useSyncExternalStore(
    inventory.subscribe,
    () => inventory.getSnapshot().blocked,
  );
  const connecting = useSyncExternalStore(
    inventory.subscribe,
    () => inventory.getSnapshot().lastRead === 'pending',
  );
  const enabledSystems = useMemo(
    () => (actorSid && !accessBlocked ? systemAccessFor(access) : []),
    [accessBlocked, actorSid, access],
  );
  const preparePurchases = useSyncExternalStore(inventory.subscribe, () =>
    canPreparePurchases(inventory.getSource(), inventory.getSnapshot().access),
  );
  const [commands] = useState(() => {
    try {
      return new PolicyCommands(instanceId, window.localStorage, inventory);
    } catch {
      return null;
    }
  });
  useEffect(() => commands?.start(), [commands]);
  const firstTab = practice && !detachedPreview ? 'bom-editor' : 'inventory';
  const actionMode = detachedPreview ? 'detached' : practice ? 'practice' : 'service';
  const [tab, setTab] = useState<Workflow>(firstTab);
  const [opened, setOpened] = useState<ReadonlySet<Workflow>>(() => new Set([firstTab]));
  const history = useRef<
    { location: WorkspaceLocation; visit: WorkspaceVisit; focus?: LinkFocus }[]
  >([]);
  const returnFocus = useRef<LinkFocus>(undefined);
  const [visit, setVisit] = useState<WorkspaceVisit>({});
  const currentTab = useRef<Workflow>(firstTab);
  const activePanel = useRef<HTMLDivElement>(null);
  const taskFocus = useRef<Workflow | null>(null);
  const workLink = useRef<CompanyLink | undefined>(undefined);
  const shortcut = useRef<Shortcut | null>(null);
  const shortageRequest = useRef(0);
  const [canGoBack, setCanGoBack] = useState(false);
  const [pageBack, registerBack] = useState<PageBack | null>(null);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('types');
  const profile = actorSid && !accessBlocked ? instanceId + '/' + actorSid : undefined;
  const sessionWork = useMemo(
    () => (profile && !practice ? new SessionWork() : null),
    [profile, practice],
  );
  const workspaceMode = detachedPreview ? 'preview' : practice ? 'practice' : 'service';
  const navigation = useNavigationPreference(
    profile,
    workspaceMode,
    connecting && !accessBlocked,
    access,
  );
  const [suggestionRevision, setSuggestionRevision] = useState(0);
  const [bomApprovalEpoch, setBomApprovalEpoch] = useState(0);
  const refreshBomAfterApproval = useCallback(() => setBomApprovalEpoch((n) => n + 1), []);
  const [policyDraft, setPolicyDraft] = useState<PolicyDraft | null>(null);
  function capture(part?: string, fromRowAction = false, origin?: CompanyTarget) {
    if (inventory.getSnapshot().blocked) return;
    const current = currentTab.current;
    let location: WorkspaceLocation;
    if (current === 'inventory') {
      const point = inventoryNavigation.current?.capture();
      if (!point) return;
      location = { tab: current, location: point };
    } else if (current === 'settings') location = { tab: current, section: settingsSection };
    else if (current === 'drawings')
      location = {
        tab: current,
        request: drawingSearch.request,
        bookmark: drawingNavigation.current?.(),
      };
    else if (isBomEditorPage(current))
      location = { tab: current, restore: bomNavigation.current?.capture() };
    else location = { tab: current };
    const focusedElement = document.activeElement;
    const label =
      fromRowAction && focusedElement instanceof HTMLButtonElement
        ? focusedElement.getAttribute('aria-label')
        : part && `Find ${part} in Inventory`;
    const focus =
      label &&
      focusedElement instanceof HTMLButtonElement &&
      focusedElement.getAttribute('aria-label') === label
        ? { node: new WeakRef(focusedElement), label }
        : undefined;
    const bookmark =
      origin?.page === current
        ? { ...visit, company: { target: origin, from: visit.company?.from } }
        : visit;
    history.current.push({ location, visit: bookmark, focus });
    if (history.current.length > 64) history.current.shift();
    setCanGoBack(true);
  }
  function availablePage(page: Workflow) {
    const state = inventory.getSnapshot();
    return (
      !isSystemPage(page) ||
      (!state.blocked && !!inventory.getActorSid() && allowedShortcut({ page }, state.access))
    );
  }
  function showWorkflow(id: Workflow, nextVisit: WorkspaceVisit = {}) {
    if (!availablePage(id)) return;
    prepareScreen(id);
    currentTab.current = id;
    workLink.current = nextVisit.company;
    setVisit(nextVisit);
    setOpened((previous) => (previous.has(id) ? previous : new Set([...previous, id])));
    setTab(id);
  }
  function openCompany(target: CompanyTarget, origin?: CompanyTarget) {
    const state = inventory.getSnapshot();
    const current = currentTab.current;
    const link: CompanyLink = { target, from: isSystemPage(current) ? current : undefined };
    if (
      current !== tab ||
      !state.online ||
      state.blocked ||
      !canFollow(link, systemAccessFor(state.access))
    )
      return;
    capture(undefined, true, origin);
    showWorkflow(target.page, { company: link });
  }
  function openProcedure(link: ProcedureLink) {
    openCompany({ page: 'procedures', ...link });
  }
  function reviewSupply(link: RefillLink) {
    if (currentTab.current !== 'kanban' || !availablePage('kanban')) return;
    if (link.kind === 'buy') openOrder({ partNumber: link.partNumber });
    else if (link.kind === 'make') openShortageDestination('work-orders', link.partNumber);
    else openInventoryPart(link.partNumber, true);
  }
  function openWorkflow(id: Workflow) {
    if (id === currentTab.current || !availablePage(id)) return;
    capture();
    showWorkflow(id);
  }
  function returnToWork(area: WorkArea) {
    if (inventory.getSnapshot().blocked) return;
    if (area === 'suggestion') {
      suggestionButton.current?.click();
      return;
    }
    if (
      area === 'types' ||
      area === 'printing' ||
      area === 'users' ||
      area === 'suggestions' ||
      area === 'systems' ||
      area === 'tags' ||
      area === 'document-types' ||
      area === 'workstations' ||
      area === 'navigation'
    ) {
      setSettingsSection(area);
      openWorkflow('settings');
      return;
    }
    // Return to the authorized visit that owns the draft. A plain menu visit
    // would replace a part-scoped review with a new, unfiltered workspace.
    if (isSystemPage(area) && currentTab.current !== area && availablePage(area)) {
      const prior = [...history.current].reverse().find((entry) => entry.location.tab === area);
      const link = prior?.visit.company;
      if (
        link?.target.page === area &&
        canFollow(link, systemAccessFor(inventory.getSnapshot().access))
      ) {
        capture();
        showWorkflow(area, { company: link });
        return;
      }
    }
    openWorkflow(area);
  }
  function openInventoryPart(number: string, fromRowAction = false) {
    const part = number.trim().toUpperCase();
    const navigation = inventoryNavigation.current;
    if (!validIndividualPart(part) || !navigation || inventory.getSnapshot().blocked) return;
    const { query, selected } = navigation.capture();
    const filter = query.column_filters?.partno;
    const inCurrentList =
      currentTab.current === 'inventory' &&
      !!inventory.getSnapshot().view?.result.items.some((row) => row.partno === part);
    if (
      currentTab.current === 'inventory' &&
      selected === part &&
      (inCurrentList ||
        (filter?.type === 'set' && filter.values.length === 1 && filter.values[0] === part))
    )
      return;
    capture(number, fromRowAction);
    setPolicyDraft(null);
    showWorkflow('inventory');
    navigation.showPart(part, inCurrentList);
  }
  function goBack() {
    if (inventory.getSnapshot().blocked) return;
    if (pageBack?.page === currentTab.current) return pageBack.run();
    if (
      bomNavigation.current?.isSaving() &&
      (isBomEditorPage(currentTab.current) || isBomEditorPage(history.current.at(-1)?.location.tab))
    )
      return;
    const entry = history.current.pop();
    if (!entry) return;
    returnFocus.current = entry.focus;
    const previous = entry.location;
    setCanGoBack(history.current.length > 0);
    if (previous.tab === 'inventory') {
      setPolicyDraft(null);
      inventoryNavigation.current?.restore(previous.location);
    } else if (previous.tab === 'settings') setSettingsSection(previous.section);
    else if (
      previous.tab === 'drawings' &&
      previous.bookmark &&
      previous.request !== drawingSearch.request
    ) {
      const bookmark = previous.bookmark;
      setDrawingSearch({
        partNumber: bookmark.query,
        request: drawingSearch.request + 1,
        bookmark,
      });
    }
    if ('restore' in previous) previous.restore?.();
    showWorkflow(previous.tab, {
      ...entry.visit,
      partRequest: 'restore' in previous && previous.restore ? undefined : entry.visit.partRequest,
      restoreSelection: entry.visit.selection,
    });
  }
  useLayoutEffect(() => {
    const saved = returnFocus.current;
    returnFocus.current = undefined;
    const node = saved?.node.deref();
    if (
      node?.isConnected &&
      !node.disabled &&
      node.getClientRects().length &&
      node.getAttribute('aria-label') === saved?.label
    )
      node.focus({ preventScroll: true });
  }, [visit]);
  useEffect(() => {
    let previousAccess = inventory.getSnapshot().access;
    let previousActor = inventory.getActorSid();
    let wasBlocked = inventory.getSnapshot().blocked;
    return inventory.subscribe(() => {
      const state = inventory.getSnapshot();
      const nextActor = inventory.getActorSid();
      if (
        previousAccess === state.access &&
        previousActor === nextActor &&
        wasBlocked === state.blocked
      )
        return;
      const changedEmployee = previousActor != null && previousActor !== nextActor;
      previousAccess = state.access;
      previousActor = nextActor;
      wasBlocked = state.blocked;
      const canKeep = (page: Workflow) =>
        !isSystemPage(page) ||
        (!changedEmployee &&
          !state.blocked &&
          !!nextActor &&
          allowedShortcut({ page }, state.access));
      // Re-read permissions before restoring stack entries. A revoked screen must not
      // continue polling, receive focus, or reopen when the next grant arrives.
      const enabled = systemAccessFor(state.access);
      const keepLink = (link?: CompanyLink) =>
        !link || (!changedEmployee && !state.blocked && canFollow(link, enabled));
      if (!canKeep(currentTab.current) || !keepLink(workLink.current)) {
        workLink.current = undefined;
        currentTab.current = 'inventory';
        returnFocus.current = undefined;
        setTab('inventory');
        setVisit({});
      }
      setOpened((pages) => {
        const remaining = [...pages].filter(canKeep);
        if (!remaining.includes(currentTab.current)) remaining.push(currentTab.current);
        return remaining.length === pages.size && pages.has(currentTab.current)
          ? pages
          : new Set(remaining);
      });
      if (!state.blocked && !changedEmployee) {
        const remaining = history.current.filter(
          (entry) => canKeep(entry.location.tab) && keepLink(entry.visit.company),
        );
        if (remaining.length !== history.current.length) {
          history.current = remaining;
          setCanGoBack(remaining.length > 0);
        }
        return;
      }
      history.current = [];
      returnFocus.current = undefined;
      setCanGoBack(false);
      setPolicyDraft(null);
      setVisit({});
    });
  }, [inventory]);

  function findDrawings(partNumber: string) {
    setDrawingSearch((previous) => ({ partNumber, request: previous.request + 1 }));
    openWorkflow('drawings');
  }
  function openOrder(link: OrderLink) {
    if (inventory.getSnapshot().blocked || access?.permissions.purchasing !== true) return;
    if ('mrpPart' in link) return openShortageDestination('mrp', link.mrpPart);
    if ('partNumber' in link) capture(link.partNumber, true);
    else capture();
    showWorkflow('purchase-orders', { purchase: { link, request: ++shortageRequest.current } });
  }
  function openSupplierQuote(seed: Omit<SupplierQuoteSeed, 'request'>) {
    const state = inventory.getSnapshot();
    if (!state.online || state.blocked || !validIndividualPart(seed.part)) return;
    capture(seed.part, true);
    showWorkflow('quotes', { quoteSeed: { ...seed, request: ++shortageRequest.current } });
  }
  function openShortageDestination(destination: Workflow, number: string, warnings?: string[]) {
    const part = number.trim().toUpperCase();
    const state = inventory.getSnapshot();
    if (!validIndividualPart(part) || !state.online || state.blocked) return;
    if (destination === 'inventory') {
      openInventoryPart(part, true);
      return;
    }
    capture(part, true);
    if (destination === 'drawings')
      setDrawingSearch((previous) => ({ partNumber: part, request: previous.request + 1 }));
    if (destination === 'settings') setSettingsSection('types');
    showWorkflow(destination, {
      partRequest: { part, request: ++shortageRequest.current, warnings },
    });
  }
  function openShortcut(target: Shortcut) {
    const state = inventory.getSnapshot();
    if (state.blocked || !allowedShortcut(target, state.access)) return;
    const { queue, page } = target;
    if (queue === 'receiving' || queue === 'approval' || queue === 'follow_up')
      return openOrder({ queue });
    if (queue === 'ecn_review' || queue === 'ecn_send') {
      capture();
      showWorkflow('ecns', {
        ecnStage: {
          stage: queue === 'ecn_review' ? 'submitted' : 'approved',
          request: ++shortageRequest.current,
        },
      });
      return;
    }
    if (page === 'mrp' || page === 'shortages') {
      capture();
      showWorkflow(page, {
        board: { page, types: target.types ?? [], request: ++shortageRequest.current },
      });
      return;
    }
    openWorkflow(page);
  }
  // Focus the destination only for task search. Ordinary navigation, Back and
  // restored form fields retain their own focus rules, even on lazy screens.
  function focusTask(page: Workflow) {
    const panel = activePanel.current;
    if (!panel || document.querySelector('dialog[open]')) return;
    const input =
      page === 'inventory' && panel.querySelector<HTMLInputElement>('input[data-search]');
    (input || panel).focus({ preventScroll: true });
  }
  useLayoutEffect(() => {
    if (taskFocus.current === tab && !accessBlocked) focusTask(tab);
    taskFocus.current = null;
  }, [tab, accessBlocked]);
  function openTask(task: WorkspaceTask) {
    const { blocked, access } = inventory.getSnapshot();
    if (blocked || !access || !canFindTask(task, access)) return;
    if (task.page === currentTab.current) focusTask(task.page);
    else taskFocus.current = task.page;
    if (task.section) return returnToWork(task.section);
    if (task.queue) return openShortcut({ page: task.page, queue: task.queue });
    // A page search should preserve the employee's current filters. Only saved
    // shortcuts explicitly request a fresh board with a particular filter.
    openWorkflow(task.page);
  }
  function openRecord(item: RecordMatch) {
    const state = inventory.getSnapshot();
    if (!state.online || state.blocked || !state.access) return;
    if (item.kind === 'part') return openInventoryPart(item.number);
    if (item.kind === 'purchase') return openOrder({ orderId: item.id });
    if (item.kind === 'bom') return openShortageDestination('bom-editor', item.number);
    if (item.kind === 'quote' && allowedShortcut({ page: 'quotes' }, state.access)) {
      capture();
      showWorkflow('quotes', { quoteRequest: { id: item.id, request: ++shortageRequest.current } });
    } else if (item.kind === 'sales') {
      capture();
      showWorkflow('books', {
        bookSearch: { number: item.number, request: ++shortageRequest.current },
      });
    }
  }
  function panel(active: boolean, style = '') {
    return active
      ? {
          className: (style + ' min-h-0 flex-1 flex flex-col').trim(),
          ref: activePanel,
          tabIndex: -1,
          role: 'group',
          'aria-label': workflowLabels[tab] + ' workspace',
        }
      : { className: 'hidden' };
  }
  const desktop = (
    <PartTypePalette session={inventory} commands={commands}>
      <WorkspaceNavigation
        enabledSystems={enabledSystems}
        current={tab}
        navigation={navigation}
        profile={profile}
        quick={
          profile && access && !accessBlocked
            ? {
                storage: shortcutKey(
                  profile,
                  detachedPreview ? 'preview' : practice ? 'practice' : 'service',
                ),
                access,
                onLost: inventory.denyAccess,
                onRecord: openRecord,
                onTask: openTask,
                onShortcut: openShortcut,
              }
            : undefined
        }
        version={
          desktopVersion && <DesktopVersion version={desktopVersion} preview={detachedPreview} />
        }
        onIntent={prepareScreen}
        onNavigate={openWorkflow}
        canGoBack={(canGoBack || pageBack?.page === tab) && !accessBlocked}
        onBack={goBack}
        suggestions={
          actorSid &&
          !accessBlocked && (
            <>
              <OperatorReview
                key={instanceId + '/' + actorSid + '/review'}
                session={inventory}
                canOpenInventory={!policyDraft}
                open={(entry, context) => {
                  if (entry.workflow === 'purchase-orders')
                    return openOrder({
                      orderId: entry.orderId,
                      revision: 'revision' in entry ? entry.revision : undefined,
                    });
                  if (entry.workflow === 'inventory') {
                    if ('part' in entry) {
                      if (!policyDraft) openInventoryPart(entry.part);
                      return;
                    }
                    return openWorkflow(entry.workflow);
                  }
                  capture();
                  if (entry.workflow === 'ecns')
                    return showWorkflow('ecns', {
                      partEcnFocus: { part: entry.part, proposalId: entry.proposalId },
                    });
                  showWorkflow(entry.workflow, {
                    recovery: {
                      context,
                      workflow: entry.workflow,
                      jobId: entry.jobId,
                      print: entry.print,
                    },
                  });
                }}
              />
              <SuggestionBox
                key={instanceId + '/' + actorSid}
                trigger={suggestionButton}
                access={access}
                screen={tab}
                section={tab === 'settings' ? settingsSection : undefined}
                desktopVersion={desktopVersion}
                onAccessChanged={inventory.refreshAccess}
                onSent={() => setSuggestionRevision((n) => n + 1)}
              />
            </>
          )
        }
      />
      {!practice && (
        <EmployeeAccount
          trigger={accountDialog}
          onReturn={returnToWork}
          blocked={accessBlocked}
          identified={!!actorSid}
          onIdentityChanged={onIdentityChanged}
        />
      )}
      <SharedDataWarning session={inventory} showsLocalStatus={tab === 'mrp' || tab === 'books'} />
      {(tab === 'inventory' || tab === 'settings' || tab === 'mrp') && (
        <SharedPolicyStatus session={inventory} commands={commands} recoveryOnly={tab === 'mrp'} />
      )}
      <WorkspacePanel region={panel(tab === 'inventory', 'inventory-workspace')}>
        <EnrolledInventory
          navigation={inventoryNavigation}
          active={tab === 'inventory'}
          instanceId={instanceId}
          session={inventory}
          onFindDrawings={findDrawings}
          onOpenBom={(part) => openShortageDestination('bom-editor', part)}
          policyDraft={policyDraft}
          setPolicyDraft={setPolicyDraft}
          onClosePolicy={() => setPolicyDraft(null)}
          commands={commands}
          onManageTypes={() => {
            setSettingsSection('types');
            openWorkflow('settings');
          }}
        />
      </WorkspacePanel>
      {profile &&
        enabledSystems.map((page) => {
          if (!opened.has(page)) return null;
          const Screen = companyScreens[page];
          const link = visit.company;
          const active = tab === page && (!link || canFollow(link, enabledSystems));
          return (
            <WorkspacePanel key={profile + '/' + page} region={panel(tab === page)}>
              <Screen
                active={active}
                session={inventory}
                onOpenPart={openInventoryPart}
                onOpenProcedure={enabledSystems.includes('procedures') ? openProcedure : undefined}
                onSupply={reviewSupply}
                {...(active ? destinationProps(page, link?.target) : {})}
                {...(active && page === 'procedures' && link?.from === 'agent-api' && canGoBack
                  ? { onExit: goBack }
                  : {})}
              />
            </WorkspacePanel>
          );
        })}
      {opened.has('settings') && (
        <WorkspacePanel region={panel(tab === 'settings')}>
          <ServiceSettings
            instanceId={instanceId}
            navigation={navigation}
            session={inventory}
            commands={commands}
            section={settingsSection}
            onSection={setSettingsSection}
            active={tab === 'settings'}
            suggestionRevision={suggestionRevision}
            onOpenAccount={practice ? undefined : () => accountDialog.current?.open()}
            onAccountRemoved={
              practice
                ? undefined
                : async () => {
                    // Removal already revoked the account. Clear local data even
                    // when Windows owns the sign-in or the reply is lost.
                    inventory.denyAccess();
                    try {
                      await sidecarCall('service.employee.account', { action: 'sign-out' });
                    } finally {
                      onIdentityChanged();
                    }
                  }
            }
          />
        </WorkspacePanel>
      )}
      {(opened.has('bom-editor') || opened.has('bom-bulk')) && actorSid && !accessBlocked && (
        <WorkspacePanel region={panel(isBomEditorPage(tab))}>
          <EngineeringBomEditor
            key={actorSid}
            commands={commands}
            navigation={bomNavigation}
            onNavigateWithin={() => capture()}
            onOpenComponentPart={(part, proposalId) => {
              if (!proposalId) return openShortageDestination('parts', part);
              capture();
              showWorkflow('ecns', { partEcnFocus: { part, proposalId } });
            }}
            onOpenProposals={(part, id, sourceRevision) => {
              capture();
              showWorkflow('ecns', { proposalFocus: { part, id, sourceRevision } });
            }}
            refreshEpoch={bomApprovalEpoch}
            session={inventory}
            active={isBomEditorPage(tab)}
            bulk={tab === 'bom-bulk'}
            initialPart={tab === 'bom-editor' ? visit.partRequest?.part : undefined}
            initialRequest={tab === 'bom-editor' ? visit.partRequest?.request : undefined}
          />
        </WorkspacePanel>
      )}
      {opened.has('parts') && actorSid && !accessBlocked && (
        <WorkspacePanel region={panel(tab === 'parts')}>
          <EngineeringParts
            key={actorSid}
            session={inventory}
            active={tab === 'parts'}
            initialPart={tab === 'parts' ? visit.partRequest?.part : undefined}
            initialRequest={tab === 'parts' ? visit.partRequest?.request : undefined}
            initialWarnings={tab === 'parts' ? visit.partRequest?.warnings : undefined}
            refreshEpoch={bomApprovalEpoch}
            onOpenEcns={(part, proposalId) => {
              capture();
              showWorkflow('ecns', { partEcnFocus: { part, proposalId } });
            }}
          />
        </WorkspacePanel>
      )}
      {opened.has('ecns') && actorSid && !accessBlocked && (
        <WorkspacePanel region={panel(tab === 'ecns')}>
          <EcnWorkspace
            key={actorSid}
            session={inventory}
            active={tab === 'ecns'}
            partFocus={tab === 'ecns' ? visit.partEcnFocus : undefined}
            onOpenPart={(part, warnings) => openShortageDestination('parts', part, warnings)}
            focus={tab === 'ecns' ? visit.proposalFocus : undefined}
            onOpen={(part) => openShortageDestination('bom-editor', part)}
            onChanged={refreshBomAfterApproval}
          />
        </WorkspacePanel>
      )}
      {opened.has('vault') && actorSid && !accessBlocked && (
        <WorkspacePanel region={panel(tab === 'vault')}>
          <VaultBrowser
            key={instanceId + '/' + actorSid}
            active={tab === 'vault'}
            owner={{
              context: { instance_id: instanceId, actor_sid: actorSid },
              onAccessLost: inventory.denyAccess,
            }}
            onPublished={() => {
              setDrawingSearch((previous) => ({
                partNumber: '',
                request: previous.request + 1,
                published: true,
              }));
              openWorkflow('drawings');
            }}
          />
        </WorkspacePanel>
      )}
      {opened.has('drawings') && actorSid && !accessBlocked && (
        <WorkspacePanel region={panel(tab === 'drawings')}>
          <DrawingLibrary
            key={instanceId + '/' + actorSid + '/' + drawingSearch.request}
            active={tab === 'drawings'}
            instanceId={instanceId}
            actorSid={actorSid}
            onAccessLost={inventory.denyAccess}
            published={drawingSearch.published}
            initialQuery={drawingSearch.partNumber}
            bookmark={drawingSearch.bookmark}
            navigation={drawingNavigation}
          />
        </WorkspacePanel>
      )}
      {opened.has('reports') && (
        <WorkspacePanel region={panel(tab === 'reports')}>
          <ReportWorkflow
            instanceId={instanceId}
            active={tab === 'reports'}
            inventory={inventory}
          />
        </WorkspacePanel>
      )}
      {(['mrp', 'shortages'] as const).map(
        (board) =>
          opened.has(board) && (
            <WorkspacePanel key={board} region={panel(tab === board, 'mrp-workspace')}>
              <PurchasingMrp
                active={tab === board}
                variant={board}
                session={inventory}
                commands={commands}
                partRequest={tab === board ? visit.partRequest : undefined}
                onClearPartRequest={() =>
                  setVisit((previous) => ({ ...previous, partRequest: undefined }))
                }
                onOpenDestination={openShortageDestination}
              />
            </WorkspacePanel>
          ),
      )}
      {opened.has('books') && !accessBlocked && (
        <WorkspacePanel region={panel(tab === 'books')}>
          <ProductionBooks
            visible={tab === 'books'}
            session={inventory}
            commands={commands}
            instanceId={instanceId}
            onFindInInventory={openInventoryPart}
          />
        </WorkspacePanel>
      )}
      {opened.has('purchase-orders') && actorSid && !accessBlocked && (
        <WorkspacePanel region={panel(tab === 'purchase-orders')}>
          {access?.permissions.purchasing !== true ? (
            <p role="status" className="p-4 text-steel">
              {access
                ? 'Ask your administrator for Purchasing access to open purchase orders.'
                : 'Checking Purchasing access…'}
              {access && <RecoveryHelp topic="purchase-access" />}
            </p>
          ) : (
            <PurchaseOrders
              key={actorSid}
              purchaseMode={actionMode}
              prepare={preparePurchases}
              active={tab === 'purchase-orders'}
              session={inventory}
              visit={tab === 'purchase-orders' ? visit.purchase : undefined}
              onQuote={() => openWorkflow('quotes')}
            />
          )}
        </WorkspacePanel>
      )}
      {opened.has('quotes') && actorSid && !accessBlocked && (
        <WorkspacePanel region={panel(tab === 'quotes')}>
          {!access || access.permissions.purchasing === false ? (
            <p role="status" className="p-4 text-steel">
              {access
                ? 'Ask your administrator for Purchasing access to view quotes.'
                : 'Checking Purchasing access…'}
              {access && <RecoveryHelp topic="purchase-access" />}
            </p>
          ) : (
            <SupplierQuotes
              key={actorSid}
              prepare={preparePurchases}
              active={tab === 'quotes'}
              session={inventory}
              seed={tab === 'quotes' ? (visit.quoteSeed ?? visit.partRequest) : undefined}
            />
          )}
        </WorkspacePanel>
      )}
      {opened.has('work-orders') && (
        <WorkspacePanel region={panel(tab === 'work-orders')}>
          <IndividualWorkOrders
            instanceId={instanceId}
            inventory={inventory}
            commands={commands}
            visible={tab === 'work-orders'}
            partRequest={tab === 'work-orders' ? visit.partRequest : undefined}
          />
        </WorkspacePanel>
      )}
    </PartTypePalette>
  );
  return (
    <InventoryPartNavigation.Provider value={accessBlocked ? null : openInventoryPart}>
      <WorkspaceVisitContext.Provider value={visit}>
        <LiveSourceStatus session={inventory} keepBookFooter={tab === 'books'}>
          <UserAccessContext.Provider value={access}>
            <SupplierQuoteNavigation.Provider
              value={accessBlocked || !preparePurchases ? null : openSupplierQuote}
            >
              <OrderNavigation.Provider
                value={accessBlocked || access?.permissions.purchasing !== true ? null : openOrder}
              >
                <ActionMode.Provider value={actionMode}>
                  <SessionWorkContext.Provider value={sessionWork}>
                    {sessionWork && actorSid && commands && (
                      <PolicyWork
                        commands={commands}
                        context={{ instance_id: instanceId, actor_sid: actorSid }}
                      />
                    )}
                    <ShortcutContext.Provider value={shortcut}>
                      <GuideModeContext.Provider value={workspaceMode}>
                        <CompanyNavigation.Provider
                          value={
                            profile && enabledSystems.length
                              ? {
                                  session: inventory,
                                  enabled: enabledSystems,
                                  current: tab,
                                  open: openCompany,
                                }
                              : null
                          }
                        >
                          <InterfaceLanguageFrame
                            profile={profile}
                            mode={workspaceMode}
                            access={access}
                            refresh={inventory.refreshAccess}
                          >
                            <PageBackContext.Provider value={registerBack}>
                              {desktop}
                            </PageBackContext.Provider>
                          </InterfaceLanguageFrame>
                        </CompanyNavigation.Provider>
                      </GuideModeContext.Provider>
                    </ShortcutContext.Provider>
                  </SessionWorkContext.Provider>
                </ActionMode.Provider>
              </OrderNavigation.Provider>
            </SupplierQuoteNavigation.Provider>
          </UserAccessContext.Provider>
        </LiveSourceStatus>
      </WorkspaceVisitContext.Provider>
    </InventoryPartNavigation.Provider>
  );
}

function EcnWorkspace({
  session,
  active,
  focus,
  partFocus,
  onOpenPart,
  onOpen,
  onChanged,
}: {
  session: InventorySession;
  active: boolean;
  focus?: WorkspaceVisit['proposalFocus'];
  partFocus?: WorkspaceVisit['partEcnFocus'];
  onOpenPart: (part: string, warnings?: string[]) => void;
  onOpen: (part: string) => void;
  onChanged: () => void;
}) {
  const owner = useBomOwner(session);
  return owner ? (
    <EngineeringBomReviewQueue
      owner={owner}
      active={active}
      focus={focus}
      partFocus={partFocus}
      onOpenPart={onOpenPart}
      onOpen={onOpen}
      onChanged={onChanged}
      onAccessLost={session.denyAccess}
    />
  ) : (
    <p role="status" className="p-6 text-steel">
      Connect to Companion to see Engineering ECNs.
    </p>
  );
}

function SharedPolicyStatus({
  session,
  commands,
  recoveryOnly,
}: {
  session: InventorySession;
  commands: PolicyCommands | null;
  recoveryOnly: boolean;
}) {
  const { view, online } = useSyncExternalStore(session.subscribe, session.getSnapshot);
  return commands ? (
    <PolicyRecovery commands={commands} view={view} online={online} recoveryOnly={recoveryOnly} />
  ) : (
    <p role="alert" className="px-6 pb-2 text-sm text-warning">
      Device recovery storage is unavailable. Shared policy editing is paused.
    </p>
  );
}

function SharedDataWarning({
  session,
  showsLocalStatus,
}: {
  session: InventorySession;
  showsLocalStatus: boolean;
}) {
  // Subscribe to the warning text so searches with unchanged availability skip this render.
  const warning = useSyncExternalStore(session.subscribe, () => {
    const { blocked, online, lastRead, view, message } = session.getSnapshot();
    if (blocked) return message;
    if (!online && lastRead !== 'pending') {
      if (view && showsLocalStatus) return '';
      return view
        ? 'Shared part classifications unavailable. Inventory is showing a local copy of its last results. Reconnect to verify current part types.'
        : 'Shared part classifications unavailable. This device has no Inventory results for the current selection. Reconnect to load them.';
    }
    if (online && lastRead === 'source-offline') {
      return 'PCMRP source offline. The shared service is using its last captured PCMRP data.';
    }
    return '';
  });
  if (!warning) return null;
  return (
    <aside
      aria-label="Shared data warning"
      aria-live="polite"
      className="shrink-0 border-b border-warning/40 bg-warning/10 px-6 py-2 text-sm text-warning"
    >
      {warning}
    </aside>
  );
}

function EnrolledInventory({
  navigation,
  active,
  instanceId,
  session,
  onFindDrawings,
  onOpenBom,
  policyDraft,
  setPolicyDraft,
  onClosePolicy,
  commands,
  onManageTypes,
}: {
  navigation: Ref<InventoryNavigation>;
  active: boolean;
  instanceId: string;
  session: InventorySession;
  onFindDrawings: (partNumber: string) => void;
  onOpenBom: (partNumber: string) => void;
  policyDraft: PolicyDraft | null;
  setPolicyDraft: (draft: PolicyDraft | null) => void;
  onClosePolicy: () => void;
  commands: PolicyCommands | null;
  onManageTypes: () => void;
}) {
  const t = useUiText();
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState<PartDetailTab>('Inventory');
  const [advancedSearch, setAdvancedSearch] = useState(false);
  const closePart = useCallback(() => {
    setSelected(null);
    setDetailTab('Inventory');
  }, []);
  const [pinnedPart, setPinnedPart] = useState<{
    part: InventoryPart;
    raw: InventoryResponse['result']['items'][number];
    basis: string;
  } | null>(null);
  const [checked, setChecked] = useState<Set<string>>(() => new Set());
  // A new query temporarily clears view. Only a confirmed source or access change retires the basket.
  const checkScope = state.view
    ? JSON.stringify([state.view.context, state.view.generation_id, state.view.role])
    : state.blocked
      ? 'blocked'
      : undefined;
  const [lastCheckScope, setLastCheckScope] = useState(checkScope);
  if (checkScope !== undefined && checkScope !== lastCheckScope) {
    setLastCheckScope(checkScope);
    setChecked(new Set());
  }
  const selectionAnchor = useRef<InventoryCheckAnchor | null>(null);
  const rangeRequest = useRef<AbortController | null>(null);
  const [rangeStatus, setRangeStatus] = useState('');
  const cancelRange = useCallback(() => {
    rangeRequest.current?.abort();
    rangeRequest.current = null;
    setRangeStatus('');
  }, []);
  useEffect(() => () => rangeRequest.current?.abort(), []);
  useEffect(
    () => () => {
      selectionAnchor.current = null;
    },
    [checkScope],
  );
  const [openFilter, setOpenFilter] = useState<SortField | null>(null);
  const parentRef = useRef<HTMLDivElement>(null);
  const listContainer = useRef<HTMLDivElement>(null);
  const pendingLocation = useRef<InventoryLocation | null>(null);
  const [usagePart, setUsagePart] = useState<string | null>(null);
  const detailRef = useRef<HTMLElement>(null);
  useImperativeHandle(
    navigation,
    () => ({
      capture() {
        return {
          query: session.getSnapshot().query,
          selected,
          checked,
          checkScope: lastCheckScope,
          scrollTop: pendingLocation.current?.scrollTop ?? parentRef.current?.scrollTop ?? 0,
          scrollLeft: listContainer.current?.scrollLeft ?? 0,
          usageOpen: selected !== null && usagePart === selected,
          detailTab,
          detailScroll: detailRef.current?.scrollTop ?? 0,
        };
      },
      restore(location) {
        cancelRange();
        selectionAnchor.current = null;
        setOpenFilter(null);
        setSearch(location.query.search ?? '');
        setSelected(location.selected);
        setDetailTab(location.detailTab);
        setUsagePart(location.usageOpen ? location.selected : null);
        setChecked(location.checkScope === lastCheckScope ? new Set(location.checked) : new Set());
        pendingLocation.current = location;
        if (JSON.stringify(session.getSnapshot().query) !== JSON.stringify(location.query))
          session.setQuery(location.query);
      },
      showPart(partNumber, inCurrentList) {
        pendingLocation.current = null;
        setUsagePart(null);
        setSelected(partNumber);
        cancelRange();
        if (inCurrentList) return;
        setDetailTab('Inventory');
        listContainer.current?.scrollTo({ left: 0 });
        setSearch('');
        setOpenFilter(null);
        setChecked(new Set());
        selectionAnchor.current = null;
        parentRef.current?.scrollTo({ top: 0 });
        session.setQuery({
          sort_field: 'partno',
          sort_dir: 'asc',
          column_filters: { partno: { type: 'set', values: [partNumber] } },
        });
      },
    }),
    [session, cancelRange, selected, checked, lastCheckScope, usagePart, detailTab],
  );
  const { query, view } = state;
  useLayoutEffect(() => {
    const location = pendingLocation.current;
    if (!location || !view || !parentRef.current?.clientHeight) return;
    pendingLocation.current = null;
    if (JSON.stringify(location.query) !== JSON.stringify(query)) return;
    parentRef.current.scrollTop = location.scrollTop;
    if (listContainer.current) listContainer.current.scrollLeft = location.scrollLeft;
    if (detailRef.current) detailRef.current.scrollTop = location.detailScroll;
  });
  const check = useSourceCheck(view?.context, view?.generation_id);
  const basis = view
    ? JSON.stringify([
        view.context,
        view.role,
        view.generation_id,
        view.policy_revision,
        view.result.planning.as_of_date,
      ])
    : '';
  const changeSearch = useCallback(
    (value: string) => {
      setSearch(value);
      const current = session.getSnapshot().query;
      if (value !== (current.search ?? '')) {
        pendingLocation.current = null;
        cancelRange();
        parentRef.current?.scrollTo({ top: 0 });
        closePart();
        selectionAnchor.current = null;
        session.setQuery({ ...current, search: value });
      }
    },
    [session, cancelRange, closePart],
  );
  const items = useMemo<InventoryPart[]>(
    () =>
      (view?.result.items ?? []).map((row) => ({
        ...row,
        descript: row.descript ?? '',
        onhand: row.onhand ?? 0,
        area2qty: row.area2qty ?? 0,
        onorder: row.onorder ?? 0,
        locate: row.locate ?? '',
        ltime: row.ltime ?? undefined,
      })),
    [view],
  );
  const columnFilters = useMemo<Record<string, ColumnFilter>>(
    () =>
      Object.fromEntries(
        Object.entries(query.column_filters ?? {}).map(([name, value]) => [
          name,
          value.type === 'set'
            ? new Set(value.values.map(String))
            : { min: value.min ?? undefined, max: value.max ?? undefined, nonZero: value.nonZero },
        ]),
      ),
    [query.column_filters],
  );
  const checkedNumbers = useMemo(() => [...checked], [checked]);
  const canEditPartType =
    !!commands &&
    state.online &&
    !state.blocked &&
    hasPermission(view, state.access, 'assign_part_types');
  const editPartType = useCallback(
    (number: string) => {
      const { view: live, online, blocked, access } = session.getSnapshot();
      if (
        !commands ||
        !live ||
        !online ||
        blocked ||
        !hasPermission(live, access, 'assign_part_types')
      )
        return;
      const part =
        live.result.items.find((row) => row.partno === number) ??
        (live === view && pinnedPart?.basis === basis && pinnedPart.raw.partno === number
          ? pinnedPart.raw
          : undefined);
      if (part) setPolicyDraft({ id: crypto.randomUUID(), part, view: live });
    },
    [commands, session, setPolicyDraft, pinnedPart, basis, view],
  );
  function selectParts(parts: Set<string>, anchor: InventoryCheckAnchor | null = null) {
    cancelRange();
    selectionAnchor.current = anchor;
    setChecked(parts);
  }
  function extendSelection(part: string, index: number) {
    const anchor = selectionAnchor.current;
    if (!anchor || !sameInventoryList(anchor.state, state)) return false;
    cancelRange();
    const controller = new AbortController();
    rangeRequest.current = controller;
    setRangeStatus('loading');
    void session
      .readSelectionRange(anchor, { state, part, index }, controller.signal)
      .then((numbers) => {
        if (controller.signal.aborted) return;
        if (!sameInventoryList(state, session.getSnapshot()))
          throw new Error('Inventory changed. Select the range again.');
        const parts = new Set(checked);
        for (const number of numbers) {
          if (anchor.checked) parts.add(number);
          else parts.delete(number);
        }
        selectParts(parts, anchor);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          rangeRequest.current = null;
          setRangeStatus('The range could not be selected. Check the current list and try again.');
        }
      });
    return true;
  }
  function togglePart(number: string, index: number, shift = false) {
    if (shift && extendSelection(number, index)) return;
    const parts = new Set(checkedNumbers);
    if (parts.has(number)) parts.delete(number);
    else parts.add(number);
    selectParts(parts, { state, part: number, index, checked: parts.has(number) });
  }
  function checkAll() {
    selectParts(new Set([...checkedNumbers, ...visibleParts.map((part) => part.partno)]));
  }
  const diffs = useDiffHighlight(items, 'partno', INV_DIFF_FIELDS);
  // Align the independently fixed header and totals to the scrollable rows.
  // Windows can switch between classic and overlay scrollbars at runtime.
  const gridMounted = items.length > 0 || (state.loading && !view);
  useLayoutEffect(() => {
    const rows = parentRef.current;
    const list = listContainer.current;
    if (!rows || !list || !active || !gridMounted) return;
    const alignColumns = () =>
      list.style.setProperty('--inventory-scrollbar', `${rows.offsetWidth - rows.clientWidth}px`);
    alignColumns();
    const observer = new ResizeObserver(alignColumns);
    observer.observe(rows);
    return () => observer.disconnect();
  }, [active, gridMounted]);
  const virtualizer = useVirtualizer({
    count: view?.result.total ?? 0,
    getScrollElement: () => parentRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 15,
  });
  const visibleRows = virtualizer.getVirtualItems();
  const range = virtualizer.range;
  const visibleParts = range
    ? items.slice(
        Math.max(0, range.startIndex - state.windowStart),
        Math.max(0, range.endIndex + 1 - state.windowStart),
      )
    : [];
  const firstVisible = visibleRows[0]?.index;
  const lastVisible = visibleRows.at(-1)?.index;
  useEffect(() => {
    if (firstVisible !== undefined && lastVisible !== undefined && parentRef.current?.clientHeight)
      session.showRange(firstVisible, lastVisible);
  }, [firstVisible, lastVisible, session, view, state.loading, state.loadingMore, state.online]);
  const keyboard = useTableKeyNav({
    rowCount: view?.result.total ?? 0,
    scrollRef: parentRef,
    onEnter: (index) => {
      const part = items[index - state.windowStart];
      if (part) setSelected(part.partno);
    },
    onSpace: (index) => {
      const part = items[index - state.windowStart];
      if (part) togglePart(part.partno, index);
    },
    onSelectAll: checkAll,
    onDeselectAll: () => selectParts(new Set()),
    rowHeight: ROW_HEIGHT,
  });
  // A row index belongs to one search and sort order. Paging and refresh retain
  // the same query object, while checked part numbers survive across searches.
  const [focusQuery, setFocusQuery] = useState(query);
  if (focusQuery !== query) {
    setFocusQuery(query);
    keyboard.setFocusedIndex(null);
  }
  const uniqueTypes = useFilterValues(view, state.online, 'parttype', session.denyAccess);
  const filterCriteria = useMemo(() => {
    const filters = { ...query.column_filters };
    if (openFilter) delete filters[openFilter];
    return { ...query, column_filters: filters };
  }, [query, openFilter]);
  const choices = useFilterValues(
    view,
    state.online,
    openFilter && !COLUMNS.find((column) => column.key === openFilter)?.numeric ? openFilter : null,
    session.denyAccess,
    filterCriteria,
  );
  function criteria(change: Partial<InventoryQuery>, replace = false) {
    pendingLocation.current = null;
    cancelRange();
    selectionAnchor.current = null;
    closePart();
    parentRef.current?.scrollTo({ top: 0 });
    session.setQuery(replace ? change : { ...query, ...change });
  }
  function columnFilter(name: string, filter: ColumnFilter | null) {
    const filters = { ...query.column_filters };
    if (!filter) delete filters[name];
    else
      filters[name] =
        filter instanceof Set
          ? { type: 'set', values: [...filter] }
          : { type: 'numeric', ...filter };
    criteria({ column_filters: filters });
  }
  function clear() {
    pendingLocation.current = null;
    cancelRange();
    parentRef.current?.scrollTo({ top: 0 });
    selectionAnchor.current = null;
    setSearch('');
    closePart();
    session.setQuery({ sort_field: 'partno', sort_dir: 'asc' });
  }
  const status = state.blocked
    ? 'Access unavailable'
    : state.online
      ? state.loading
        ? 'Refreshing…'
        : 'Connected'
      : view
        ? 'Offline · last received results'
        : state.loading
          ? 'Connecting…'
          : 'Service unavailable';
  const partFilter = query.column_filters?.partno;
  const missingExactPart =
    selected &&
    view &&
    state.online &&
    !state.loading &&
    view.result.total === 0 &&
    partFilter?.type === 'set' &&
    partFilter.values.length === 1 &&
    partFilter.values[0] === selected
      ? selected
      : undefined;
  // A zero from a filtered search is a valid result. A missing or stale
  // response must keep its connection or access message instead.
  const noMatches =
    !missingExactPart &&
    view?.result.total === 0 &&
    state.online &&
    !state.loading &&
    !state.blocked &&
    (query.search ||
      query.quick_filter ||
      query.type_filter ||
      Object.keys(columnFilters).length > 0);
  const currentPart = items.find((row) => row.partno === selected);
  useEffect(() => {
    if (!selected || !view) {
      setPinnedPart(null);
      return;
    }
    if (!currentPart) return;
    const raw = view.result.items.find((row) => row.partno === selected);
    if (raw) setPinnedPart({ part: currentPart, raw, basis });
  }, [basis, selected, view, currentPart]);
  const selectedPart =
    currentPart ??
    (pinnedPart?.basis === basis && pinnedPart.part.partno === selected ? pinnedPart.part : null);
  return (
    <>
      <PageHeader
        icon={Package}
        title="Inventory Lookup"
        badge={
          <WorkspaceStatus online={state.online} blocked={state.blocked} pending={state.loading}>
            {status}
          </WorkspaceStatus>
        }
        actions={
          <div className="flex flex-wrap gap-2">
            {active && (
              <ExcelExport
                title="Save all filtered inventory results, including rows outside the current view"
                source={basis + JSON.stringify([state.query, checkedNumbers])}
                disabled={
                  state.blocked ||
                  !state.online ||
                  state.loading ||
                  !view ||
                  rangeStatus === 'loading'
                }
                quickDisabled={!view?.result.total}
                alternatives={inventoryScopes(
                  state.query,
                  checkedNumbers,
                  (scope) => (signal, progress) =>
                    inventoryWorkbook(session, state, signal, progress, scope),
                )}
                workbook={(signal, progress) => inventoryWorkbook(session, state, signal, progress)}
              />
            )}
            <button
              className="flex items-center gap-2 rounded border border-surface-3 px-3 py-1.5 text-sm"
              onClick={onManageTypes}
            >
              <Tags size={15} aria-hidden="true" />
              Part Types
            </button>
            <button
              className="flex items-center gap-2 rounded border border-surface-3 px-3 py-1.5 text-sm disabled:opacity-50"
              disabled={state.loading || state.blocked}
              onClick={() => void session.refresh()}
            >
              <RefreshCw size={14} />
              Refresh
            </button>
          </div>
        }
      />
      {TimingPanel && (
        <Suspense fallback={null}>
          <TimingPanel
            instanceId={instanceId}
            state={state}
            search={search}
            setSearch={changeSearch}
            unobstructed={!selected && !openFilter && !policyDraft}
          />
        </Suspense>
      )}
      <div className="inventory-source text-xs">
        {(state.blocked || (!state.online && !state.loading)) && (
          <RecoveryHelp topic="connection" />
        )}
        {!check && view?.freshness.last_load && (
          <span>
            <Clock3 size={14} aria-hidden="true" />
            Source captured {new Date(view.freshness.last_load).toLocaleString()}
          </span>
        )}
        {!check && view?.freshness.is_stale && (
          <span className="text-warning">
            This published snapshot has an old or unknown capture time.
          </span>
        )}
        <span>Open purchase balances reduce To Make. Delivery dates are checked separately.</span>
      </div>
      {state.message && !state.blocked && (
        <p role="alert" className="mx-6 mb-2 text-sm text-warning">
          {state.message}
        </p>
      )}
      {active && advancedSearch && !state.blocked && (
        <InventoryAdvancedSearch
          initial={query}
          context={state.online ? session.getSource()?.context : undefined}
          onClose={() => setAdvancedSearch(false)}
          onApply={(draft) => {
            setSearch(draft.search ?? '');
            criteria(draft, true);
            setAdvancedSearch(false);
          }}
        />
      )}
      <InventoryFilters
        onAdvancedSearch={() => setAdvancedSearch(true)}
        searchText={search}
        onSearchChange={changeSearch}
        typeFilter={query.type_filter ?? 'ALL'}
        onTypeFilterChange={(value) => criteria({ type_filter: value === 'ALL' ? null : value })}
        quickFilter={query.quick_filter ?? 'all'}
        onQuickFilterChange={(value) => criteria({ quick_filter: value === 'all' ? null : value })}
        columnFilters={columnFilters}
        onColumnFilterClear={(field) => columnFilter(field, null)}
        debouncedSearch={query.search ?? ''}
        uniqueTypes={uniqueTypes.values}
        onClearAll={clear}
        clearAllLabel={t('Clear filters')}
      />
      {choices.more && openFilter && (
        <p className="px-6 text-xs text-steel">
          Showing the first 500 filter values. Narrow the Inventory search to see more specific
          choices.
        </p>
      )}
      {choices.error && openFilter && (
        <p className="px-6 text-xs text-warning">
          Filter choices could not be loaded. Close and reopen this filter to retry.
        </p>
      )}
      {!!rangeStatus && !state.blocked && (
        <p className="px-6 py-2 text-sm" role="status">
          {rangeStatus === 'loading' ? 'Selecting the part range…' : rangeStatus}
        </p>
      )}
      {rangeStatus !== 'loading' &&
        checkedNumbers.length > 0 &&
        canEditPartType &&
        view &&
        commands && (
          <SelectedPartTypes
            parts={checkedNumbers}
            view={view}
            commands={commands}
            onClear={() => selectParts(new Set())}
            onApplied={() => selectParts(new Set())}
          />
        )}
      <div className="inventory-results relative flex flex-1 overflow-hidden">
        <div ref={listContainer} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-auto">
          {noMatches ? (
            <div className="flex min-h-fit flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
              <h2 className="text-lg font-semibold" aria-live="polite">
                {t('No parts match your filters')}
              </h2>
              <p className="max-w-md text-sm text-steel">
                {t('Try a shorter part number or search term, or clear all filters.')}
              </p>
              <button
                type="button"
                className="settings-button"
                onClick={() => setAdvancedSearch(true)}
              >
                {t('Edit search and filters')}
              </button>
            </div>
          ) : (
            <div className="inventory-grid-frame flex min-h-0 flex-1 flex-col">
              <InventoryTable
                gridTemplate="var(--inventory-columns)"
                missingExactPart={missingExactPart}
                editable={false}
                onEditPartType={canEditPartType ? editPartType : undefined}
                onToggleChecked={togglePart}
                renderPartNumber={partLabel}
                loading={state.loading && !view}
                loadingPresentation="status"
                filteredParts={items}
                selectAllParts={visibleParts}
                windowStart={state.windowStart}
                totalFiltered={view?.result.total ?? 0}
                sortField={(query.sort_field ?? 'partno') as SortField}
                sortDir={query.sort_dir ?? 'asc'}
                onSort={(sort_field, sort_dir) => criteria({ sort_field, sort_dir })}
                columnFilters={columnFilters}
                onColumnFilter={columnFilter}
                openFilter={openFilter}
                onOpenFilterChange={setOpenFilter}
                openFilterValues={choices.values}
                filterValuesComplete={!choices.more}
                checkedParts={checked}
                selectedPart={selectedPart}
                onRowClick={(part, index, event) => togglePart(part.partno, index, event.shiftKey)}
                onSelectAll={() => {
                  if (visibleParts.every((part) => checked.has(part.partno))) {
                    const remaining = new Set(checked);
                    for (const part of visibleParts) remaining.delete(part.partno);
                    selectParts(remaining);
                  } else checkAll();
                }}
                onContextMenu={(event) => event.preventDefault()}
                debouncedSearch={query.search ?? ''}
                diffs={diffs}
                partTypes={emptyTypes}
                onTypeOverride={noEdit}
                parentRef={parentRef}
                virtualRows={visibleRows}
                virtualHeight={virtualizer.getTotalSize()}
                keyFocusedIndex={keyboard.focusedIndex}
                setKeyFocusedIndex={keyboard.setFocusedIndex}
                handleKeyDown={keyboard.handleKeyDown}
                totals={
                  view?.result.aggregates ?? {
                    onhand: 0,
                    area2qty: 0,
                    onorder: 0,
                    avail: 0,
                    to_make: 0,
                  }
                }
                quickFilter={query.quick_filter ?? 'all'}
                typeFilter={query.type_filter ?? 'ALL'}
                onClearFilters={clear}
                loadingMore={state.loadingMore}
                onLeadTimeOverride={noEdit}
              />
            </div>
          )}
        </div>
        {policyDraft && commands && !state.blocked ? (
          <PolicyEditor
            key={policyDraft.id}
            draft={policyDraft}
            session={session}
            current={view ?? policyDraft.view}
            online={state.online && !!view}
            commands={commands}
            onClose={onClosePolicy}
          />
        ) : (
          selectedPart &&
          view &&
          !state.blocked && (
            <ServicePartDetail
              key={JSON.stringify([selectedPart.partno, basis])}
              panelRef={detailRef}
              active={active}
              tab={detailTab}
              onTabChange={(next) => {
                setDetailTab(next);
                detailRef.current?.scrollTo({ top: 0 });
              }}
              showUsage={usagePart === selectedPart.partno}
              onShowUsage={(open) => setUsagePart(open ? selectedPart.partno : null)}
              part={selectedPart}
              view={view}
              online={state.online}
              onAccessLost={session.denyAccess}
              onFindDrawings={() => onFindDrawings(selectedPart.partno)}
              onOpenBom={() => onOpenBom(selectedPart.partno)}
              onEdit={canEditPartType ? () => editPartType(selectedPart.partno) : undefined}
              onClose={closePart}
            />
          )
        )}
      </div>
    </>
  );
}

const unfiltered: InventoryQuery = {};
function useFilterValues(
  view: InventoryResponse | null,
  online: boolean,
  column: SortField | null,
  onAccessLost: () => void,
  criteria: InventoryQuery = unfiltered,
) {
  const [state, setState] = useState<{
    selection: string;
    values: string[];
    more: boolean;
    error: boolean;
  }>({
    selection: '',
    values: [],
    more: false,
    error: false,
  });
  const cached = useRef<typeof state | null>(null);
  const generation = view?.generation_id,
    revision = view?.policy_revision,
    instance = view?.context.instance_id,
    actor = view?.context.actor_sid;
  const key = JSON.stringify(criteria);
  const selection = JSON.stringify([
    column,
    key,
    generation,
    revision,
    instance,
    actor,
    view?.result.planning.as_of_date,
  ]);
  useEffect(() => {
    if (!online) cached.current = null;
    if (!online || !column || !instance || !actor) return;
    // A query temporarily withdraws the view. Keep only the last successful
    // choices, keyed to their full source/policy/identity/date and criteria.
    // Never display them while the view is absent or carry them across outage.
    if (cached.current?.selection === selection) {
      setState(cached.current);
      return;
    }
    cached.current = null;
    const abort = new AbortController();
    void listInventoryFilterValues({
      headers,
      body: { ...JSON.parse(key), column, limit: 500, offset: 0 },
      signal: abort.signal,
    })
      .then((reply) => {
        if (abort.signal.aborted) return;
        if ([401, 403, 426].includes(reply.response?.status ?? 0)) {
          onAccessLost();
          return;
        }
        if (
          reply.data &&
          !sameContext({ instance_id: instance, actor_sid: actor }, reply.data.context)
        ) {
          onAccessLost();
          return;
        }
        if (
          !reply.data ||
          reply.response?.status !== 200 ||
          reply.data.generation_id !== generation ||
          reply.data.policy_revision !== revision
        ) {
          setState({ selection, values: [], more: false, error: true });
          return;
        }
        const choices = {
          selection,
          values: reply.data.result.items.map(String),
          more: reply.data.result.total > reply.data.result.items.length,
          error: false,
        };
        cached.current = choices;
        setState(choices);
      })
      .catch(() => {
        if (!abort.signal.aborted) setState({ selection, values: [], more: false, error: true });
      });
    return () => abort.abort();
  }, [online, column, instance, actor, generation, key, revision, selection, onAccessLost]);
  return state.selection === selection ? state : { values: [], more: false, error: false };
}
