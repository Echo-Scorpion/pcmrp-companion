import { WorkspaceVisitContext } from './workspaceVisit';
import { RecoveryHelp } from './guides/PageHelp';
import { hasPermission } from './userAccess';
import { useSessionWork } from './sessionWork';
import { PartNumberList } from './PartNumberLink';
import { BookWarnings } from './BookWarnings';
import {
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ClipboardList,
  Download,
  FileText,
  History,
  LoaderCircle,
  PanelLeftClose,
  PanelLeftOpen,
  Printer,
  Settings2,
} from 'lucide-react';
import { PageHeader } from '../components/PageHeader';
import { sidecarCall } from '../hooks/useSidecar';
import { CommandJournal, type RetainedCommand } from '../lib/commandJournal';
import { canonicalUuid, record, sameContext } from '../lib/remoteProtocol';
import { validBookIntent, type BookIntent as Intent } from './bookIntent';
import {
  bookNumbersText,
  bookTypeChoices,
  parseBookNumbers,
  pasteBookLines,
  sameBookAction,
  type BookAction,
} from './bookSelection';
import {
  generateServiceBook,
  prepareServiceBook,
  queryInventory,
  readLibraryStatus,
  readServiceBook,
  searchOpenSalesOrders,
} from './client';
import { documentIdentity, validDocumentOriginal } from './documentOriginal';
import type {
  BookSections,
  BookWorkResponse,
  GenerateBookBody,
  PartType,
  PrepareBookBody,
} from './generated/types.gen';
import { validLibraryStatus } from './librarySession';
import {
  readBookProgress,
  readConfirmedBookSources,
  requireJob,
  updateBookProgress,
} from './bookProgress';
import { readReportBasis, type ReportBasis } from './reportProtocol';
import { type ReportSelection } from './reportFiles';
import BookContents, { type BookTreeLayout, type ConfirmedBookType } from './BookContents';
import { bookWarningsAccepted, checkBookAccess, sameBookBasis } from './bookBasis';
import type { BookEditSelection } from './generated/types.gen';
import { PolicyRecovery, type PolicyDraft } from './PolicyEditor';
import { SelectedPartTypes } from './SelectedPartTypes';
import { usePartTypeSelection } from './partTypeSelection';
import type { InventorySession } from './inventorySession';
import type { PolicyCommands, PolicyEdit } from './policyCommands';
import OpenOrderPicker from './OpenOrderPicker';
import BookPrinting from './BookPrinting';
import { BookDeliveryReadiness } from './BookDeliveryReadiness';
import { RecoveryTarget } from './RecoveryTarget';
import BookChecklists from './BookChecklists';
import type { OpenChecklist } from './bookChecklistSections';
import BookReadiness from './BookReadiness';
import BookReviewTools from './BookReviewTools';
import BookAerialPicker from './BookAerialPicker';
import { BookSelectedNumbers, BookSelectionGuide } from './BookSelectionPanel';
import { searchBookRoots } from './BookAerialPicker.search';
import { WorkflowPartEditor } from './WorkflowPartEditor';
import { loadPartDraft } from './workflowPartDraft';
import PartTypeBadge from './PartTypeBadge';
import { PartTypePaletteContext, PartTypeRegistryContext } from './partTypePalette';
import './productionBooks.css';

const headers = { 'X-PCMRP-Contract': 'companion-v1' } as const;
const noPolicySubscription = () => () => {};
const options = [
  ['cover', 'Cover'],
  ['shortage', 'Shortage list'],
  ['shipout', 'Shipout'],
  ['checklist', 'Production checklist'],
  ['top_level_bom', 'Top-level BOM'],
  ['expanded_boms', 'Expanded BOMs'],
  ['bom_comments', 'BOM comments'],
  ['production_orders_report', 'Production Orders Report'],
] as const;
type Section = (typeof options)[number][0];
type BookContext = Intent['expected_context'];
type BookPolicyRefresh = {
  from: BookWorkResponse;
  treeId: string;
  selected: BookAction;
  nextId?: string;
  revision: string;
  types: ReadonlyMap<string, ConfirmedBookType>;
};
class BookBasisChanged extends Error {}

function recoveryLabel(body: Intent) {
  if (body.kind === 'generate')
    return `Unconfirmed ${body.delivery_mode === 'pdf' ? 'PDF' : 'print groups'} for preparation ${body.preparation_id}`;
  const sales = !!body.sales_order?.length;
  const ids = (sales ? body.sales_order : body.aerials) ?? [];
  const subject = sales ? 'sales order' : 'aerial';
  return `Unconfirmed review for ${subject}${ids.length === 1 ? '' : 's'} ${ids.slice(0, 3).join(', ')}${ids.length > 3 ? ` (+${ids.length - 3})` : ''}`;
}

function recentBookKey(context: BookContext) {
  return `pcmrp-service:v1:${context.instance_id}:${context.actor_sid}:recent-books`;
}

function readRecentBooks(context: BookContext, suffix = ''): string[] {
  const raw = localStorage.getItem(recentBookKey(context) + suffix);
  if (!raw || raw.length > 2048) return [];
  try {
    const values: unknown = JSON.parse(raw);
    return Array.isArray(values)
      ? [
          ...new Set(
            values.filter(
              (id): id is string =>
                typeof id === 'string' &&
                (suffix === ':dismissed' ? canonicalUuid(id) : documentIdentity.test(id)),
            ),
          ),
        ].slice(0, 32)
      : [];
  } catch {
    return [];
  }
}
const initial: Record<Section, boolean> = {
  cover: true,
  shortage: true,
  shipout: true,
  checklist: true,
  top_level_bom: true,
  expanded_boms: true,
  bom_comments: false,
  production_orders_report: false,
};
function readPreviewSources() {
  return Promise.all([
    queryInventory({ headers, body: { limit: 1 } }),
    readLibraryStatus({ headers, body: {} }),
  ]);
}

export default function ProductionBooks({
  instanceId,
  session,
  commands,
  visible,
  onFindInInventory,
}: {
  instanceId: string;
  session: InventorySession;
  commands: PolicyCommands | null;
  visible: boolean;
  onFindInInventory: (partNumber: string) => void;
}) {
  const journal = useMemo(
    () => new CommandJournal(instanceId, localStorage, 'service-book', validBookIntent),
    [instanceId],
  );
  const [scope, setScope] = useState('sales');
  const [units, setUnits] = useState('');
  const [pickedUnits, setPickedUnits] = useState<{
    numbers: string[];
    generation: string;
  } | null>(null);
  const [pickerVersion, setPickerVersion] = useState(0);
  const [forced, setForced] = useState('');
  const entered = useMemo(() => parseBookNumbers(units), [units]);
  const forcedParts = useMemo(() => parseBookNumbers(forced), [forced]);
  const chosen = pickedUnits?.numbers ?? entered.numbers;
  const inputError = entered.error ?? forcedParts.error;
  const [sections, setSections] = useState(initial);
  const [workTypes, setWorkTypes] = useState<Record<string, boolean> | null>(null);
  const [shipoutTypes, setShipoutTypes] = useState<Record<string, boolean> | null>(null);
  const registry = useContext(PartTypeRegistryContext)!;
  const registryState = useSyncExternalStore(registry.subscribe, registry.getSnapshot);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const checklistOption = useRef<HTMLInputElement>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [selectionOpen, setSelectionOpen] = useState(true);
  const selector = useRef<HTMLElement>(null);
  const unitField = useRef<HTMLInputElement>(null);
  const forceField = useRef<HTMLInputElement>(null);
  const [job, setJob] = useState<BookWorkResponse | null>(null);
  const [policyRefresh, setPolicyRefresh] = useState<BookPolicyRefresh | null>(null);
  const forceLayout = useRef<{
    jobId: string;
    selected: BookAction;
    layout: () => BookTreeLayout;
  } | null>(null);
  const [continuedLayout, setContinuedLayout] = useState<{
    jobId: string;
    layout: BookTreeLayout;
  } | null>(null);
  const [actor, setActor] = useState<BookContext | null>(null);
  const [recent, setRecent] = useState<string[]>([]);
  const [reopenId, setReopenId] = useState('');
  const [pending, setPending] = useState<RetainedCommand<Intent>[]>([]);
  useSessionWork('books', 'pending', pending.length);
  const [dismissed, setDismissed] = useState<string[]>([]);
  const [partDraft, setPartDraft] = useState<PolicyDraft | null>(null);
  const partLookup = useRef(0);
  if (!visible && partDraft) setPartDraft(null);
  const sequence = useRef(0);
  const openChecklist = useRef<OpenChecklist | null>(null);
  const refreshRead = useRef<AbortController | null>(null);
  useEffect(() => () => refreshRead.current?.abort(), []);
  const [typingUnits, setTypingUnits] = useState(false);
  const [previewVersion, setPreviewVersion] = useState(0);
  const previousAttempt = useRef(-1);
  const statusSupport = useRef({ wait: true, planned: true });
  const supportsCurrentLibrary = useRef(true);
  const admittedLibrary = useRef<{ jobId: string; library: PrepareBookBody['library'] } | null>(
    null,
  );
  const lastStatusRead = useRef<{ id: string; started: number; stage: string } | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewFailed, setPreviewFailed] = useState(false);
  const queuePreview = useCallback(() => {
    refreshRead.current?.abort();
    setPreviewFailed(false);
    setPreviewVersion(++sequence.current);
  }, []);
  // A typed prefix is a search, not a Book. Automatically commit an exact match;
  // Enter or leaving the field still accepts an explicitly entered list.
  useEffect(() => {
    if (!visible || !actor || !typingUnits) return;
    const ids = entered.numbers;
    if (ids.length !== 1) return;
    const [number] = ids;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      const request = {
        headers,
        body: { query: number, limit: 50, offset: 0 },
        signal: controller.signal,
      };
      try {
        let generation: string | undefined;
        if (scope === 'sales') {
          const { data } = await searchOpenSalesOrders(request);
          if (
            data?.contract === 'companion-v1' &&
            sameContext(actor, data.context) &&
            data.result.items.some((row) => row.sales_order.toUpperCase() === number)
          )
            generation = data.generation_id;
        } else {
          const matches = await searchBookRoots(number, actor, controller.signal);
          if (matches.items.some((row) => row.partno === number)) generation = matches.generation;
        }
        if (generation && !controller.signal.aborted) {
          setPickedUnits({ numbers: ids, generation });
          setTypingUnits(false);
          queuePreview();
        }
      } catch {
        // The explicit entry can still use the normal preview error/retry path.
      }
    }, 320);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [actor, scope, visible, entered, typingUnits, queuePreview]);
  const [warningsAccepted, acceptWarnings] = useState(false);
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const [message, setMessage] = useState('');
  const [restored, setRestored] = useState(false);
  const [restoreAttempt, setRestoreAttempt] = useState(0);
  const [selectionDirty, setSelectionDirty] = useState(false);
  const [editingForces, setEditingForces] = useState(false);
  useSessionWork(
    'books',
    !pending.length && (selectionDirty || (!job && (units.trim() || forced.trim())))
      ? 'draft'
      : null,
  );
  const {
    online,
    blocked: accessBlocked,
    access,
    view: inventoryView,
  } = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const sameActor = !!actor && !!inventoryView && sameContext(inventoryView.context, actor);
  const canAssignTypes =
    sameActor && !accessBlocked && hasPermission(inventoryView, access, 'assign_part_types');
  const currentRegistry =
    sameActor &&
    online &&
    !accessBlocked &&
    registryState &&
    sameContext(registryState.context, actor) &&
    BigInt(registryState.revision) >= BigInt(inventoryView.policy_revision)
      ? registryState
      : null;
  const partTypes = currentRegistry?.types;
  // Display the last verified choices while Settings reloads. Writes still need current types.
  const [lastRegistry, setLastRegistry] = useState(currentRegistry);
  if (currentRegistry?.types && lastRegistry !== currentRegistry) setLastRegistry(currentRegistry);
  const displayTypes =
    partTypes ??
    (sameActor &&
    !accessBlocked &&
    lastRegistry &&
    lastRegistry.role === inventoryView.role &&
    sameContext(lastRegistry.context, actor)
      ? lastRegistry.types
      : undefined);
  const waiting = job?.state === 'queued' || job?.state === 'running';
  const context = job?.context;
  const policyTree =
    policyRefresh &&
    job &&
    sameActor &&
    !accessBlocked &&
    sameContext(job.context, policyRefresh.from.context) &&
    (job.job_id === policyRefresh.from.job_id || job.job_id === policyRefresh.nextId)
      ? policyRefresh
      : null;
  const refreshingTypes = !!policyTree && (selectionDirty || !job?.reviewed);
  const shownBook = refreshingTypes ? policyTree.from : job;
  const preparationId = shownBook?.reviewed?.preparation_id;
  const previousPreparationId = policyTree?.from.reviewed?.preparation_id;
  const pendingForReview = useCallback(() => {
    if (!preparationId || !context || !commands) return null;
    return (
      commands
        .getSnapshot()
        .pending.find(
          ({ body }) =>
            body.book &&
            (body.book.preparation_id === preparationId ||
              body.book.preparation_id === previousPreparationId) &&
            sameContext(body.expected_context, context),
        ) ?? null
    );
  }, [commands, context, preparationId, previousPreparationId]);
  const pendingPolicyEdit = useSyncExternalStore(
    commands?.subscribe ?? noPolicySubscription,
    pendingForReview,
  );
  const retainEditOrigin = useEffectEvent((originId: string, commandId: string) => {
    // A queued replacement can already be in history while the operator edits a
    // visible row from its predecessor. Reopen that exact review after a lost reply.
    if (!policyTree) return;
    const origin = [shownBook, policyTree.from].find((book) => book?.job_id === originId);
    if (origin)
      void remember(origin, () => pendingForReview()?.id === commandId).catch(() =>
        setMessage(
          'The part change is retained. Reopen its original Book from history to recover it.',
        ),
      );
  });
  const refreshReviewedBook = useEffectEvent((edit: PolicyEdit, revision: string) => {
    if (!shownBook?.reviewed) return;
    setPartDraft(null);
    const types = new Map(policyTree?.types);
    if (edit.kind === 'classification')
      types.set(edit.part_number.trim().toUpperCase(), { type: edit.ticket_type, revision });
    if (edit.kind === 'classify-selection')
      for (const part of edit.part_numbers)
        types.set(part.trim().toUpperCase(), { type: edit.ticket_type, revision });
    setPolicyRefresh({
      from: shownBook,
      treeId: policyTree?.treeId ?? shownBook.job_id,
      nextId: policyTree?.nextId,
      selected: reviewScope,
      revision,
      types,
    });
    setSelectionDirty(true);
    setEditingForces(false);
    acceptWarnings(false);
    queuePreview();
  });
  useEffect(() => {
    if (!commands || !preparationId) return;
    let previous = pendingForReview();
    return commands.subscribe(() => {
      const {
        outcome,
        confirmedCommandId,
        lastApplied,
        message: resultMessage,
      } = commands.getSnapshot();
      if (
        previous &&
        outcome &&
        confirmedCommandId === previous.id &&
        (!selectionDirty || editingForces || refreshingTypes)
      ) {
        if (outcome === 'applied' && lastApplied?.id === previous.id)
          refreshReviewedBook(previous.body.edit, lastApplied.revision);
        else if (previous.body.edit.kind === 'classify-selection')
          setMessage(
            outcome === 'stale_revision'
              ? 'Part types changed before the assignment was applied. Choose the current type and try again.'
              : resultMessage,
          );
      }
      const pending = pendingForReview();
      if (pending?.body.book && pending.id !== previous?.id)
        retainEditOrigin(pending.body.book.preparation_id, pending.id);
      previous = pending;
    });
  }, [commands, editingForces, pendingForReview, preparationId, refreshingTypes, selectionDirty]);

  const restoreSelection = useCallback((captured: BookEditSelection, generation: string) => {
    const sales = captured.sales_order.length > 0;
    setScope(sales ? 'sales' : 'aerial');
    setUnits(bookNumbersText(sales ? captured.sales_order : captured.aerials));
    setTypingUnits(false);
    setPickedUnits({ numbers: sales ? captured.sales_order : captured.aerials, generation });
    const restored = { ...initial };
    for (const [key] of options) restored[key] = captured.sections[key] ?? initial[key];
    setSections(restored);
    setWorkTypes(captured.sections.work_orders ?? null);
    setShipoutTypes(captured.sections.shipout_types ?? null);
    setForced(bookNumbersText(captured.forced_work_order_part_numbers));
  }, []);

  useEffect(() => {
    const stop = new AbortController();
    void (async () => {
      try {
        const reply = await queryInventory({ headers, body: { limit: 1 }, signal: stop.signal });
        if (stop.signal.aborted) return;
        const { expected_context: actor, policy_revision } = readReportBasis(
          reply.data,
          instanceId,
        );
        registry.observe(actor, policy_revision);
        setActor(actor);
        setDismissed(readRecentBooks(actor, ':dismissed'));
        setPending(journal.load().filter((row) => sameContext(row.body.expected_context, actor)));
        const recent = readRecentBooks(actor);
        setRecent(recent);
        const saved = recent[0];
        if (saved && localStorage.getItem(`${recentBookKey(actor)}:cleared`) !== saved) {
          const current = await readServiceBook({
            headers,
            body: { job_id: saved, components: {} },
            signal: stop.signal,
          });
          if (stop.signal.aborted) return;
          checkBookAccess(current, actor, session.denyAccess);
          if (current.data) {
            const selected = requireJob(current.data, actor, saved);
            if (selected.reviewed?.components?.selection) {
              restoreSelection(selected.reviewed.components.selection, selected.generation_id);
            }
            setJob(selected);
          }
        }
      } catch (error) {
        if (!stop.signal.aborted)
          setMessage(error instanceof Error ? error.message : 'Book service is unavailable.');
      } finally {
        if (!stop.signal.aborted) setRestored(true);
      }
    })();
    return () => stop.abort();
  }, [instanceId, journal, registry, restoreAttempt, restoreSelection, session]);

  useEffect(() => {
    if (!actor) return;
    const key = recentBookKey(actor);
    const update = (event: StorageEvent) => {
      if (event.key === null || event.key === key) setRecent(readRecentBooks(actor));
      if (event.key === null || event.key === key + ':dismissed')
        setDismissed(readRecentBooks(actor, ':dismissed'));
      if (event.key === null || journal.ownsKey(event.key)) {
        try {
          setPending(journal.load().filter((row) => sameContext(row.body.expected_context, actor)));
        } catch {
          setMessage(
            'The saved Book requests could not be read. Reopen Companion to check recovery.',
          );
        }
      }
    };
    window.addEventListener('storage', update);
    return () => window.removeEventListener('storage', update);
  }, [actor, journal]);

  useEffect(() => {
    if (!waiting || !context || !job) return;
    const stop = new AbortController();
    const id = job.job_id;
    const preparing = job.operation === 'prepare';
    const stage = job.planned_components ? 'completion' : 'components';
    const previous = lastStatusRead.current;
    const delay = preparing
      ? previous?.id === id && previous.stage === stage
        ? Math.max(0, previous.started + 400 - performance.now())
        : 0
      : 800;
    const timer = setTimeout(() => {
      lastStatusRead.current = { id, started: performance.now(), stage };
      void readBookProgress(job, statusSupport.current, stop.signal, session.denyAccess)
        .then((result) => {
          if (!stop.signal.aborted) setJob((previous) => updateBookProgress(previous, result));
        })
        .catch(() => {
          if (!stop.signal.aborted) {
            setJob((previous) =>
              previous?.job_id === id && previous.planned_components
                ? { ...previous, planned_components: null }
                : previous,
            );
            setMessage('Book status is unavailable. Use Check status to reconnect.');
          }
        });
    }, delay);
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [context, job, waiting, session]);

  async function run(action: () => Promise<unknown>, preview?: number) {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    if (preview !== undefined) setPreviewBusy(true);
    setMessage('');
    try {
      await action();
    } catch (error) {
      if (preview === undefined || preview === sequence.current) {
        setMessage(error instanceof Error ? error.message : 'The Book action failed.');
        if (preview !== undefined) setPreviewFailed(true);
      }
    } finally {
      active.current = false;
      setPreviewBusy(false);
      setBusy(false);
    }
  }

  async function send(command: RetainedCommand<Intent>, recovering = false, preview?: number) {
    const { kind, ...body } = command.body;
    const options = { headers: { ...headers, 'X-PCMRP-Command-Id': command.id } };
    const reply =
      kind === 'prepare'
        ? await prepareServiceBook({ ...options, body: body as PrepareBookBody })
        : await generateServiceBook({ ...options, body: body as GenerateBookBody });
    if (command.body.kind === 'prepare' && command.body.check_current_library) {
      const status = reply.response?.status;
      const unsupported = status === 400 || status === 422;
      if (
        unsupported ||
        (status === 409 &&
          record(reply.error) &&
          'reason' in reply.error &&
          reply.error.reason === 'stale_basis')
      ) {
        if (unsupported) supportsCurrentLibrary.current = false;
        journal.acknowledge(command.id);
        setPending((old) => old.filter((row) => row.id !== command.id));
        throw new BookBasisChanged('The Book inputs changed. Prepare the current selection again.');
      }
    }
    if (reply.response?.status === 409 && record(reply.error) && 'reason' in reply.error) {
      journal.acknowledge(command.id);
      setPending((old) => old.filter((row) => row.id !== command.id));
      throw new Error('The Book source or preparation changed. Prepare again.');
    }
    checkBookAccess(reply, body.expected_context, session.denyAccess);
    const next = requireJob(reply.data, body.expected_context);
    if (next.operation !== kind)
      throw new Error('The service returned a different Book operation.');
    const current = () => preview === undefined || preview === sequence.current;
    if (
      recovering &&
      policyTree &&
      sameBookAction(policyTree.selected, command.body) &&
      BigInt(next.policy_revision) < BigInt(policyTree.revision)
    ) {
      // This recovers an earlier admission whose reply was lost while another edit
      // was confirmed. Its receipt clears the journal; only the latest review can print.
      journal.acknowledge(command.id);
      setPending((old) => old.filter((row) => row.id !== command.id));
      queuePreview();
      return;
    }
    if (current()) await remember(next, () => current() && !(policyTree && pendingForReview()));
    journal.acknowledge(command.id);
    setPending((old) => old.filter((row) => row.id !== command.id));
    if (!current()) return;
    if (command.body.kind === 'prepare') {
      admittedLibrary.current = { jobId: next.job_id, library: command.body.library };
    }
    setPolicyRefresh((prior) =>
      prior &&
      command.body.kind === 'prepare' &&
      (prior.from.job_id === job?.job_id || prior.nextId === job?.job_id) &&
      sameBookAction(prior.selected, command.body) &&
      sameContext(prior.from.context, next.context) &&
      prior.from.generation_id === next.generation_id &&
      BigInt(next.policy_revision) >= BigInt(prior.revision)
        ? { ...prior, nextId: next.job_id }
        : null,
    );
    // A changed ticket selection can keep its branch positions while the new job reads fresh pages.
    const prior = forceLayout.current;
    if (
      editingForces &&
      prior &&
      prior.jobId === job?.job_id &&
      sameBookAction(prior.selected, command.body) &&
      sameContext(job.context, next.context) &&
      job.generation_id === next.generation_id &&
      job.policy_revision === next.policy_revision &&
      job.business_date === next.business_date
    ) {
      setContinuedLayout({ jobId: next.job_id, layout: prior.layout() });
    } else {
      setContinuedLayout(null);
    }
    forceLayout.current = null;
    if (recovering) {
      if (command.body.kind === 'prepare') {
        const draft = command.body;
        restoreSelection(
          {
            sales_order: draft.sales_order ?? [],
            aerials: draft.aerials ?? [],
            sections: draft.sections,
            forced_work_order_part_numbers: draft.forced_work_order_part_numbers ?? [],
          },
          draft.generation_id,
        );
      } else {
        resetInputs();
      }
    }
    setJob(next);
    setEditingForces(false);
    acceptWarnings(false);
    setSelectionDirty(false);
  }

  function remember(current: BookWorkResponse, relevant = () => true) {
    const key = recentBookKey(current.context);
    return navigator.locks.request(key, () => {
      if (!relevant()) return;
      const saved = [
        current.job_id,
        ...readRecentBooks(current.context).filter((id) => id !== current.job_id),
      ].slice(0, 32);
      localStorage.setItem(key, JSON.stringify(saved));
      localStorage.removeItem(`${key}:cleared`);
      setRecent(saved);
    });
  }

  async function reopen(id = reopenId.trim()) {
    if (!actor || !documentIdentity.test(id)) throw new Error('Enter a valid Book job ID.');
    const reply = await readServiceBook({ headers, body: { job_id: id, components: {} } });
    checkBookAccess(reply, actor, session.denyAccess);
    const selected = requireJob(reply.data, actor, id);
    setPolicyRefresh(null);
    if (selected.reviewed?.components?.selection) {
      restoreSelection(selected.reviewed.components.selection, selected.generation_id);
    } else {
      resetInputs();
    }
    await remember(selected);
    setJob(selected);
    setEditingForces(false);
    setReopenId('');
    acceptWarnings(false);
    setSelectionDirty(false);
  }

  async function submit(body: Intent, preview?: number) {
    // Reserve synchronously inside a device-wide lock; release it before the service call.
    const command = await navigator.locks.request(
      `pcmrp-service:v1:${instanceId}:book-admission`,
      () => {
        if (preview !== undefined && preview !== sequence.current) return null;
        if (preview !== undefined && policyRefresh) {
          const { blocked, view, access } = session.getSnapshot();
          if (
            blocked ||
            !view ||
            !sameContext(view.context, body.expected_context) ||
            !hasPermission(view, access, 'assign_part_types')
          )
            throw new Error('Book access changed.');
        }
        const unresolved = journal
          .load()
          .filter((row) => sameContext(row.body.expected_context, body.expected_context));
        if (unresolved.some((row) => sameBookAction(row.body, body))) {
          setPending(unresolved);
          throw new Error(
            'This Book request is awaiting confirmation. Recover the original request to continue.',
          );
        }
        return journal.retain(body);
      },
    );
    if (!command) return;
    setPending((old) => [...old, command]);
    await send(command, false, preview);
  }

  const prepare = (version: number) =>
    run(async () => {
      if (pendingForReview() && !selectionDirty)
        throw new Error(
          'Confirm the pending shared policy change before reviewing this Book again.',
        );
      if (inputError) throw new Error(inputError);
      if (!chosen.length || chosen.length > 500)
        throw new Error('Enter 1 to 500 Sales Orders or aerial part numbers.');
      const request = (
        basis: ReportBasis,
        types: PartType[],
        library: PrepareBookBody['library'],
        guard = false,
      ) => {
        const configuration: BookSections = { ...sections };
        configuration.work_orders = bookTypeChoices(types, 'is_work_order', workTypes);
        configuration.shipout_types = bookTypeChoices(types, 'show_in_shipout', shipoutTypes);
        return submit(
          {
            kind: 'prepare',
            ...basis,
            ...(scope === 'sales' ? { sales_order: chosen } : { aerials: chosen }),
            sections: configuration,
            forced_work_order_part_numbers: forcedParts.numbers,
            library,
            ...(guard && { check_current_library: true }),
          },
          version,
        );
      };
      const last = admittedLibrary.current;
      const palette = registry.getSnapshot();
      if (
        supportsCurrentLibrary.current &&
        job?.reviewed &&
        (!policyRefresh || BigInt(job.policy_revision) >= BigInt(policyRefresh.revision)) &&
        last?.jobId === job.job_id &&
        actor &&
        sameContext(job.context, actor) &&
        palette?.types &&
        sameContext(palette.context, actor) &&
        palette.revision === job.policy_revision &&
        pickedUnits?.generation === job.generation_id
      ) {
        try {
          await request(
            {
              expected_context: job.context,
              generation_id: job.generation_id,
              policy_revision: job.policy_revision,
              business_date: job.business_date,
            },
            palette.types,
            last.library,
            true,
          );
          return;
        } catch (error) {
          if (!(error instanceof BookBasisChanged)) throw error;
          if (sequence.current !== version) return;
        }
      }
      const validateBasis = (data: unknown) => {
        const basis = readReportBasis(data, instanceId);
        if (!actor || !sameContext(actor, basis.expected_context))
          throw new Error(
            'Your sign-in changed. Restart Companion before reviewing this selection.',
          );
        return basis;
      };
      const inputs = async () => {
        if (!policyRefresh || !actor) return readPreviewSources();
        const controller = new AbortController();
        refreshRead.current = controller;
        try {
          return await readConfirmedBookSources(
            session,
            actor,
            policyRefresh.revision,
            () => sequence.current === version,
            controller.signal,
          );
        } finally {
          refreshRead.current = null;
        }
      };
      const [source, library] = await inputs();
      if (actor) {
        checkBookAccess(source, actor, session.denyAccess);
        checkBookAccess(library, actor, session.denyAccess);
      }
      let basis = validateBasis(source.data);
      if (sequence.current !== version) return;
      let policy = await registry.readTypes(basis.expected_context, basis.policy_revision);
      if (sequence.current !== version) return;
      if (basis.policy_revision !== policy.revision) {
        basis = validateBasis((await queryInventory({ headers, body: { limit: 1 } })).data);
        policy = await registry.readTypes(basis.expected_context, basis.policy_revision);
        if (sequence.current !== version) return;
        if (basis.policy_revision !== policy.revision)
          throw new Error(
            'Shared Settings changed again while loading the preview. Retry the preview.',
          );
      }
      if (pickedUnits && pickedUnits.generation !== basis.generation_id) {
        setPolicyRefresh(null);
        setPickerVersion((value) => value + 1);
        setUnits('');
        setPickedUnits(null);
        throw new Error(
          scope === 'sales'
            ? 'Open orders changed. Select the orders again from the current list.'
            : 'The part catalog changed. Select an aerial from the current list.',
        );
      }
      if (policyRefresh && BigInt(basis.policy_revision) < BigInt(policyRefresh.revision))
        throw new Error('The current part types are not available yet. Retry the preview.');
      if (
        !validLibraryStatus(library.data, instanceId) ||
        !sameContext(library.data.context, basis.expected_context)
      )
        throw new Error('The drawing library status is unavailable.');
      await request(
        basis,
        policy.types,
        library.data.resource_id && library.data.generation_id
          ? { resource_id: library.data.resource_id, generation_id: library.data.generation_id }
          : null,
      );
    }, version);

  const generate = (mode: 'pdf' | 'print') =>
    run(async () => {
      if (
        !job?.reviewed ||
        !online ||
        accessBlocked ||
        pendingForReview() ||
        selectionDirty ||
        !bookWarningsAccepted(job.reviewed, warningsAccepted)
      )
        throw new Error('Review this Book and confirm its warnings before generating.');
      await submit({
        kind: 'generate',
        expected_context: job.context,
        preparation_id: job.reviewed.preparation_id,
        accepted_warning_ids: job.reviewed.warning_ids,
        delivery_mode: mode,
      });
    });

  const file = (action: 'open' | 'save', selection: ReportSelection) =>
    run(async () => {
      const retained = await sidecarCall<{ available: boolean }>(
        'service.books.download',
        selection,
      );
      if (retained.available !== true) throw new Error('The Book PDF could not be downloaded.');
      const receipt = await sidecarCall<Record<string, boolean>>(
        `service.books.${action}`,
        selection,
      );
      const field = action === 'save' ? 'saved' : 'launched';
      if (typeof receipt?.[field] !== 'boolean' || (action === 'open' && !receipt.launched))
        throw new Error('The desktop could not confirm the Book file action.');
      setMessage(
        action === 'open'
          ? 'Opened the Book PDF.'
          : receipt.saved
            ? 'Saved the Book PDF.'
            : 'Save cancelled.',
      );
    });

  const blocked = busy || waiting || !restored;
  function resetInputs(preservePicker = false) {
    setTypingUnits(false);
    setUnits('');
    setPickedUnits(null);
    setForced('');
    if (!preservePicker) setPickerVersion((previous) => previous + 1);
  }
  function clearSelection({ preservePicker = false } = {}) {
    if (!actor || (active.current && !previewBusy) || !restored) return;
    refreshRead.current?.abort();
    sequence.current++;
    setPolicyRefresh(null);
    setPartDraft(null);
    setPreviewFailed(false);
    resetInputs(preservePicker);
    setJob(null);
    setEditingForces(false);
    setSelectionDirty(false);
    setReopenId('');
    acceptWarnings(false);
    setMessage('');
    void (async () => {
      const key = recentBookKey(actor);
      try {
        await navigator.locks.request(key, () => {
          // Keep the Book in history while remembering that the workspace was cleared.
          const latest = readRecentBooks(actor)[0];
          if (latest) localStorage.setItem(`${key}:cleared`, latest);
        });
      } catch {
        setMessage(
          'Selection cleared. Device storage could not save the empty workspace for the next launch.',
        );
      }
    })();
  }
  const edit = (action: () => void, queue = true) => {
    setPolicyRefresh(null);
    action();
    setEditingForces(false);
    setSelectionDirty(true);
    acceptWarnings(false);
    if (queue) queuePreview();
    else {
      sequence.current++;
      setPreviewFailed(false);
    }
  };
  function editPart(number: string, capturedInInventory = false) {
    if (!preparationId || !actor || !inventoryView || !canAssignTypes || !online) return;
    const trigger = document.activeElement;
    const lookup = ++partLookup.current;
    const book = { preparation_id: preparationId, part_number: number };
    const loadDetails = () => loadPartDraft(number, actor, session, book, session.denyAccess);
    const base = {
      id: crypto.randomUUID(),
      book,
      policyRevision: policyTree?.revision ?? inventoryView.policy_revision,
      returnFocus: trigger instanceof HTMLElement ? trigger : undefined,
    };
    if (capturedInInventory && shownBook?.generation_id === inventoryView.generation_id) {
      // The signed review already identifies this component. Classification only
      // needs the current shared policy, whose read has its own native request slot.
      setPartDraft({
        ...base,
        view: inventoryView,
        part: { partno: number },
      });
    } else {
      // Older Books and BOM entries without a captured Inventory match still
      // need to look up the part. This read needn't own the Book admission lane.
      const relevant = () =>
        lookup === partLookup.current &&
        (!(trigger instanceof HTMLElement) || trigger.getClientRects().length > 0);
      void loadDetails()
        .then((draft) => {
          if (relevant()) setPartDraft({ ...draft, ...base });
        })
        .catch(() => {
          if (relevant()) setMessage('The part could not be opened in current Inventory.');
        });
    }
  }
  const originals = job?.delivery?.originals;
  const artifact = originals?.[0]?.artifact;
  const selection =
    job && validDocumentOriginal(artifact)
      ? { context: job.context, job_id: job.job_id, artifact }
      : null;
  const orderSearch = useContext(WorkspaceVisitContext)?.bookSearch;
  const [lastOrderSearch, setLastOrderSearch] = useState<number>();
  const [lookupOrder, setLookupOrder] = useState<{ number: string; version: number }>();
  if (visible && restored && !busy && orderSearch && lastOrderSearch !== orderSearch.request) {
    setLastOrderSearch(orderSearch.request);
    setSelectionOpen(true);
    if (scope === 'aerial' && (chosen.length || units.trim() || job)) {
      setMessage(
        'Order ' +
          orderSearch.number +
          ' found. Your aerial selection is still open. Switch to Sales Order when you are ready.',
      );
    } else {
      setScope('sales');
      setPickerVersion(pickerVersion + 1);
      setLookupOrder({ number: orderSearch.number, version: pickerVersion + 1 });
    }
  }
  const reviewScope: BookAction =
    scope === 'sales'
      ? { kind: 'prepare', sales_order: chosen }
      : { kind: 'prepare', aerials: chosen };
  const pendingReview = pending.some(({ body }) => sameBookAction(body, reviewScope));
  const pendingOutput = pending.some(
    ({ body }) => body.kind === 'generate' && body.preparation_id === job?.reviewed?.preparation_id,
  );
  const startPreview = useEffectEvent((version: number) => {
    if (version !== sequence.current || active.current || previousAttempt.current === version)
      return;
    previousAttempt.current = version;
    void prepare(version);
  });
  useEffect(() => {
    if (
      !visible ||
      !restored ||
      !actor ||
      !selectionDirty ||
      inputError ||
      !chosen.length ||
      !previewVersion ||
      busy ||
      pendingReview ||
      pendingPolicyEdit ||
      partDraft
    )
      return;
    // Let the initial series of picks settle before admitting a Book. Changes to
    // an already reviewed Book can start on the next frame. Read the source at
    // admission so a publication during the selection is observed.
    const delay = pickedUnits && preparationId ? 0 : 200;
    const timer = window.setTimeout(() => startPreview(previewVersion), delay);
    return () => clearTimeout(timer);
  }, [
    visible,
    restored,
    actor,
    selectionDirty,
    inputError,
    chosen.length,
    pickedUnits,
    preparationId,
    previewVersion,
    busy,
    pendingReview,
    pendingPolicyEdit,
    partDraft,
  ]);
  function selectUnits(values: string[], generation?: string) {
    if (values.length > 500) {
      setMessage('Choose up to 500 different numbers. Your previous selection is unchanged.');
      return;
    }
    setTypingUnits(false);
    if (!values.length) {
      clearSelection({ preservePicker: true });
      return;
    }
    edit(() => {
      if (pickedUnits && pickedUnits.generation !== generation) {
        setUnits('');
        setPickedUnits(null);
        setMessage('The source changed. Choose from the current list.');
      } else {
        setUnits(bookNumbersText(values));
        setPickedUnits(generation ? { numbers: values, generation } : null);
      }
    });
  }
  function showEntry(field: 'numbers' | 'find' | 'force') {
    if (field === 'force') setOptionsOpen(true);
    else setSelectionOpen(true);
    requestAnimationFrame(() => {
      if (field === 'force') forceField.current?.focus();
      else if (field === 'numbers') unitField.current?.focus();
      else if (scope === 'sales')
        selector.current?.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
      else {
        const button = selector.current?.querySelector<HTMLButtonElement>('.lookup-trigger');
        button?.focus();
        button?.click();
      }
    });
  }
  function enterUnits(value: string) {
    edit(() => {
      setTypingUnits(true);
      setUnits(value);
      setPickedUnits(null);
    }, false);
  }
  function dismissWarning(id: string) {
    if (!actor) return;
    const key = recentBookKey(actor) + ':dismissed';
    void navigator.locks
      .request(key, () => {
        const ids = [...new Set([...readRecentBooks(actor, ':dismissed'), id])].filter((item) =>
          pending.some((command) => command.id === item),
        );
        localStorage.setItem(key, JSON.stringify(ids));
        setDismissed(ids);
        setMessage('');
      })
      .catch(() => setMessage('The warning could not be dismissed on this device.'));
  }
  function recoverWarning(row: RetainedCommand<Intent>) {
    sequence.current++;
    void run(() => send(row, true));
  }
  const hiddenWarnings = pending.filter((row) => dismissed.includes(row.id));
  const treeId = policyTree?.treeId ?? shownBook?.job_id;
  const showReview = shownBook?.reviewed && (!selectionDirty || editingForces || refreshingTypes);
  const showPlan =
    !!job?.planned_components &&
    job.state === 'running' &&
    job.operation === 'prepare' &&
    !selectionDirty &&
    online &&
    !accessBlocked &&
    actor &&
    sameContext(job.context, actor);
  const selectionScope =
    visible &&
    commands &&
    canAssignTypes &&
    showReview &&
    (!selectionDirty || refreshingTypes) &&
    treeId &&
    context &&
    sameContext(context, actor)
      ? JSON.stringify([context.instance_id, context.actor_sid, treeId])
      : null;
  const typeSelection = usePartTypeSelection(selectionScope);
  const typeControlsDisabled =
    !online ||
    !canAssignTypes ||
    !!pendingPolicyEdit ||
    !restored ||
    (blocked && !(refreshingTypes && (previewBusy || waiting)));
  const bulkRevision = policyTree?.revision;
  const bulkRegistry =
    currentRegistry && (!bulkRevision || BigInt(currentRegistry.revision) >= BigInt(bulkRevision))
      ? currentRegistry
      : null;
  const needBulkRegistry =
    !!selectionScope && !!typeSelection.parts.length && !!bulkRevision && !bulkRegistry;
  useEffect(() => {
    if (needBulkRegistry && actor && bulkRevision && online) registry.observe(actor, bulkRevision);
  }, [needBulkRegistry, actor, bulkRevision, online, registry]);
  const buildDisabled =
    blocked ||
    !online ||
    refreshingTypes ||
    !!pendingPolicyEdit ||
    pendingReview ||
    pendingOutput ||
    selectionDirty ||
    (!!job?.reviewed && !bookWarningsAccepted(job.reviewed, warningsAccepted));
  const sectionCount = options.filter(([key]) => sections[key]).length;
  const optionsDisabled = !restored || (busy && !previewBusy) || !partTypes;
  const selectionDisabled = !actor || !restored || (busy && !previewBusy);
  const pickerDisabled = selectionDisabled || (waiting && job?.operation === 'generate');
  const showingOutput = !selectionDirty && job?.operation === 'generate';
  const busyMessage =
    refreshingTypes && !previewFailed && !job?.error
      ? 'Updating Book…'
      : waiting && !selectionDirty
        ? job.operation === 'prepare'
          ? showPlan
            ? 'Checking drawings and checklists…'
            : 'Reviewing Book…'
          : 'Building Book…'
        : null;
  const offlineBook = !online && !!inventoryView && !accessBlocked;
  const updatingBook = refreshingTypes && !!busyMessage;
  // Keep the controls above the retained tree in flow. Changing the key cancels
  // open inspections as soon as their Book is no longer current.
  const canInspect = online && !selectionDirty && !refreshingTypes;
  const reviewTools = visible &&
    sameActor &&
    !accessBlocked &&
    shownBook?.state === 'completed' &&
    sameContext(shownBook.context, actor) && (
      <BookReviewTools
        key={`review-tools:${shownBook.job_id}:${canInspect}`}
        book={shownBook}
        canInspect={canInspect}
        disabled={busy || !restored}
        onAccessLost={session.denyAccess}
        openReview={(id) => void run(() => reopen(id))}
        openOriginal={
          showingOutput && selection ? (target) => openChecklist.current?.(target) : undefined
        }
      />
    );
  const checkStatus = waiting && (
    <button
      className="book-text-btn"
      disabled={busy}
      onClick={() =>
        void run(async () => {
          const reply = await readServiceBook({
            headers,
            body: {
              job_id: job.job_id,
              ...(job.operation === 'prepare' && { components: {} }),
              ...(job.planned_components && { wait_for: 'completion' }),
            },
          });
          checkBookAccess(reply, job.context, session.denyAccess);
          const next = requireJob(reply.data, job.context, job.job_id);
          if (!sameBookBasis(job, next)) throw new Error('The Book basis changed.');
          setJob((current) => updateBookProgress(current, next));
        })
      }
    >
      Check status
    </button>
  );
  return (
    <div className="book-builder">
      <PageHeader
        icon={BookOpen}
        title="Book Builder"
        actions={
          <>
            <button
              type="button"
              className="book-btn book-btn-quiet"
              aria-expanded={selectionOpen}
              aria-controls="book-selection-panel"
              onClick={() => setSelectionOpen(!selectionOpen)}
            >
              {selectionOpen ? (
                <PanelLeftClose size={15} aria-hidden="true" />
              ) : (
                <PanelLeftOpen size={15} aria-hidden="true" />
              )}
              {selectionOpen ? 'Hide selection' : 'Show selection'}
            </button>
            <button
              type="button"
              className="book-btn book-btn-quiet"
              aria-expanded={historyOpen}
              aria-controls="book-history"
              disabled={!actor}
              onClick={() => setHistoryOpen(!historyOpen)}
            >
              <History size={15} aria-hidden="true" />
              Book history
            </button>
          </>
        }
      />
      {visible && !accessBlocked && (
        <RecoveryTarget
          context={actor}
          workflow="books"
          selected={job?.job_id}
          online={online && sameActor}
          original={
            selection && !selectionDirty && job?.delivery?.delivery_mode === 'print'
              ? () => selection
              : undefined
          }
          bookPages={originals ?? undefined}
          open={(id) => {
            setHistoryOpen(true);
            if (id) setReopenId(id);
          }}
        />
      )}
      {historyOpen && actor && (
        <section className="book-history" id="book-history" aria-label="Book history">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void run(reopen);
            }}
          >
            <label className="book-field">
              Reopen a Book job
              <input
                className="book-input"
                list="recent-book-jobs"
                autoComplete="off"
                placeholder="Choose a recent job or enter its ID"
                value={reopenId}
                onChange={(event) => setReopenId(event.target.value)}
              />
              <datalist id="recent-book-jobs">
                {recent.map((id) => (
                  <option key={id} value={id} />
                ))}
              </datalist>
            </label>
            <button className="book-btn" disabled={busy || !restored || !reopenId.trim()}>
              Open job
            </button>
          </form>
          {job && (
            <p>
              Current job <code className="select-all">{job.job_id}</code>
            </p>
          )}
          {hiddenWarnings.map((row) => (
            <div key={row.id} className="book-notice">
              <span>{recoveryLabel(row.body)}</span>
              <RecoveryHelp topic="book-reply" />
              <button
                className="book-text-btn"
                disabled={blocked}
                onClick={() => recoverWarning(row)}
              >
                Recover Book {row.body.kind === 'prepare' ? 'preparation' : 'generation'}
              </button>
            </div>
          ))}
        </section>
      )}
      <div className="book-body" data-selection-open={selectionOpen}>
        <aside
          ref={selector}
          className="book-selection"
          id="book-selection-panel"
          aria-label="Book selection"
          hidden={!selectionOpen}
        >
          <fieldset disabled={pickerDisabled} className="book-selector-fields">
            <legend className="sr-only">Book selection</legend>
            <label className="book-field book-select-scope">
              Select by
              <select
                className="book-input"
                value={scope}
                onChange={(event) => {
                  clearSelection();
                  setScope(event.target.value);
                }}
              >
                <option value="sales">Sales Order</option>
                <option value="aerial">Aerial part number</option>
              </select>
            </label>
            {scope === 'sales' && actor && (
              <OpenOrderPicker
                key={'OpenOrderPicker:' + pickerVersion}
                initialQuery={
                  lookupOrder?.version === pickerVersion ? lookupOrder.number : undefined
                }
                context={actor}
                selected={chosen}
                onSelect={selectUnits}
              />
            )}
            {scope === 'aerial' && actor && (
              <BookAerialPicker
                key={'BookAerialPicker:' + pickerVersion}
                visible={visible}
                context={actor}
                selected={chosen}
                onSelect={selectUnits}
              />
            )}
            <div className="book-direct-input">
              <label className="book-field">
                {scope === 'sales' ? 'Selected sales orders' : 'Selected aerials'}
                <input
                  className="book-input"
                  aria-label="Order or part numbers"
                  ref={unitField}
                  aria-invalid={!!entered.error}
                  aria-describedby={entered.error ? 'book-number-error' : 'book-number-help'}
                  placeholder="Select above or paste numbers"
                  value={units}
                  onChange={(event) => enterUnits(event.target.value)}
                  onPaste={(event) => pasteBookLines(event, enterUnits)}
                  onBlur={() => {
                    if (!typingUnits) return;
                    setTypingUnits(false);
                    if (units.trim()) queuePreview();
                    else clearSelection({ preservePicker: true });
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.nativeEvent.isComposing && !entered.error)
                      event.currentTarget.blur();
                  }}
                />
              </label>
              <p className="book-input-hint" id="book-number-help">
                Separate numbers with commas or spaces. Quote a number that contains either.
              </p>
            </div>
          </fieldset>
          {chosen.length ? (
            <BookSelectedNumbers
              key={scope}
              numbers={chosen}
              sales={scope === 'sales'}
              disabled={pickerDisabled}
              clearDisabled={selectionDisabled}
              clear={() => {
                clearSelection();
                showEntry('numbers');
              }}
              remove={(values) => {
                selectUnits(values, pickedUnits?.generation);
                if (!values.length) showEntry('numbers');
              }}
            />
          ) : (
            (job || units.trim() || forced.trim()) && (
              <div className="book-selected-count px-4 pb-3">
                <span>
                  {job ? 'Current Book' : units.trim() ? 'Selection' : 'Work Order choices'}
                </span>
                <button
                  className="book-text-btn"
                  type="button"
                  disabled={selectionDisabled}
                  onClick={() => {
                    clearSelection();
                    showEntry('numbers');
                  }}
                >
                  Clear selection
                </button>
              </div>
            )
          )}
        </aside>
        <div className="book-workspace">
          <div className="book-toolbar">
            <button
              type="button"
              className="book-btn"
              aria-expanded={optionsOpen}
              aria-controls="book-options"
              onClick={() => setOptionsOpen(!optionsOpen)}
            >
              <Settings2 size={15} aria-hidden="true" />
              Book options
            </button>
            {offlineBook || updatingBook || pendingPolicyEdit ? (
              <span className="book-refresh-status" role="status">
                {offlineBook
                  ? shownBook
                    ? 'Service disconnected. Showing the last Book data.'
                    : 'Service disconnected. Reconnect to load a Book.'
                  : pendingPolicyEdit
                    ? 'Awaiting part change confirmation.'
                    : 'Updating Book… Showing previous quantities.'}
                {updatingBook && checkStatus}
              </span>
            ) : showingOutput ? (
              <span className="book-section-count">Options apply to your next preview.</span>
            ) : (
              <span className="book-section-count">
                {sectionCount} of {options.length} sections
              </span>
            )}
            {!showingOutput && (
              <button
                type="button"
                className="book-btn book-checklist-shortcut"
                aria-controls="book-options"
                disabled={optionsDisabled}
                onClick={() => {
                  setOptionsOpen(true);
                  requestAnimationFrame(() => checklistOption.current?.focus());
                }}
              >
                <ClipboardList size={16} aria-hidden="true" />
                Production checklist
                <strong>{sections.checklist ? 'On for aerials' : 'Off'}</strong>
              </button>
            )}
          </div>
          <div className="book-workspace-scroll">
            <fieldset
              className="book-options"
              id="book-options"
              hidden={!optionsOpen}
              disabled={optionsDisabled}
            >
              <legend className="sr-only">Book options</legend>
              <div className="book-checklist-choice">
                <label>
                  <input
                    ref={checklistOption}
                    type="checkbox"
                    checked={sections.checklist}
                    aria-describedby="book-checklist-help"
                    onChange={(event) =>
                      edit(() => setSections({ ...sections, checklist: event.target.checked }))
                    }
                  />
                  Production checklist
                </label>
                <p id="book-checklist-help">
                  {sections.checklist
                    ? 'Each aerial needs a matching template. Kits and part orders skip this section.'
                    : 'This preview will omit all production checklists, including those for aerials.'}
                </p>
              </div>
              <fieldset className="book-option-group">
                <legend>Sections</legend>
                <div className="book-option-checks">
                  {options
                    .filter(([key]) => key !== 'checklist')
                    .map(([key, label]) => (
                      <label key={key}>
                        <input
                          type="checkbox"
                          checked={sections[key]}
                          onChange={(event) =>
                            edit(() => setSections({ ...sections, [key]: event.target.checked }))
                          }
                        />
                        {label}
                      </label>
                    ))}
                </div>
              </fieldset>
              {(
                [
                  [
                    'Work order types',
                    displayTypes && bookTypeChoices(displayTypes, 'is_work_order', workTypes),
                    setWorkTypes,
                  ],
                  [
                    'Shipout types',
                    displayTypes && bookTypeChoices(displayTypes, 'show_in_shipout', shipoutTypes),
                    setShipoutTypes,
                  ],
                ] as const
              ).map(
                ([label, values, setValues]) =>
                  values &&
                  Object.keys(values).length > 0 && (
                    <fieldset key={label} className="book-option-group">
                      <legend>{label}</legend>
                      <div className="book-option-checks">
                        {Object.entries(values).map(([name, checked]) => (
                          <label key={name}>
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(event) =>
                                edit(() => setValues({ ...values, [name]: event.target.checked }))
                              }
                            />
                            <PartTypeBadge typeName={name} partTypes={displayTypes} />
                          </label>
                        ))}
                      </div>
                    </fieldset>
                  ),
              )}
              <label className="book-field book-force-field">
                Force WO for part numbers
                <input
                  className="book-input"
                  placeholder="Part numbers"
                  ref={forceField}
                  aria-label="Force WO for part numbers"
                  aria-invalid={!!forcedParts.error}
                  aria-describedby={forcedParts.error ? 'book-force-error' : 'book-force-help'}
                  value={forced}
                  onPaste={(event) =>
                    pasteBookLines(event, (value) => edit(() => setForced(value)))
                  }
                  onChange={(event) => edit(() => setForced(event.target.value))}
                />
                <span id="book-force-help" className="book-input-hint">
                  Include eligible Work Orders even at zero net need. Quote a part with spaces or
                  commas.
                </span>
              </label>
            </fieldset>
            {visible &&
              restored &&
              !showingOutput &&
              !typingUnits &&
              chosen.length > 0 &&
              chosen.length <= 500 &&
              sameActor &&
              !accessBlocked &&
              actor &&
              inventoryView && (
                <BookReadiness
                  key={JSON.stringify([
                    actor.instance_id,
                    actor.actor_sid,
                    scope,
                    chosen,
                    pickedUnits?.generation,
                    inventoryView.generation_id,
                    inventoryView.policy_revision,
                    inventoryView.result.planning.as_of_date,
                  ])}
                  context={actor}
                  selection={{ scope: scope === 'sales' ? 'sales' : 'aerial', numbers: chosen }}
                  generation={pickedUnits?.generation}
                  online={online}
                  automatic={selectionDirty}
                  onAccessLost={session.denyAccess}
                />
              )}
            {restored && currentRegistry?.failed && (
              <aside aria-label="Book part types unavailable" className="book-notice book-warning">
                <AlertTriangle size={17} aria-hidden="true" />
                <div>
                  <p>
                    Current shared part types are unavailable. Reload them before reviewing a new
                    Book.
                  </p>
                  <button
                    className="book-text-btn"
                    disabled={busy}
                    onClick={() => {
                      setOptionsOpen(true);
                      void run(() =>
                        registry.read(currentRegistry.context, currentRegistry.revision),
                      );
                    }}
                  >
                    Reload Book part types
                  </button>
                </div>
              </aside>
            )}
            {restored && !actor && (
              <button
                className="book-btn"
                onClick={() => {
                  setRestored(false);
                  setMessage('');
                  setRestoreAttempt((attempt) => attempt + 1);
                }}
              >
                Reconnect to Book Builder
              </button>
            )}
            {partTypes &&
              currentRegistry &&
              job &&
              !selectionDirty &&
              !pendingPolicyEdit &&
              !refreshingTypes &&
              sameContext(job.context, currentRegistry.context) &&
              BigInt(job.policy_revision) < BigInt(currentRegistry.revision) && (
                <p className="book-notice">
                  This Book uses the part types saved when it was reviewed. Book options show the
                  current choices for your next preview.
                </p>
              )}
            {pendingPolicyEdit &&
              !partDraft &&
              commands &&
              (pendingPolicyEdit.body.edit.kind === 'classify-selection' ? (
                <PolicyRecovery
                  commands={commands}
                  view={inventoryView}
                  online={online && !accessBlocked}
                  recoveryOnly
                />
              ) : (
                <p className="book-notice book-warning" role="status">
                  A part change in this Book is awaiting confirmation.
                  <button
                    className="book-text-btn"
                    onClick={() => {
                      const target = pendingPolicyEdit.body.book?.part_number;
                      if (target) void editPart(target);
                    }}
                  >
                    View part change
                  </button>
                </p>
              ))}
            {pending
              .filter((row) => !dismissed.includes(row.id) && !busy)
              .map((row) => (
                <div key={row.id} className="book-notice book-warning">
                  <AlertTriangle size={17} aria-hidden="true" />
                  <span>{recoveryLabel(row.body)}</span>
                  <RecoveryHelp topic="book-reply" />
                  <button
                    className="book-text-btn"
                    disabled={blocked}
                    onClick={() => recoverWarning(row)}
                  >
                    Recover Book {row.body.kind === 'prepare' ? 'preparation' : 'generation'}
                  </button>
                  <button
                    className="book-text-btn"
                    onClick={() => dismissWarning(row.id)}
                    aria-label={`Dismiss ${recoveryLabel(row.body)}`}
                  >
                    Dismiss
                  </button>
                </div>
              ))}
            {!historyOpen &&
              (pendingReview || pendingOutput) &&
              hiddenWarnings.some(
                (row) =>
                  sameBookAction(row.body, reviewScope) ||
                  (row.body.kind === 'generate' && row.body.preparation_id === preparationId),
              ) && (
                <button className="book-text-btn" onClick={() => setHistoryOpen(true)}>
                  View this unconfirmed request in Book history
                </button>
              )}
            {entered.error && (
              <div className="book-notice book-warning" role="alert">
                <span id="book-number-error">Book selection · {entered.error}</span>
                <button
                  type="button"
                  className="book-text-btn"
                  onClick={() => showEntry('numbers')}
                >
                  Edit numbers
                </button>
              </div>
            )}
            {forcedParts.error && (
              <div className="book-notice book-warning" role="alert">
                <span id="book-force-error">Force WO · {forcedParts.error}</span>
                <button type="button" className="book-text-btn" onClick={() => showEntry('force')}>
                  Edit forced parts
                </button>
              </div>
            )}
            {message && (
              <p className="book-notice" role="alert">
                {message}
              </p>
            )}
            {((previewFailed && selectionDirty) || job?.error) &&
              !inputError &&
              chosen.length > 0 &&
              !pendingReview && (
                <button
                  className="book-btn"
                  disabled={busy}
                  onClick={() => {
                    if (policyTree) {
                      setSelectionDirty(true);
                      queuePreview();
                    } else edit(() => {});
                  }}
                >
                  Retry preview
                </button>
              )}
            {busyMessage && job && !updatingBook && (
              <div className="book-notice" role="status">
                <LoaderCircle className="animate-spin" size={16} aria-hidden="true" />
                <span>{busyMessage}</span>
                {checkStatus}
              </div>
            )}
            {job?.error && (
              <p className="book-notice book-warning" role="alert">
                <AlertTriangle size={17} aria-hidden="true" />
                <span>
                  Book job failed ({job.error.replaceAll('_', ' ')}). Check the selection and
                  checklist before preparing again.
                  {job.error === 'preparation_failed' &&
                    sections.checklist &&
                    ' If a template is missing, fix it or deselect Production checklist in Book options.'}
                </span>
                {job.error === 'preparation_failed' && sections.checklist && (
                  <RecoveryHelp topic="book-template" />
                )}
              </p>
            )}
            {!selectionDirty && selection && job?.delivery?.delivery_mode === 'pdf' && (
              <section className="book-output" aria-label="Generated Book PDF">
                <div className="book-output-name">
                  <FileText size={22} aria-hidden="true" />
                  <div>
                    <h2>Book PDF</h2>
                    <p>
                      {selection.artifact.page_count}{' '}
                      {selection.artifact.page_count === 1 ? 'page' : 'pages'}
                    </p>
                  </div>
                </div>
                <div className="book-actions">
                  <button
                    className="book-btn book-primary"
                    disabled={busy}
                    onClick={() => file('open', selection)}
                  >
                    <FileText size={15} aria-hidden="true" />
                    Open PDF
                  </button>
                  <button
                    className="book-btn"
                    disabled={busy}
                    onClick={() => file('save', selection)}
                  >
                    <Download size={15} aria-hidden="true" />
                    Save PDF
                  </button>
                </div>
              </section>
            )}
            {showingOutput &&
              selection &&
              job.state === 'completed' &&
              job.delivery &&
              visible &&
              sameActor &&
              sameContext(job.context, actor) &&
              !accessBlocked && (
                <BookChecklists
                  ref={openChecklist}
                  key={`${job.job_id}:${online}`}
                  selection={selection}
                  delivery={job.delivery}
                  sectionPages={job.section_page_counts}
                  online={online}
                  onAccessLost={session.denyAccess}
                />
              )}
            {!selectionDirty &&
              selection &&
              job?.delivery?.delivery_mode === 'print' &&
              originals && (
                <BookPrinting
                  key={job.job_id}
                  selection={selection}
                  originals={originals}
                  online={online && !accessBlocked && sameActor}
                />
              )}
            {showingOutput && reviewTools}
            {shownBook && (showPlan || showReview) && (
              <section
                className="book-review"
                aria-label={showReview ? 'Reviewed units' : 'Planned units'}
              >
                {shownBook.reviewed && (
                  <div className="book-review-top">
                    <div className="book-review-heading">
                      <div className="book-heading-label">
                        <CheckCircle2 size={15} aria-hidden="true" />
                        Reviewed units
                      </div>
                      <h2 aria-label={shownBook.reviewed.root_parts.join(', ')}>
                        <PartNumberList parts={shownBook.reviewed.root_parts} />
                      </h2>
                      <p>
                        Planning date {shownBook.business_date} · Policy revision{' '}
                        {shownBook.policy_revision}
                      </p>
                    </div>
                    <div className="book-actions book-build-actions">
                      <button
                        className="book-btn book-primary"
                        disabled={buildDisabled}
                        onClick={() => generate('pdf')}
                      >
                        <FileText size={15} aria-hidden="true" />
                        Build PDF
                      </button>
                      <button
                        className="book-btn"
                        disabled={buildDisabled}
                        onClick={() => generate('print')}
                      >
                        <Printer size={15} aria-hidden="true" />
                        Print
                      </button>
                    </div>
                  </div>
                )}
                {shownBook.reviewed &&
                  sameActor &&
                  !accessBlocked &&
                  sameContext(shownBook.context, actor) && (
                    <BookDeliveryReadiness
                      key={`delivery:${shownBook.job_id}`}
                      book={shownBook}
                      active={visible && online}
                      deny={session.denyAccess}
                    />
                  )}
                {shownBook.reviewed && (
                  <BookWarnings
                    key={`warnings:${treeId}`}
                    reviewed={shownBook.reviewed}
                    disabled={refreshingTypes}
                    accepted={warningsAccepted}
                    onAcceptance={acceptWarnings}
                  />
                )}
                {showReview && reviewTools}
                {selectionScope &&
                  commands &&
                  inventoryView &&
                  shownBook.reviewed &&
                  typeSelection.parts.length > 0 && (
                    <fieldset className="m-0 min-w-0 border-0 p-0" disabled={typeControlsDisabled}>
                      <PartTypePaletteContext.Provider value={bulkRegistry?.types}>
                        <SelectedPartTypes
                          parts={typeSelection.parts}
                          view={inventoryView}
                          policyRevision={bulkRegistry?.revision}
                          commands={commands}
                          onClear={typeSelection.clear}
                          book={{
                            preparation_id: shownBook.reviewed.preparation_id,
                            part_number: typeSelection.parts[0],
                          }}
                        />
                      </PartTypePaletteContext.Provider>
                    </fieldset>
                  )}
                <BookContents
                  key={`contents:${treeId}`}
                  treeId={treeId}
                  confirmedTypes={policyTree?.types}
                  refreshingTypes={refreshingTypes}
                  book={shownBook}
                  initialLayout={
                    continuedLayout?.jobId === shownBook.job_id ? continuedLayout.layout : undefined
                  }
                  initialPage={shownBook.reviewed?.components ?? shownBook.planned_components}
                  partTypes={displayTypes}
                  typeSelection={selectionScope ? typeSelection : undefined}
                  onFindInInventory={onFindInInventory}
                  onAccessLost={session.denyAccess}
                  disabled={
                    !online ||
                    !!pendingPolicyEdit ||
                    (blocked && !refreshingTypes) ||
                    !shownBook.reviewed
                  }
                  typeControlsDisabled={typeControlsDisabled}
                  forcedDraft={editingForces ? forcedParts.numbers : undefined}
                  onForce={(parts, captured, layout) => {
                    if (!shownBook.reviewed || refreshingTypes) return;
                    if (parts.length > 500) {
                      setMessage(
                        'Force WO can include up to 500 different parts. Remove one before adding another.',
                      );
                      return;
                    }
                    setPolicyRefresh(null);
                    forceLayout.current = {
                      jobId: shownBook.job_id,
                      selected: { kind: 'prepare', ...captured },
                      layout,
                    };
                    if (!editingForces && job) restoreSelection(captured, shownBook.generation_id);
                    setForced(bookNumbersText(parts));
                    setEditingForces(true);
                    setSelectionDirty(true);
                    acceptWarnings(false);
                    queuePreview();
                  }}
                  onEditPart={
                    shownBook.reviewed && commands && canAssignTypes ? editPart : undefined
                  }
                />
              </section>
            )}
            {!inputError &&
              !showReview &&
              !busyMessage &&
              !job?.error &&
              (selectionDirty || !selection) && (
                <div className="book-empty">
                  <BookOpen size={30} strokeWidth={1.5} aria-hidden="true" />
                  <h2>
                    {chosen.length
                      ? pendingReview
                        ? 'Preview awaiting confirmation'
                        : typingUnits
                          ? 'Enter a number or choose from the list'
                          : previewFailed
                            ? 'Preview unavailable'
                            : 'Loading Book preview…'
                      : 'Select a sales order or aerial'}
                  </h2>
                  {!chosen.length && actor && restored && (
                    <BookSelectionGuide
                      sales={scope === 'sales'}
                      find={() => showEntry('find')}
                      enter={() => showEntry('numbers')}
                      disabled={pickerDisabled}
                    />
                  )}
                </div>
              )}
          </div>
        </div>
      </div>
      {visible && partDraft && canAssignTypes && commands && (
        <WorkflowPartEditor
          key={partDraft.id}
          draft={partDraft}
          commands={commands}
          session={session}
          onClose={() => {
            setPartDraft(null);
            if (partDraft.returnFocus?.isConnected)
              partDraft.returnFocus.focus({ preventScroll: true });
          }}
        />
      )}
    </div>
  );
}
