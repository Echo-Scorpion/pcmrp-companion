import {
  calculateServiceWorkOrderBom,
  generateServiceWorkOrders,
  prepareServiceWorkOrders,
  readLibraryStatus,
  readServiceWorkOrders,
  readWorkOrderComponents,
  searchServiceAssemblies,
} from './client';
import { CommandJournal, type RetainedCommand } from '../lib/commandJournal';
import { canonicalUuid, isContext, record, sameContext } from '../lib/remoteProtocol';
import { waitForJobStatus } from './jobStatusWait';
import { isProductionRefusal } from './productionReply';
import { documentDigest, documentIdentity } from './documentOriginal';
import { validIndividualPart } from './individualIdentity';
import { readBookOverlap, recentBookIds } from './workOrderOverlap';
import { readPacketInspection, type PacketLookup } from './workOrderPacket';
import {
  individualReference,
  matchesIndividualIntent,
  readAssemblyPage,
  readIndividualJob,
  readWorkOrderComponentPage,
  sameIndividualBasis,
  validIndividualIntent,
  validIndividualReference,
  type IndividualBasis,
  type IndividualIntent,
  type IndividualReference,
} from './individualProtocol';
import {
  addManualItem,
  componentQuantity,
  manualQuantity,
  sameManualSelection,
  type ManualItem,
  type DirectComponent,
} from './individualRows';
import type {
  AssemblyResponse,
  AssemblyRow,
  AssemblySearchQuery,
  IndividualBomView,
  IndividualSeparateRequest,
  IndividualStatusQuery,
  IndividualWorkResponse,
  LibrarySelection,
  ServiceContext,
} from './generated/types.gen';

type ComponentRows = { rows: readonly DirectComponent[]; total: number };
type ComponentRead = { expanded: boolean; task: Promise<boolean> };
type CatalogRead = {
  first: AssemblyResponse;
  rows: AssemblyRow[];
  byPart: Map<string, AssemblyRow>;
  priority: Map<string, AssemblyRow>;
};
type Pending = RetainedCommand<IndividualIntent>;
type Reply = { data?: unknown; error?: unknown; response?: { status: number } };
const headers = { 'X-PCMRP-Contract': 'companion-v1' } as const;
const occupying = (state: string) => ['queued', 'running', 'uncertain'].includes(state);
const HISTORY = 256,
  RECOVERY = HISTORY + 16;
const INDEX_LIMIT = 1000,
  INDEX_RESERVE = 32;
export type IndividualSessionState = {
  catalog: readonly AssemblyRow[];
  basis: IndividualBasis | null;
  freshness: AssemblyResponse['freshness'] | null;
  library: LibrarySelection | null;
  libraryReady: boolean;
  draft: readonly ManualItem[];
  boms: Readonly<Record<string, Pick<IndividualBomView, 'root'>>>;
  components: Readonly<Record<string, ComponentRows>>;
  references: readonly IndividualReference[];
  pending: readonly Pending[];
  selected: IndividualWorkResponse | null;
  selectedId: string | null;
  online: boolean;
  blocked: boolean;
  busy: boolean;
  reading: boolean;
  loading: boolean;
  loaded: number;
  catalogTotal: number;
  storageError: boolean;
  historyFull: boolean;
  indexFull: boolean;
  message: string;
};

function selectedLibrary(value: unknown, context: ServiceContext): LibrarySelection | null {
  if (
    !record(value) ||
    Object.keys(value).sort().join() !==
      'configured,context,contract,generation_id,observed_at,resource_id' ||
    value.contract !== 'companion-v1' ||
    !isContext(value.context) ||
    !sameContext(value.context, context) ||
    typeof value.configured !== 'boolean' ||
    (value.resource_id !== null && !canonicalUuid(value.resource_id)) ||
    (value.generation_id !== null &&
      (typeof value.generation_id !== 'string' || !documentDigest.test(value.generation_id))) ||
    (value.observed_at !== null && typeof value.observed_at !== 'string') ||
    (!value.configured && (value.resource_id !== null || value.generation_id !== null)) ||
    (value.configured && value.resource_id === null)
  )
    throw new Error('The drawing library selection is unavailable or changed.');
  return value.configured && value.generation_id !== null
    ? { resource_id: value.resource_id as string, generation_id: value.generation_id as string }
    : null;
}
function dispatch(command: Pending, signal: AbortSignal): Promise<Reply> {
  const options = { signal, headers: { ...headers, 'X-PCMRP-Command-Id': command.id } };
  const { kind, ...body } = command.body;
  if (kind === 'bom')
    return calculateServiceWorkOrderBom({
      ...options,
      body: body as Extract<IndividualIntent, { kind: 'bom' }>,
    });
  if (kind === 'prepare')
    return prepareServiceWorkOrders({
      ...options,
      body: body as Extract<IndividualIntent, { kind: 'prepare' }>,
    });
  return generateServiceWorkOrders({
    ...options,
    body: body as Extract<IndividualIntent, { kind: 'generate' }>,
  });
}

// A partial page cannot establish that a draft item is missing. Index the
// response once as pages arrive instead of reindexing every earlier page.
function currentDraftLabels(
  draft: readonly ManualItem[],
  read: CatalogRead,
  sourceChanged = false,
): readonly ManualItem[] {
  const complete = read.rows.length === read.first.result.total;
  let changed = false;
  const next = draft.map((item) => {
    const row =
      read.byPart.get(item.part_number) ??
      (complete ? undefined : read.priority.get(item.part_number));
    const description = row
      ? (row.descript ?? '')
      : complete
        ? 'No longer in the assembly catalog'
        : sourceChanged
          ? 'Loading assembly details…'
          : item.description;
    if (item.description === description) return item;
    changed = true;
    return { ...item, description };
  });
  return changed ? next : draft;
}

/** Drafts and retained requests belong to one enrolled service and Windows caller. */
export class ServiceIndividualSession {
  private readonly listeners = new Set<() => void>();
  private readonly journal: CommandJournal<IndividualIntent>;
  private readonly prefix: string;
  private readonly currentPrefix: string;
  private readonly forgottenPrefix: string;
  private currentCalculations = new Set<string>();
  private allReferences: IndividualReference[] = [];
  private commands: Pending[] = [];
  private identity: ServiceContext | null = null;
  private selectionEpoch = 0;
  private readonly componentReads = new Map<string, ComponentRead>();
  private componentRouteMissing = false;
  private requestStockTargets = true;
  private lifetime: AbortController | null = null;
  private connection: Promise<boolean> | null = null;
  private catalogRead: CatalogRead | null = null;
  private pausedCatalog: CatalogRead | null = null;
  private catalogVisible = true;
  private readonly instanceId: string;
  private readonly storage: Storage;
  private state: IndividualSessionState = {
    catalog: [],
    basis: null,
    freshness: null,
    library: null,
    libraryReady: false,
    draft: [],
    boms: {},
    components: {},
    references: [],
    pending: [],
    selected: null,
    selectedId: null,
    online: false,
    blocked: false,
    busy: false,
    reading: false,
    loading: false,
    loaded: 0,
    catalogTotal: 0,
    storageError: false,
    historyFull: false,
    indexFull: false,
    message: '',
  };
  constructor(instanceId: string, storage: Storage) {
    this.instanceId = instanceId;
    this.storage = storage;
    if (!canonicalUuid(instanceId)) throw new Error('Invalid Work Order service enrollment');
    this.prefix = `pcmrp-service:v1:${instanceId}:individual-job:`;
    this.currentPrefix = `pcmrp-service:v2:${instanceId}:individual-job:`;
    this.forgottenPrefix = `pcmrp-service:v1:${instanceId}:individual-forgotten:`;
    this.journal = new CommandJournal(
      instanceId,
      storage,
      'service-individual',
      validIndividualIntent,
    );
    try {
      this.reload();
    } catch {
      this.storageFailure('Work Order recovery storage is unavailable. New work is paused.');
    }
  }
  getSnapshot = () => this.state;
  catalogReadyForDraft() {
    if (!this.state.loading) return true;
    if (!this.state.loaded) return false;
    if (!this.state.draft.length) return true;
    const known = new Set(this.state.catalog.map((row) => row.partno));
    return this.state.draft.every((item) => known.has(item.part_number));
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private update(patch: Partial<IndividualSessionState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((listener) => listener());
  }
  private current(active: AbortController) {
    return this.lifetime === active && !active.signal.aborted;
  }
  private publishHistory() {
    const references = this.allReferences
      .filter((row) => sameContext(row.context, this.identity) && !this.forgotten(row.job_id))
      .sort((a, b) => b.at.localeCompare(a.at) || a.job_id.localeCompare(b.job_id));
    const removed =
      this.state.selectedId !== null &&
      !references.some((row) => row.job_id === this.state.selectedId);
    this.update({
      references,
      ...(removed ? { selectedId: null, selected: null } : {}),
      pending: this.commands.filter((row) => sameContext(row.body.expected_context, this.identity)),
      historyFull: this.allReferences.length + this.commands.length >= HISTORY,
      indexFull: this.storage.length >= INDEX_LIMIT - INDEX_RESERVE,
    });
  }
  private forgotten(id: string) {
    const text = this.storage.getItem(this.forgottenPrefix + id);
    if (text === null) return false;
    if (!documentIdentity.test(id) || text.length > 1024)
      throw new Error('Invalid forgotten Work Order identity');
    const value: unknown = JSON.parse(text);
    if (
      !record(value) ||
      Object.keys(value).sort().join() !== 'context,job_id,version' ||
      value.version !== 1 ||
      value.job_id !== id ||
      !isContext(value.context) ||
      value.context.instance_id !== this.instanceId
    )
      throw new Error('Invalid forgotten Work Order identity');
    return true;
  }
  private reload() {
    if (this.storage.length > INDEX_LIMIT)
      throw new Error('Work Order recovery index exceeds its limit');
    const references: IndividualReference[] = [];
    const currentCalculations = new Set<string>();
    for (let index = 0; index < this.storage.length; index++) {
      const key = this.storage.key(index);
      if (key?.startsWith(this.forgottenPrefix)) {
        this.forgotten(key.slice(this.forgottenPrefix.length));
        continue;
      }
      if (!key) continue;
      const current = key.startsWith(this.currentPrefix);
      if (!current && !key.startsWith(this.prefix)) continue;
      const text = this.storage.getItem(key);
      if (!text || new TextEncoder().encode(text).length > 256 * 1024)
        throw new Error('Invalid Work Order recovery record');
      const value: unknown = JSON.parse(text);
      if (
        !validIndividualReference(value) ||
        value.context.instance_id !== this.instanceId ||
        key !== (current ? this.currentPrefix : this.prefix) + value.job_id
      )
        throw new Error('Invalid Work Order recovery identity');
      if (!this.forgotten(value.job_id)) {
        if (references.length >= RECOVERY) throw new Error('Work Order recovery history is full');
        references.push(value);
        if (current) currentCalculations.add(value.job_id);
      }
    }
    this.allReferences = references;
    this.currentCalculations = currentCalculations;
    this.commands = this.journal.load();
    this.publishHistory();
  }
  private save(reference: IndividualReference, requireExisting = false, newCalculation = false) {
    if (!validIndividualReference(reference)) throw new Error('Invalid Work Order history');
    this.reload();
    const previous = this.allReferences.find((row) => row.job_id === reference.job_id);
    // A delayed read cannot undo an explicit Forget in this or another window.
    if ((requireExisting && !previous) || this.forgotten(reference.job_id)) return false;
    if (previous) {
      if (
        !sameContext(previous.context, reference.context) ||
        previous.operation !== reference.operation ||
        !sameIndividualBasis(previous, reference) ||
        JSON.stringify(previous.intent) !== JSON.stringify(reference.intent)
      )
        throw new Error('Retained Work Order identity changed');
      if (BigInt(reference.state_revision) < BigInt(previous.state_revision)) return false;
      if (
        reference.state_revision === previous.state_revision &&
        (reference.state !== previous.state || reference.error !== previous.error)
      )
        throw new Error('Conflicting Work Order revision');
      reference = {
        ...previous,
        state: reference.state,
        state_revision: reference.state_revision,
        error: reference.error,
      };
    } else if (this.allReferences.length >= RECOVERY)
      throw new Error('Work Order recovery history is full');
    // A status refresh preserves the calculation version of the original request.
    const current = previous ? this.currentCalculations.has(reference.job_id) : newCalculation;
    const key = (current ? this.currentPrefix : this.prefix) + reference.job_id,
      text = JSON.stringify(reference);
    if (!previous && this.storage.length >= INDEX_LIMIT)
      throw new Error('Device recovery index is full; the original request is preserved');
    this.storage.setItem(key, text);
    const stored = this.storage.getItem(key);
    // A separate immutable marker preserves Forget across interleaved writers.
    if (this.forgotten(reference.job_id)) {
      this.storage.removeItem(key);
      this.reload();
      return false;
    }
    if (stored !== text) throw new Error('Could not verify Work Order history write');
    if (current) this.currentCalculations.add(reference.job_id);
    this.allReferences = [
      ...this.allReferences.filter((row) => row.job_id !== reference.job_id),
      reference,
    ];
    this.publishHistory();
    return true;
  }
  private storageFailure(message: string) {
    this.update({ storageError: true, message });
  }
  private block() {
    this.lifetime?.abort();
    this.pausedCatalog = null;
    this.identity = null;
    this.update({
      blocked: true,
      online: false,
      busy: false,
      reading: false,
      loading: false,
      catalog: [],
      loaded: 0,
      catalogTotal: 0,
      basis: null,
      draft: [],
      boms: {},
      components: {},
      selected: null,
      selectedId: null,
      references: [],
      pending: [],
      message:
        'Work Order access or the signed-in person changed. Reopen the app after access is restored.',
    });
  }
  private access(reply: Reply) {
    if ([401, 403, 426].includes(reply.response?.status ?? 0)) {
      this.block();
      throw new Error('Work Order access is unavailable. Saved requests were not repeated.');
    }
  }
  private responseContext(value: unknown, context: ServiceContext) {
    if (
      record(value) &&
      'context' in value &&
      (!isContext(value.context) || !sameContext(value.context, context))
    ) {
      this.block();
      throw new Error('The signed-in person or service changed.');
    }
  }
  start = () => {
    if (this.lifetime) throw new Error('Work Order session already started');
    const active = (this.lifetime = new AbortController());
    const changed = (event: StorageEvent) => {
      if (
        event.storageArea === this.storage &&
        (!event.key ||
          event.key.startsWith(this.prefix) ||
          event.key.startsWith(this.currentPrefix) ||
          event.key.startsWith(this.forgottenPrefix) ||
          event.key.startsWith(`pcmrp-service:v1:${this.instanceId}:individual-command:`))
      ) {
        try {
          this.reload();
        } catch {
          this.storageFailure('Work Order recovery storage changed. New work is paused.');
        }
      }
    };
    if (typeof window !== 'undefined') window.addEventListener('storage', changed);
    void this.watch(active);
    return () => {
      active.abort();
      if (typeof window !== 'undefined') window.removeEventListener('storage', changed);
      if (this.lifetime === active) {
        this.lifetime = null;
        this.pausedCatalog = null;
        this.update({ online: false, busy: false, reading: false, loading: false });
      }
    };
  };
  private async watch(active: AbortController) {
    while (this.current(active) && !this.state.blocked) {
      if (!this.state.online) await this.refreshCatalog();
      for (const reference of this.state.references.filter((row) => occupying(row.state))) {
        if (!this.current(active) || this.state.blocked) break;
        await this.read(reference.job_id, active);
      }
      await waitForJobStatus(
        active.signal,
        this.subscribe,
        () => !this.state.online || this.state.references.some((row) => occupying(row.state)),
        () => this.state.online,
        1000,
      );
    }
  }
  setCatalogVisible(visible: boolean) {
    this.catalogVisible = visible;
    if (visible && this.pausedCatalog) void this.refreshCatalog();
  }
  refreshCatalog = () => {
    if (this.connection) return this.connection;
    const active = this.lifetime;
    if (!active || this.state.blocked) return Promise.resolve(false);
    this.connection = this.connect(active).finally(() => {
      this.connection = null;
    });
    return this.connection;
  };
  private async assemblyPage(body: AssemblySearchQuery, signal: AbortSignal) {
    const request = (targets: boolean) =>
      searchServiceAssemblies({
        headers,
        signal,
        body: targets ? { ...body, include_stock_targets: true } : body,
      });
    const reply = await request(this.requestStockTargets);
    if (
      !signal.aborted &&
      this.requestStockTargets &&
      reply.response?.status === 400 &&
      !body.offset &&
      !body.query &&
      !body.type_filter
    ) {
      // Older services reject unknown request fields. Their original catalog remains usable.
      const legacy = await request(false);
      if (legacy.response?.status === 200) this.requestStockTargets = false;
      return legacy;
    }
    return reply;
  }
  private async connect(active: AbortController) {
    const paused = this.pausedCatalog;
    this.pausedCatalog = null;
    this.catalogRead = null;
    this.update({ loading: true, loaded: 0 });
    try {
      const [first, library] = await Promise.all([
        this.assemblyPage({ query: '', limit: 500, offset: 0 }, active.signal),
        readLibraryStatus({ headers, body: {}, signal: active.signal }),
      ]);
      if (!this.current(active)) return false;
      this.access(first);
      this.access(library);
      if (first.response?.status !== 200 || library.response?.status !== 200)
        throw new Error('The assembly source or drawing library is unavailable.');
      const page = readAssemblyPage(first.data, this.instanceId);
      if (this.identity && !sameContext(this.identity, page.context)) {
        this.block();
        return false;
      }
      this.responseContext(library.data, page.context);
      const selected = selectedLibrary(library.data, page.context);
      const firstRows = page.result.items;
      if (page.result.total > 1000000 || firstRows.length !== Math.min(500, page.result.total))
        throw new Error(
          'The assembly catalog exceeds its supported size or changed while loading.',
        );
      const firstByPart = new Map(firstRows.map((row) => [row.partno, row]));
      if (firstByPart.size !== firstRows.length)
        throw new Error('Assembly pages contain duplicate identities.');
      const basis: IndividualBasis = {
        expected_context: page.context,
        generation_id: page.generation_id,
        policy_revision: page.policy_revision,
        business_date: page.result.business_date,
      };
      const keep = this.state.basis && sameIndividualBasis(this.state.basis, basis);
      const initial = !this.identity;
      const newPreview =
        !keep ||
        selected?.resource_id !== this.state.library?.resource_id ||
        selected?.generation_id !== this.state.library?.generation_id ||
        page.freshness.is_stale !== this.state.freshness?.is_stale;
      if (newPreview) this.selectionEpoch++;
      this.identity = page.context;
      this.componentRouteMissing = false;
      this.reload();
      // Keep a complete, same-basis list visible on an explicit refresh.
      const previous =
        keep && this.state.catalog.length === page.result.total ? this.state.catalog : null;
      // A fresh authorized first page is required before using the old offset.
      // A new revision, source, day, role or cursor starts a new catalog.
      const resume =
        keep &&
        paused &&
        paused.first.role === page.role &&
        paused.first.cursor === page.cursor &&
        paused.first.result.total === page.result.total;
      const read: CatalogRead = resume
        ? { ...paused, first: page }
        : { first: page, rows: [...firstRows], byPart: firstByPart, priority: new Map() };
      const { rows, byPart } = read;
      this.catalogRead = read;
      const visible =
        rows.length === page.result.total
          ? [...rows]
          : (previous ?? (resume ? this.state.catalog : [...rows]));
      this.update({
        catalog: visible,
        loaded: rows.length,
        catalogTotal: page.result.total,
        basis,
        freshness: page.freshness,
        library: selected,
        libraryReady: selected !== null,
        boms: keep ? this.state.boms : {},
        components: keep ? this.state.components : {},
        ...(newPreview && this.state.selected?.operation === 'prepare'
          ? { selected: null, selectedId: null }
          : {}),
        draft: currentDraftLabels(initial ? this.restoreDraft() : this.state.draft, read, !keep),
        online: true,
        message: this.state.pending.length
          ? 'A saved request needs explicit recovery. Nothing was repeated.'
          : '',
      });
      while (rows.length < page.result.total) {
        if (!this.catalogVisible) {
          // Let watch() continue observing retained print jobs while another
          // screen is active. A partial catalog must never count as complete.
          this.pausedCatalog = read;
          return false;
        }
        const reply = await this.assemblyPage(
          { query: '', limit: 500, offset: rows.length },
          active.signal,
        );
        if (!this.current(active) || this.catalogRead !== read) return false;
        this.access(reply);
        if (reply.response?.status !== 200)
          throw new Error('Assembly loading was interrupted. Refresh to continue.');
        const next = this.readCatalogPage(reply.data, page);
        if (
          next.result.total !== page.result.total ||
          next.result.items.length !== Math.min(500, page.result.total - rows.length)
        )
          throw new Error('The source changed during assembly loading. Refresh assemblies.');
        for (const row of next.result.items) {
          if (byPart.has(row.partno))
            throw new Error('Assembly pages contain duplicate identities.');
          byPart.set(row.partno, row);
          read.priority.delete(row.partno);
        }
        rows.push(...next.result.items);
        if (previous && rows.length < page.result.total) this.update({ loaded: rows.length });
        else this.publishCatalog(read);
      }
      return true;
    } catch (error) {
      if (this.current(active) && !this.state.blocked)
        this.update({
          online: false,
          message: error instanceof Error ? error.message : 'The assembly source is unavailable.',
        });
      return false;
    } finally {
      if (this.current(active)) {
        this.catalogRead = null;
        this.update({ loading: !!this.pausedCatalog });
      }
    }
  }
  private readCatalogPage(value: unknown, first: AssemblyResponse) {
    const next = readAssemblyPage(value, this.instanceId);
    this.responseContext(next, first.context);
    if (
      next.generation_id !== first.generation_id ||
      next.policy_revision !== first.policy_revision ||
      next.cursor !== first.cursor ||
      next.result.business_date !== first.result.business_date
    ) {
      throw new Error('The source changed during assembly loading. Refresh assemblies.');
    }
    return next;
  }
  private publishCatalog(read: CatalogRead) {
    const complete = read.rows.length === read.first.result.total;
    const catalog = complete ? [...read.rows] : [...read.rows, ...read.priority.values()];
    this.update({
      catalog,
      loaded: read.rows.length,
      draft: currentDraftLabels(this.state.draft, read),
    });
  }
  async prioritizeAssemblies(query: string, type: string, signal: AbortSignal) {
    const read = this.catalogRead;
    if (
      !read ||
      signal.aborted ||
      this.state.catalog.length >= read.first.result.total ||
      (!query && !type)
    )
      return;
    try {
      const reply = await this.assemblyPage(
        { query: query.trim(), ...(type ? { type_filter: type } : {}), offset: 0, limit: 500 },
        signal,
      );
      if (signal.aborted || this.catalogRead !== read || !this.lifetime || this.state.blocked)
        return;
      this.access(reply);
      if (reply.response?.status !== 200) return;
      const next = this.readCatalogPage(reply.data, read.first);
      const seen = new Set(next.result.items.map((row) => row.partno));
      if (
        seen.size !== next.result.items.length ||
        next.result.items.length !== Math.min(500, next.result.total) ||
        next.result.total > read.first.result.total
      )
        return;
      for (const row of next.result.items)
        if (!read.byPart.has(row.partno)) read.priority.set(row.partno, row);
      this.publishCatalog(read);
    } catch {
      // A priority read is optional. Ordinary paging also works with the previous service.
    }
  }
  private draftKey() {
    return `pcmrp-service:v1:${this.instanceId}:individual-draft:${this.identity!.actor_sid}`;
  }
  private restoreDraft(): ManualItem[] {
    const saved = this.storage.getItem(this.draftKey());
    if (!saved) return [];
    if (saved.length > 256 * 1024) throw new Error('Saved Work Order selection is too large.');
    const items: unknown = JSON.parse(saved);
    if (!Array.isArray(items) || items.length > 500)
      throw new Error('Invalid saved Work Order selection.');
    const seen = new Set<string>();
    return items.map((row: unknown) => {
      if (
        !record(row) ||
        typeof row.part_number !== 'string' ||
        !validIndividualPart(row.part_number) ||
        seen.has(row.part_number) ||
        typeof row.qty !== 'number'
      )
        throw new Error('Invalid saved Work Order row.');
      seen.add(row.part_number);
      return {
        part_number: row.part_number,
        qty: manualQuantity(row.qty),
        description: 'Loading assembly details…',
      };
    });
  }
  private draft(items: readonly ManualItem[]) {
    if (!this.identity || this.state.blocked || this.state.storageError) return false;
    try {
      const key = this.draftKey();
      if (
        items.length &&
        this.storage.length >= INDEX_LIMIT - INDEX_RESERVE &&
        this.storage.getItem(key) === null
      ) {
        this.update({
          message: 'The device recovery index is full. Free space before adding a Work Order.',
        });
        return false;
      }
      const saved = items.length
        ? JSON.stringify(items.map(({ part_number, qty }) => ({ part_number, qty })))
        : null;
      if (saved === null) this.storage.removeItem(key);
      else this.storage.setItem(key, saved);
      if (this.storage.getItem(key) !== saved) throw new Error('Draft write was not confirmed');
    } catch {
      this.storageFailure(
        'Could not confirm the Work Order change on this device. Check device storage and reopen Work Orders to verify the saved quantities.',
      );
      return false;
    }
    this.selectionEpoch++;
    this.update({
      draft: items,
      boms: Object.fromEntries(
        items
          .filter((row) => this.state.boms[row.part_number])
          .map((row) => [row.part_number, this.state.boms[row.part_number]]),
      ),
      selected: null,
      selectedId: null,
    });
    return true;
  }
  add = (part: string, qty: number) => {
    try {
      const row = this.state.catalog.find((item) => item.partno === part.trim().toUpperCase());
      if (!row) throw new Error('Select an assembly from the current catalog.');
      const added = this.draft(
        addManualItem(this.state.draft, row.partno, row.descript ?? '', qty),
      );
      if (added) void this.loadComponents(row.partno);
      return added;
    } catch (error) {
      this.update({
        message: error instanceof Error ? error.message : 'Could not add this assembly.',
      });
      return false;
    }
  };
  remove = (part: string) => this.draft(this.state.draft.filter((row) => row.part_number !== part));
  clear = () => this.draft([]);
  useSavedQuantities = (id: string) => {
    const { selected, selectedId, references, catalog, loading, basis, reading } = this.state;
    const request = references.find((row) => row.job_id === id)?.intent;
    if (
      !basis ||
      !this.allowed(basis.expected_context) ||
      loading ||
      reading ||
      selectedId !== id ||
      selected?.job_id !== id ||
      !selected.reviewed ||
      request?.kind !== 'prepare' ||
      !matchesIndividualIntent(selected, request)
    )
      return false;
    const current = new Map(catalog.map((item) => [item.partno, item.descript ?? '']));
    const items: ManualItem[] = [];
    for (const { part_number, qty } of request.items) {
      const description = current.get(part_number);
      if (description === undefined) {
        this.update({
          message: `${part_number} is missing from the current assembly list. Your selection is unchanged.`,
        });
        return false;
      }
      items.push({ part_number, qty, description });
    }
    return this.draft(items);
  };
  quantity = (part: string, qty: number) => {
    try {
      manualQuantity(qty);
      if (this.state.draft.find((row) => row.part_number === part)?.qty === qty) return true;
      return this.draft(
        this.state.draft.map((row) => (row.part_number === part ? { ...row, qty } : row)),
      );
    } catch (error) {
      this.update({ message: error instanceof Error ? error.message : 'Enter a whole quantity.' });
      return false;
    }
  };
  addComponent = (parent: string, index: number) => {
    const item = this.state.draft.find((row) => row.part_number === parent),
      node = (this.state.boms[parent]?.root.children ?? this.state.components[parent]?.rows)?.[
        index
      ];
    if (!item || !node || node.part_assy.toUpperCase() !== 'A') return false;
    try {
      const quantity = componentQuantity(node, item.qty);
      return quantity > 0 && this.add(node.part_number, quantity);
    } catch (error) {
      this.update({
        message: error instanceof Error ? error.message : 'Could not add this component.',
      });
      return false;
    }
  };
  loadComponents = (parent: string, expanded = false): Promise<boolean> => {
    const active = this.lifetime,
      basis = this.state.basis;
    if (
      !active ||
      !basis ||
      this.state.blocked ||
      !this.state.online ||
      this.componentRouteMissing ||
      !validIndividualPart(parent)
    )
      return Promise.resolve(false);
    const cached = this.state.components[parent];
    if (this.state.boms[parent] || (cached && (!expanded || cached.rows.length === cached.total)))
      return Promise.resolve(true);
    const key = JSON.stringify([basis, parent]);
    const existing = this.componentReads.get(key);
    if (existing) {
      existing.expanded ||= expanded;
      return existing.task;
    }
    if (!expanded && this.componentReads.size >= 2) return Promise.resolve(false);
    const read: ComponentRead = { expanded, task: Promise.resolve(false) };
    this.componentReads.set(key, read);
    read.task = this.fetchComponents(parent, basis, active, read).finally(() =>
      this.componentReads.delete(key),
    );
    return read.task;
  };
  private publishComponents(parent: string, page: ComponentRows) {
    // Limit speculative entries. Selected rows remain available while their packet is preparing.
    const pinned = new Set(this.state.draft.map((row) => row.part_number));
    const entries = Object.entries(this.state.components).filter(([part]) => part !== parent);
    const spare = entries.filter(([part]) => !pinned.has(part)).slice(-11);
    this.update({
      components: {
        ...Object.fromEntries(entries.filter(([part]) => pinned.has(part))),
        ...Object.fromEntries(spare),
        [parent]: page,
      },
    });
  }
  stopComponentPaging(parent: string, basis: IndividualBasis) {
    const read = this.componentReads.get(JSON.stringify([basis, parent]));
    if (read) read.expanded = false;
  }
  private async fetchComponents(
    parent: string,
    basis: IndividualBasis,
    active: AbortController,
    read: ComponentRead,
  ) {
    let partial = this.state.components[parent];
    try {
      do {
        const offset = partial?.rows.length ?? 0;
        const reply = await readWorkOrderComponents({
          headers,
          body: { part_number: parent, offset },
          signal: active.signal,
        });
        if (
          !this.current(active) ||
          !this.state.basis ||
          !sameIndividualBasis(this.state.basis, basis) ||
          !sameContext(this.identity, basis.expected_context)
        )
          return false;
        this.access(reply);
        this.responseContext(reply.data ?? reply.error, basis.expected_context);
        if (reply.response?.status !== 200) {
          if (reply.response?.status === 405) this.componentRouteMissing = true;
          return false;
        }
        const published = reply.data;
        if (
          published?.result &&
          (published.generation_id !== basis.generation_id ||
            published.policy_revision !== basis.policy_revision ||
            published.result.business_date !== basis.business_date)
        ) {
          this.selectionEpoch++;
          this.catalogRead = null;
          this.update({
            online: false,
            components: {},
            boms: {},
            basis: null,
            selected: null,
            selectedId: null,
          });
          void this.refreshCatalog();
          return false;
        }
        const page = readWorkOrderComponentPage(published, basis, parent, offset);
        if (partial && partial.total !== page.total) throw new Error('Component total changed.');
        partial = {
          rows: partial ? [...partial.rows, ...page.rows] : page.rows,
          total: page.total,
        };
        this.publishComponents(parent, partial);
      } while (read.expanded && partial.rows.length < partial.total && !this.state.boms[parent]);
      return true;
    } catch {
      // If this read is unavailable, a completed packet still supplies the verified component rows.
      return false;
    }
  }
  calculateBom = (part: string) =>
    this.state.basis
      ? this.submit({
          kind: 'bom',
          ...structuredClone(this.state.basis),
          part_number: part.trim().toUpperCase(),
        })
      : Promise.resolve(false);
  prepare = () =>
    this.state.basis && this.state.draft.length
      ? this.submit({
          kind: 'prepare',
          ...structuredClone(this.state.basis),
          library: structuredClone(this.state.library),
          items: this.state.draft.map(({ part_number, qty }) => ({ part_number, qty })),
        })
      : Promise.resolve(false);
  preview = async () => {
    const { draft, basis, library, references } = this.state;
    if (!basis || !draft.length) return false;
    const previous = references.find(
      (row) =>
        row.intent.kind === 'prepare' &&
        this.reusableCalculation(row.job_id) &&
        sameIndividualBasis(row, basis) &&
        sameContext(row.context, basis.expected_context) &&
        row.intent.library?.resource_id === library?.resource_id &&
        row.intent.library?.generation_id === library?.generation_id &&
        sameManualSelection(row.intent.items, draft),
    );
    if (!previous) return this.prepare();
    if (!(await this.select(previous.job_id))) return false;
    const job = this.state.selected;
    if (
      job?.job_id === previous.job_id &&
      job.reviewed &&
      this.state.freshness &&
      job.reviewed.source.is_stale !== this.state.freshness.is_stale
    )
      return this.prepare();
    return true;
  };
  recentBooks = () =>
    this.identity && !this.state.blocked ? recentBookIds(this.storage, this.identity) : [];

  private async inspection(body: IndividualStatusQuery, signal: AbortSignal) {
    const active = this.lifetime;
    const context = this.identity;
    const error = new Error('Saved Work Order unavailable.');
    if (!active || !context || !this.state.online || this.state.blocked || signal.aborted)
      throw error;
    const reply = await readServiceWorkOrders({ headers, body, signal });
    if (!this.current(active) || signal.aborted || !sameContext(this.identity, context))
      throw error;
    this.access(reply);
    this.responseContext(reply.data ?? reply.error, context);
    if (reply.response?.status !== 200 || !reply.data) throw error;
    return reply.data;
  }

  inspectPacket = async (lookup: PacketLookup, signal: AbortSignal) => {
    const context = this.identity;
    const selected = this.state.selected;
    if (
      !context ||
      !documentIdentity.test(lookup.job_id) ||
      !Number.isInteger(lookup.packet_number) ||
      lookup.packet_number < 1 ||
      lookup.packet_number > 500
    )
      throw new Error('Invalid sheet ID.');
    const reply = await this.inspection(
      { job_id: lookup.job_id, packet_number: lookup.packet_number },
      signal,
    );
    return readPacketInspection(reply, context, lookup, Date.now(), selected);
  };

  compareBook = async (preparationId: string, bookId: string, signal: AbortSignal) => {
    const job = this.state.selected;
    if (!job?.reviewed || job.job_id !== preparationId || !documentIdentity.test(bookId))
      throw new Error('Choose a saved Book and Work Order preparation.');
    const reply = await this.inspection({ job_id: preparationId, compare_book_id: bookId }, signal);
    if (this.state.selected?.job_id !== preparationId)
      throw new Error('Work Order selection changed.');
    return readBookOverlap(reply, job, bookId);
  };

  generate = (acceptWarnings: boolean, separate?: IndividualSeparateRequest) => {
    const selected = this.state.selected;
    if (
      selected?.operation !== 'prepare' ||
      selected.state !== 'completed' ||
      !selected.reviewed ||
      !selected.reviewed.packets.length
    )
      return Promise.resolve(false);
    if (selected.reviewed.warning_ids.length && !acceptWarnings) {
      this.update({
        message: 'Acknowledge the retained source and drawing warnings before generating.',
      });
      return Promise.resolve(false);
    }
    return this.submit({
      kind: 'generate',
      expected_context: structuredClone(selected.context),
      preparation_id: selected.job_id,
      accepted_warning_ids: [...selected.reviewed.warning_ids],
      ...(separate ? { separate_request: structuredClone(separate) } : {}),
    });
  };
  private allowed(context: ServiceContext) {
    return (
      !!this.lifetime &&
      !this.lifetime.signal.aborted &&
      this.state.online &&
      this.catalogReadyForDraft() &&
      !this.state.blocked &&
      !this.state.busy &&
      !this.state.storageError &&
      sameContext(this.identity, context)
    );
  }
  private async submit(intent: IndividualIntent) {
    try {
      this.reload();
    } catch {
      this.storageFailure('Work Order recovery storage is unavailable. Nothing was sent.');
      return false;
    }
    if (
      !validIndividualIntent(intent) ||
      !this.allowed(intent.expected_context) ||
      this.state.pending.length ||
      this.state.references.some((row) => occupying(row.state))
    )
      return false;
    if (this.state.historyFull) {
      this.update({
        message:
          'Work Order history is full. Explicitly forget completed entries before starting new work.',
      });
      return false;
    }
    if (this.state.indexFull) {
      this.update({
        message:
          'The device recovery index has reached its limit. New work is paused; existing requests and history remain available.',
      });
      return false;
    }
    let command: Pending;
    try {
      command = this.journal.retain(structuredClone(intent));
      // Another window may consume the index between admission and retention.
      // This command has not been sent, so roll back only its own new key.
      if (this.storage.length > INDEX_LIMIT) {
        this.journal.acknowledge(command.id);
        this.reload();
        this.update({
          message: 'The device recovery index filled before dispatch. Nothing was sent.',
        });
        return false;
      }
      this.commands = this.journal.load();
      this.publishHistory();
    } catch {
      this.storageFailure('Could not retain this request. Nothing was sent.');
      return false;
    }
    return this.send(command, this.requestStockTargets);
  }
  recover = (id: string) => {
    const command = this.state.pending.find((row) => row.id === id);
    return command && this.allowed(command.body.expected_context)
      ? this.send(command, false)
      : Promise.resolve(false);
  };
  private reusableCalculation(id: string) {
    // Servers with the original catalog still use the original BOM rules.
    return this.currentCalculations.has(id) === this.requestStockTargets;
  }
  private remember(job: IndividualWorkResponse) {
    if (
      !this.reusableCalculation(job.job_id) ||
      !this.state.basis ||
      !sameIndividualBasis(job, this.state.basis) ||
      !sameContext(job.context, this.identity)
    )
      return;
    const roots = job.bom
      ? [job.bom.root]
      : (job.reviewed?.packets.map((packet) => packet.root) ?? []);
    const wanted = new Set(this.state.draft.map((row) => row.part_number));
    const boms = { ...this.state.boms };
    for (const root of roots) {
      if (wanted.has(root.part_number)) boms[root.part_number] = { root };
    }
    if (roots.length) this.update({ boms });
  }
  private async send(command: Pending, newCalculation: boolean) {
    const active = this.lifetime!;
    const selectionEpoch = this.selectionEpoch;
    this.update({ busy: true, message: '' });
    try {
      const reply = await dispatch(command, active.signal);
      if (!this.current(active)) return false;
      this.access(reply);
      const value = reply.data ?? reply.error;
      this.responseContext(value, command.body.expected_context);
      if (
        reply.response?.status === 409 &&
        isProductionRefusal(value, command.body.expected_context)
      ) {
        this.journal.acknowledge(command.id);
        this.commands = this.journal.load();
        this.publishHistory();
        this.update({
          message:
            value.reason === 'stale_basis'
              ? 'The source, policy or server day changed. Refresh assemblies and prepare again.'
              : 'This saved request could not be accepted. Server history is preserved.',
        });
        return false;
      }
      if (reply.response?.status !== 200)
        throw new Error(
          'The result is unconfirmed. Recover this same saved request explicitly after reconnecting.',
        );
      const job = readIndividualJob(reply.data, command.body.expected_context);
      if (!matchesIndividualIntent(job, command.body))
        throw new Error('The service returned a different Work Order request.');
      let accepted = false;
      try {
        accepted = this.save(individualReference(job, command.body), false, newCalculation);
        this.journal.acknowledge(command.id);
        this.commands = this.journal.load();
        this.publishHistory();
      } catch {
        this.storageFailure(
          'The server returned a result, but recovery could not be saved. New work is paused; the original request remains recoverable.',
        );
        return false;
      }
      const select =
        selectionEpoch === this.selectionEpoch &&
        (command.body.kind !== 'prepare' ||
          sameManualSelection(command.body.items, this.state.draft));
      this.remember(job);
      this.update({
        ...(select ? { selectedId: job.job_id, selected: accepted ? job : null } : {}),
        online: true,
        message: '',
      });
      return true;
    } catch (error) {
      if (this.current(active) && !this.state.blocked)
        this.update({
          online: false,
          message:
            error instanceof Error
              ? error.message
              : 'Work Order confirmation is unavailable. Nothing was repeated.',
        });
      return false;
    } finally {
      if (this.current(active)) this.update({ busy: false });
    }
  }
  select = async (id: string) => {
    if (!this.state.references.some((row) => row.job_id === id)) return false;
    this.selectionEpoch++;
    this.update({ selectedId: id, selected: null });
    return this.refreshSelected();
  };
  refreshSelected = () =>
    this.lifetime && this.state.selectedId
      ? this.read(this.state.selectedId, this.lifetime)
      : Promise.resolve(false);
  private async read(id: string, active: AbortController) {
    if (!this.current(active) || this.state.blocked || this.state.reading) return false;
    const previous = this.allReferences.find(
      (row) => row.job_id === id && sameContext(row.context, this.identity),
    );
    if (!previous) return false;
    this.update({ reading: true });
    try {
      const reply = await readServiceWorkOrders({
        headers,
        body: { job_id: id },
        signal: active.signal,
      });
      if (!this.current(active)) return false;
      this.access(reply);
      this.responseContext(reply.data ?? reply.error, previous.context);
      if (reply.response?.status !== 200)
        throw new Error('Work Order status is unavailable. Its saved identity is preserved.');
      const job = readIndividualJob(reply.data, previous.context);
      if (
        job.job_id !== id ||
        !sameIndividualBasis(job, previous) ||
        !matchesIndividualIntent(job, previous.intent) ||
        BigInt(job.state_revision) < BigInt(previous.state_revision) ||
        (job.state_revision === previous.state_revision &&
          (job.state !== previous.state || job.error !== previous.error))
      )
        throw new Error('The retained Work Order identity changed.');
      let accepted = false;
      try {
        accepted = this.save(
          {
            ...previous,
            state: job.state,
            state_revision: job.state_revision,
            error: job.error,
          },
          true,
        );
      } catch {
        this.storageFailure('Could not update Work Order history. New work is paused.');
      }
      if (!accepted) return false;
      this.remember(job);
      this.update({
        online: true,
        ...(this.state.selectedId === id ? { selected: accepted ? job : null } : {}),
      });
      return true;
    } catch (error) {
      if (this.current(active) && !this.state.blocked)
        this.update({
          online: false,
          message: error instanceof Error ? error.message : 'Work Order status is unavailable.',
        });
      return false;
    } finally {
      if (this.current(active)) this.update({ reading: false });
    }
  }
  forget = (id: string) => {
    try {
      this.reload();
      const row = this.state.references.find((item) => item.job_id === id);
      if (
        !row ||
        occupying(row.state) ||
        this.state.busy ||
        this.state.reading ||
        this.state.storageError
      )
        return false;
      const forgottenKey = this.forgottenPrefix + id;
      if (this.storage.length >= INDEX_LIMIT) {
        this.update({
          message:
            'The device recovery index is full. This entry remains available; nothing was forgotten.',
        });
        return false;
      }
      const marker = JSON.stringify({ version: 1, context: row.context, job_id: id });
      this.storage.setItem(forgottenKey, marker);
      if (this.storage.getItem(forgottenKey) !== marker)
        throw new Error('Could not retain forgotten history identity');
      this.storage.removeItem(this.prefix + id);
      this.storage.removeItem(this.currentPrefix + id);
      if (
        this.storage.getItem(this.prefix + id) !== null ||
        this.storage.getItem(this.currentPrefix + id) !== null
      )
        throw new Error('Could not forget this entry');
      this.reload();
      if (this.state.selectedId === id) this.update({ selected: null, selectedId: null });
      return true;
    } catch {
      this.storageFailure('Work Order history could not be updated. Nothing was repeated.');
      return false;
    }
  };
}
