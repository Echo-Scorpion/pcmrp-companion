import { sidecarCall } from '../hooks/useSidecar';
import {
  appendVaultDetail,
  isBomSection,
  itemPage,
  key,
  nonempty,
  parseVaultDetail,
  record,
  sections,
  token,
  type VaultDetail,
  type VaultBomView,
  type VaultItem,
  type VaultLink,
  type VaultLocation,
  type VaultSection,
} from './vaultDetail';

export type VaultBranch = { id: string; name: string };
export type VaultFile = {
  id: string;
  master: string;
  name: string;
  folder: string;
  folderId: string;
  version: number;
  revision?: string;
  state?: string;
  author?: string;
  checkedIn?: string;
  size: number;
  checkedOut: boolean;
  description?: string;
};
type Identity = { vault: string; user: string; server: string };
type Connection = 'connect' | 'connect_direct';
type Mode = 'files' | 'items';
type InterruptedLookup = { mode: Mode; text: string; identity: Identity };
type DetailPosition = { top: number; filter: string };
// The reader accepts a view only on BOM tabs. Keep the choice local while
// inspecting other sections of this same saved Item.
type InspectionTarget = VaultLocation & { resumeSaved?: true };
export type VaultInspection = {
  target: InspectionTarget;
  restored?: DetailPosition;
  // Back re-reads the requested target. Only the resolved view is evidence
  // for a reverse-link check. A current request may have returned history.
  trail: { target: InspectionTarget; resolvedView?: VaultDetail['view'] }[];
  detail?: VaultDetail;
  historyLimited?: boolean;
};
type Status =
  | 'idle'
  | 'connecting'
  | 'ready'
  | 'closed'
  | 'sign_in'
  | 'not_ready'
  | 'unverified'
  | 'confirmation'
  | 'declined'
  | 'setup_required'
  | 'restricted'
  | 'unavailable'
  | 'timeout'
  | 'large'
  | 'changed';
type Snapshot = {
  status: Status;
  connection?: Connection;
  detailsEnabled: boolean;
  componentRows: boolean;
  bomViews: boolean;
  masked?: boolean;
  identity?: Identity;
  path: VaultBranch[];
  mode: Mode;
  folders: VaultBranch[];
  files: VaultFile[];
  items: VaultItem[];
  itemsUnavailable: boolean;
  repeatMode?: Mode;
  selected?: VaultFile | VaultItem;
  versions?: VaultFile[];
  inspection?: VaultInspection;
  query: string;
  more: boolean;
  busy: boolean;
  notice?: string;
};

type Command =
  | { action: Connection | 'check' }
  | { action: 'folder'; id: string }
  | { action: 'versions'; id: string; iteration?: string }
  | {
      action: 'file_detail' | 'item_detail';
      id: string;
      section: VaultSection;
      cursor?: string;
      view?: VaultBomView;
    }
  | { action: 'search' | 'item_search'; text: string }
  | { action: 'more'; cursor: string };

const empty = (status: Status): Snapshot => ({
  status,
  detailsEnabled: false,
  componentRows: false,
  bomViews: false,
  path: [],
  mode: 'files',
  folders: [],
  files: [],
  items: [],
  itemsUnavailable: false,
  query: '',
  busy: false,
  more: false,
});
function file(v: unknown): v is VaultFile {
  return (
    record(v) &&
    !('kind' in v) &&
    key(v.id) &&
    key(v.master) &&
    key(v.folderId) &&
    nonempty(v.name) &&
    nonempty(v.folder) &&
    typeof v.version === 'number' &&
    Number.isSafeInteger(v.version) &&
    v.version > 0 &&
    typeof v.size === 'number' &&
    Number.isFinite(v.size) &&
    v.size >= 0 &&
    typeof v.checkedOut === 'boolean' &&
    ['description', 'checkedIn', 'state', 'revision', 'author'].every(
      (k) => v[k] === undefined || typeof v[k] === 'string',
    )
  );
}
function branches(v: unknown): v is VaultBranch[] {
  return Array.isArray(v) && v.every((b) => record(b) && key(b.id) && nonempty(b.name));
}
function identity(v: unknown): v is Identity {
  return record(v) && nonempty(v.vault) && nonempty(v.user) && nonempty(v.server);
}
function failure(reason: unknown): Status {
  switch (reason) {
    case 'closed':
    case 'sign_in':
    case 'not_ready':
    case 'unverified':
    case 'confirmation':
    case 'changed':
    case 'declined':
    case 'setup_required':
    case 'restricted':
    case 'large':
    case 'timeout':
      return reason;
    default:
      return 'unavailable';
  }
}
export function searchable(text: string) {
  if (text.length > 120 || /[\p{Cc}\p{Cs}]/u.test(text)) return false;
  // The native bridge ignores only ASCII spaces and stars when counting
  // terms. Pasted Unicode whitespace still consumes part of its eight-term limit.
  const terms = text.split('&').filter((term) => /[^ *]/u.test(term));
  return terms.length <= 8 && terms.some((term) => /[^\s*]/u.test(term));
}

type Transport = (body: Record<string, string>) => Promise<unknown>;

// Restoring a hidden view must never replay a long assembly one page at a time before
// restoring the view. Keep a fresh cursor for a deeper, user-initiated read.
const resumePages = 2;

// Each stream may have its own bookmarks. A cycle can span several pages, including
// pages without visible rows, so comparing only adjacent bookmarks is insufficient.
function advances(used: Set<string>, consumed: string | undefined, next: string | undefined) {
  if (!consumed || !next) {
    used.clear();
    return true;
  }
  used.add(consumed);
  return !used.has(next);
}
const invalidSearch = 'Enter one to eight search terms separated by &.';

// A single local channel is shared by list, detail and heartbeat requests. Keep a
// stale search from painting over a newer one or exposing an old login's files.
export class VaultBrowserSession {
  private snapshot = empty('idle');
  private listeners = new Set<() => void>();
  // File and item lists share one bookmark. Re-run the file query on return.
  private fileQuery = '';
  // A dropped connection may retain just the submitted terms and their owner in memory.
  // Rows, paths and cursors never cross a sign-in. Do not expose the terms in the offer.
  private submitted = false;
  private interrupted?: InterruptedLookup;
  private cursor?: string;
  private readonly listBookmarks = new Set<string>();
  private readonly detailBookmarks = new Set<string>();
  private session?: string;
  private directAttempt?: string;
  private listPages = 1;
  private detailPages = 1;
  private position?: DetailPosition;
  private sequence = 0;
  private queue: Promise<void> = Promise.resolve();
  private checking?: Promise<void>;
  private suspended = false;
  private focusRevision = 0;
  private debounce?: ReturnType<typeof setTimeout>;

  private readonly call: Transport;
  constructor(call: Transport = (body) => sidecarCall<unknown>('service.engineering.vault', body)) {
    this.call = call;
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  get = () => this.snapshot;
  private set(next: Partial<Snapshot>) {
    this.snapshot = { ...this.snapshot, ...next };
    this.listeners.forEach((f) => f());
  }
  private async release(
    command:
      | { action: 'disconnect'; session: string }
      | { action: 'cancel_direct'; attempt: string },
  ) {
    try {
      await this.call(command);
    } catch {
      // Clearing the local view never depends on the old connector still being reachable.
    }
  }
  private clear(status: Status, connection?: Connection, transient = false) {
    const view = this.snapshot;
    if (transient && this.submitted && view.identity && !view.itemsUnavailable) {
      const { server, vault, user } = view.identity;
      this.interrupted = { mode: view.mode, text: view.query, identity: { server, vault, user } };
    } else if (!connection || view.status === 'ready' || view.status === 'connecting') {
      this.interrupted = undefined;
    }
    this.submitted = false;
    this.position = undefined;
    const previous = this.session;
    const attempt = this.directAttempt;
    this.directAttempt = undefined;
    this.sequence++;
    clearTimeout(this.debounce);
    this.fileQuery = '';
    this.listPages = 1;
    this.detailPages = 1;
    this.cursor = undefined;
    this.listBookmarks.clear();
    this.detailBookmarks.clear();
    this.session = undefined;
    this.snapshot = {
      ...empty(status),
      connection,
      masked: status === 'connecting' && this.suspended,
    };
    if (attempt) {
      // The sign-in itself is holding the read queue. Cancel only its own native dialog
      // and let the next connection proceed even if the old ticket is still in flight.
      this.queue = Promise.resolve();
      void this.release({ action: 'cancel_direct', attempt });
    }
    if (previous)
      this.queue = this.queue.then(() => this.release({ action: 'disconnect', session: previous }));
    this.listeners.forEach((f) => f());
  }
  private receiveItems(reply: unknown, session: string, cursor?: string) {
    if (!itemPage(reply, session)) {
      this.clear('unavailable');
      return;
    }
    if (!advances(this.listBookmarks, cursor, reply.more)) {
      this.clear('changed');
      return;
    }
    const previous = cursor ? this.snapshot.items : [];
    const byMaster = new Map(previous.map((row) => [row.master, row]));
    for (const row of reply.items) {
      const current = byMaster.get(row.master);
      if (!current || row.version >= current.version) byMaster.set(row.master, row);
    }
    this.cursor = reply.more;
    this.set({
      items: [...byMaster.values()],
      more: this.cursor !== undefined,
      busy: false,
      itemsUnavailable: false,
    });
  }
  private enqueue(command: Command, sequence: number) {
    this.queue = this.queue
      .then(async () => {
        if (sequence !== this.sequence) return;
        const packet: Record<string, string> = { ...command };
        const connecting = command.action === 'connect' || command.action === 'connect_direct';
        const itemList =
          command.action === 'item_search' ||
          (command.action === 'more' && this.snapshot.mode === 'items');
        if (!connecting) {
          if (!this.session) return;
          packet.session = this.session;
        }
        if (command.action === 'connect_direct') {
          packet.attempt = crypto.randomUUID().replaceAll('-', '').toLowerCase();
          this.directAttempt = packet.attempt;
        }
        if (command.action === 'search' || command.action === 'item_search') this.submitted = true;
        let result: unknown;
        try {
          result = await this.call(packet);
        } catch {
          if (sequence === this.sequence) this.clear('unavailable', undefined, true);
          // Closing a panel invalidates its rows, not a loss of this same connection.
          else if (packet.session && packet.session === this.session) this.clear('unavailable');
          return;
        } finally {
          if (packet.attempt && this.directAttempt === packet.attempt)
            this.directAttempt = undefined;
        }
        if (itemList && record(result) && result.status === 'items_unavailable') {
          if (packet.session !== this.session) return;
          if (result.session !== undefined && result.session !== this.session) {
            this.clear('changed');
          } else if (sequence === this.sequence) {
            this.cursor = undefined;
            this.set({ items: [], itemsUnavailable: true, busy: false, more: false });
          }
          return;
        }
        if (sequence !== this.sequence) {
          if (
            connecting &&
            record(result) &&
            token(result.session) &&
            result.session !== this.session
          ) {
            await this.release({ action: 'disconnect', session: result.session });
          } else if (!connecting && packet.session === this.session) {
            // Ignore old rows, but an access change still invalidates this login.
            if (!record(result)) this.clear('unavailable');
            else if (result.status !== 'ready') this.clear(failure(result.status));
            else if (result.session !== this.session) this.clear('changed');
          }
          return;
        }
        if (!record(result) || result.status !== 'ready' || !token(result.session)) {
          const status = record(result) ? result.status : undefined;
          const transient =
            (status === 'closed' || status === 'timeout' || status === 'unavailable') &&
            record(result) &&
            (result.session === undefined || result.session === this.session);
          this.clear(failure(status), undefined, transient);
          return;
        }
        if (!connecting && result.session !== this.session) {
          this.clear('changed');
          return;
        }
        if (command.action === 'check') return;
        if (itemList) {
          this.receiveItems(
            result,
            packet.session,
            command.action === 'more' ? command.cursor : undefined,
          );
          return;
        }
        if (connecting) {
          this.session = result.session;
          if (!identity(result.identity)) {
            this.clear('unavailable');
            return;
          }
          const prior = this.interrupted;
          if (
            prior &&
            (prior.identity.user !== result.identity.user ||
              prior.identity.server !== result.identity.server ||
              prior.identity.vault !== result.identity.vault ||
              (prior.mode === 'items' && result.detailVersion !== 1 && result.detailVersion !== 2))
          ) {
            this.interrupted = undefined;
          }
        }
        const inspection = this.snapshot.inspection;
        if (command.action === 'file_detail' || command.action === 'item_detail') {
          if (!inspection) return;
          const page = parseVaultDetail(
            result,
            packet.session,
            inspection.target,
            this.snapshot.componentRows,
          );
          if (
            !page ||
            !advances(this.detailBookmarks, command.cursor, page.more) ||
            (command.cursor &&
              (inspection.detail?.more !== command.cursor ||
                (page.view !== undefined && inspection.detail?.view !== page.view)))
          ) {
            this.clear('unavailable');
            return;
          }
          const detail =
            command.cursor && inspection.detail ? appendVaultDetail(inspection.detail, page) : page;
          this.set({ inspection: { ...inspection, detail }, busy: false });
          return;
        }
        if (
          result.items !== undefined ||
          !Array.isArray(result.files) ||
          !result.files.every(file)
        ) {
          this.clear('unavailable');
          return;
        }
        if (command.action === 'versions') {
          const target = inspection?.target;
          if (
            !inspection ||
            !target ||
            result.files.length > 250 ||
            new Set(result.files.map((entry) => entry.id)).size !== result.files.length ||
            (result.historyLimited !== undefined && typeof result.historyLimited !== 'boolean') ||
            !result.files.every((entry) => entry.master === command.id) ||
            !result.files.some(
              (entry) => entry.id === target.id && entry.version === target.version,
            )
          ) {
            this.clear('changed');
            return;
          }
          this.set({
            versions: result.files,
            inspection: { ...inspection, historyLimited: result.historyLimited === true },
            busy: false,
          });
          return;
        }
        const folder = command.action === 'folder' || connecting;
        if (
          folder &&
          (!branches(result.folders) ||
            !branches(result.path) ||
            !result.path.length ||
            (command.action === 'folder' && result.path.at(-1)?.id !== command.id))
        ) {
          this.clear('unavailable');
          return;
        }
        if (result.more !== undefined && !token(result.more)) {
          this.clear('unavailable');
          return;
        }
        if (
          !advances(
            this.listBookmarks,
            command.action === 'more' ? command.cursor : undefined,
            result.more,
          )
        ) {
          this.clear('changed');
          return;
        }
        this.cursor = result.more;
        const current = this.snapshot;
        const append = command.action === 'more';
        const files = append
          ? [...new Map([...current.files, ...result.files].map((row) => [row.id, row])).values()]
          : result.files;
        this.set({
          status: 'ready',
          busy: false,
          files,
          detailsEnabled: connecting
            ? result.detailVersion === 1 || result.detailVersion === 2
            : current.detailsEnabled,
          componentRows: connecting ? result.detailVersion === 2 : current.componentRows,
          bomViews: connecting
            ? result.detailVersion === 2 && result.bomViews === true
            : current.bomViews,
          identity: connecting ? (result.identity as Identity) : current.identity,
          repeatMode: this.interrupted?.mode,
          path: folder ? (result.path as VaultBranch[]) : current.path,
          folders: folder ? (result.folders as VaultBranch[]) : append ? current.folders : [],
          more: this.cursor !== undefined,
          notice: undefined,
        });
      })
      .catch(() => {
        if (sequence === this.sequence) this.clear('unavailable');
      });
    return this.queue;
  }
  connect = (action: Connection = 'connect') => {
    this.clear('connecting', action);
    return this.enqueue({ action }, this.sequence);
  };
  disconnect = () => {
    this.clear('idle');
    return this.queue;
  };
  dismissLookup = () => {
    this.interrupted = undefined;
    if (this.snapshot.repeatMode) this.set({ repeatMode: undefined });
  };
  repeatLookup = async () => {
    const lookup = this.interrupted;
    const sequence = this.sequence;
    if (
      !lookup ||
      !this.session ||
      !this.snapshot.repeatMode ||
      this.snapshot.masked ||
      this.snapshot.busy
    )
      return;
    this.dismissLookup();
    await this.enqueue({ action: 'check' }, sequence);
    if (sequence !== this.sequence || !this.session || this.snapshot.masked) return;
    await this.searchList(lookup.mode, lookup.text, true);
  };
  check = () => {
    if (!this.session || this.snapshot.busy) return;
    // A focus return can coincide with a heartbeat or another quick app switch.
    this.checking ??= this.enqueue({ action: 'check' }, this.sequence).finally(() => {
      this.checking = undefined;
    });
    return this.checking;
  };
  // Keep only presentation state between two reads of the same selection.
  // Scrolling must not publish new snapshots or send traffic to Autodesk.
  rememberPosition = (target: VaultLocation, change: Partial<DetailPosition>) => {
    if (this.snapshot.masked || this.snapshot.inspection?.target !== target) return;
    this.position = { top: 0, filter: '', ...this.position, ...change };
  };
  hide = () => {
    this.suspended = true;
    this.focusRevision++;
    // The current query will be read once, under the verified account, on return.
    clearTimeout(this.debounce);
    if (this.session || this.snapshot.status === 'connecting') this.set({ masked: true });
  };
  leave = () => {
    // Switching workflows cancels sign-in. The Autodesk dialog itself can cause a normal blur.
    if (this.snapshot.status === 'connecting') void this.disconnect();
    this.hide();
  };
  resume = async () => {
    if (!this.suspended) return;
    this.suspended = false;
    if (!this.snapshot.masked) return;
    // Consent may still be in flight. The queue reads the session after connect completes.
    const sequence = this.sequence;
    const focus = this.focusRevision;
    const current = () =>
      focus === this.focusRevision && sequence === this.sequence && this.session !== undefined;
    await this.enqueue({ action: 'check' }, sequence);
    if (!current()) return;
    const { selected, inspection } = this.snapshot;
    await this.reloadList(sequence, current);
    if (!current()) return;

    // Selection must still be in the freshly authorized list, even when the user
    // had followed a relationship away from it. Never reuse its old name or folder.
    const rows = this.snapshot.mode === 'items' ? this.snapshot.items : this.snapshot.files;
    const source =
      selected &&
      rows.find(
        (row) =>
          row.id === selected.id &&
          row.master === selected.master &&
          row.version === selected.version,
      );
    if (!source || !inspection) {
      this.position = undefined;
      this.set({
        selected: undefined,
        inspection: undefined,
        versions: undefined,
        masked: false,
        busy: false,
      });
      return;
    }
    // The previous panel's delayed scroll/filter events must stay with it,
    // even when the new panel shows the same iteration and section.
    const target = { ...inspection.target };
    await this.readInspection(target, inspection.trail, sequence, source);
    if (!current()) return;
    let pages = 1;
    while (
      pages < Math.min(this.detailPages, resumePages) &&
      this.snapshot.inspection?.detail?.more
    ) {
      await this.detailPage(target, sequence, this.snapshot.inspection.detail.more);
      if (!current()) return;
      pages++;
    }
    this.detailPages = pages;
    const fresh = this.snapshot.inspection;
    if (
      !fresh ||
      fresh.target !== target ||
      fresh.detail?.view !== inspection.detail?.view ||
      fresh.detail?.coverage === 'unavailable' ||
      fresh.detail?.coverage === 'withheld' ||
      (!fresh.detail && !this.snapshot.versions)
    )
      this.position = undefined;
    this.set({
      masked: false,
      inspection: fresh && this.position ? { ...fresh, restored: this.position } : fresh,
    });
  };
  private async reloadList(sequence: number, current: () => boolean) {
    const { mode, path, query, itemsUnavailable } = this.snapshot;
    const folder = path.at(-1);
    if (!folder) {
      this.clear('changed');
      return;
    }
    // Search replies omit the folder trail. Refresh even the folder behind Items,
    // because returning to a file search would otherwise restore old breadcrumbs.
    await this.enqueue({ action: 'folder', id: folder.id }, sequence);
    if (!current()) return;
    const text = query.trim();
    if (mode === 'items' || text) {
      const valid = searchable(text);
      this.cursor = undefined;
      this.set({
        files: [],
        folders: [],
        items: [],
        more: false,
        notice: text && !valid ? invalidSearch : undefined,
      });
      if (!valid || itemsUnavailable) return;
      await this.enqueue({ action: mode === 'items' ? 'item_search' : 'search', text }, sequence);
      if (!current()) return;
    }
    // Replay only the previously loaded pages, following fresh continuation tokens.
    let pages = 1;
    while (pages < Math.min(this.listPages, resumePages) && this.cursor) {
      await this.enqueue({ action: 'more', cursor: this.cursor }, sequence);
      if (!current()) return;
      pages++;
    }
    this.listPages = pages;
  }
  folder = (id: string) => {
    if (!this.session || this.snapshot.masked || !key(id)) return;
    this.submitted = false;
    this.dismissLookup();
    this.position = undefined;
    clearTimeout(this.debounce);
    this.listPages = 1;
    this.cursor = undefined;
    this.fileQuery = '';
    this.set({
      mode: 'files',
      items: [],
      itemsUnavailable: false,
      query: '',
      selected: undefined,
      versions: undefined,
      inspection: undefined,
      busy: true,
      more: false,
      notice: undefined,
    });
    return this.enqueue({ action: 'folder', id }, ++this.sequence);
  };
  switchMode = (mode: Mode) => {
    if (!this.session || this.snapshot.masked || this.snapshot.mode === mode) return;
    if (mode === 'items' && !this.snapshot.detailsEnabled) return;
    if (mode === 'items') this.fileQuery = this.snapshot.query;
    return this.searchList(mode, mode === 'files' ? this.fileQuery : '', true);
  };
  search = (query: string, immediate = false) =>
    this.searchList(this.snapshot.mode, query, immediate);
  private searchList(mode: Mode, query: string, immediate: boolean) {
    if (!this.session || this.snapshot.masked) return;
    this.submitted = false;
    this.dismissLookup();
    this.position = undefined;
    clearTimeout(this.debounce);
    this.listPages = 1;
    if (mode === 'files') this.fileQuery = '';
    this.cursor = undefined;
    const sequence = ++this.sequence;
    const text = query.trim();
    if (!text && mode === 'files') {
      const folder = this.snapshot.path.at(-1);
      return folder ? this.folder(folder.id) : undefined;
    }
    const valid = searchable(text);
    this.set({
      mode,
      query: text ? query : '',
      busy: valid,
      selected: undefined,
      versions: undefined,
      inspection: undefined,
      more: false,
      files: valid && mode === 'files' ? this.snapshot.files : [],
      folders: valid && mode === 'files' ? this.snapshot.folders : [],
      items: [],
      itemsUnavailable: false,
      notice: text && !valid ? invalidSearch : undefined,
    });
    if (!valid) return;
    const command: Command = { action: mode === 'items' ? 'item_search' : 'search', text };
    if (immediate) return this.enqueue(command, sequence);
    this.debounce = setTimeout(() => void this.enqueue(command, sequence), 260);
  }
  refresh = () => this.search(this.snapshot.query, true);
  more = () => {
    // An observer callback queued before hiding must not supersede the login check.
    if (this.snapshot.masked || this.snapshot.inspection) return;
    if (this.cursor && this.snapshot.more && !this.snapshot.busy) return this.next();
  };
  private next() {
    const cursor = this.cursor!;
    this.listPages++;
    this.set({ busy: true });
    return this.enqueue({ action: 'more', cursor }, ++this.sequence);
  }
  select = (row: VaultFile | VaultItem) => {
    const { masked, busy, inspection, files, items } = this.snapshot;
    if (masked || (busy && !inspection)) return;
    const { id, master, version } = row;
    if ('kind' in row) {
      if (!this.snapshot.detailsEnabled || !items.includes(row)) return;
      return this.readInspection(
        { kind: 'item', id, master, version, section: 'properties' },
        [],
        ++this.sequence,
        row,
      );
    }
    if (!files.includes(row)) return;
    this.dismissLookup();
    return this.readInspection(
      { kind: 'file', id, master, version, section: 'versions' },
      [],
      ++this.sequence,
      row,
    );
  };
  private readInspection(
    target: InspectionTarget,
    trail: VaultInspection['trail'],
    sequence = ++this.sequence,
    selected = this.snapshot.selected,
  ) {
    if (!this.snapshot.masked) {
      this.detailPages = 1;
      this.position = undefined;
    }
    if (
      this.snapshot.bomViews &&
      target.kind === 'item' &&
      isBomSection(target.section) &&
      !target.view
    ) {
      target = { ...target, view: 'current' };
    }
    this.set({ selected, inspection: { target, trail }, versions: undefined, busy: true });
    if (target.kind === 'file' && target.section === 'versions') {
      return this.enqueue(
        {
          action: 'versions',
          id: target.master,
          ...(this.snapshot.detailsEnabled ? { iteration: target.id } : {}),
        },
        sequence,
      );
    }
    return this.detailPage(target, sequence);
  }
  private detailPage(target: VaultLocation, sequence: number, cursor?: string) {
    return this.enqueue(
      {
        action: target.kind === 'file' ? 'file_detail' : 'item_detail',
        id: target.id,
        section: target.section,
        ...(target.view && { view: target.view }),
        ...(cursor ? { cursor } : {}),
      },
      sequence,
    );
  }
  section = (section: VaultSection) => {
    if (!this.snapshot.detailsEnabled) return;
    const { inspection, masked } = this.snapshot;
    if (!inspection || masked || !sections[inspection.target.kind].includes(section)) return;
    if (section === inspection.target.section && inspection.detail?.coverage !== 'unavailable')
      return;
    const { kind, master, id, version, resumeSaved } = inspection.target;
    const view = resumeSaved ? 'saved' : inspection.target.view;
    return this.readInspection(
      {
        kind,
        master,
        id,
        version,
        section,
        ...(view && isBomSection(section) && { view }),
        ...(view === 'saved' && !isBomSection(section) && { resumeSaved: true as const }),
      },
      inspection.trail,
    );
  };
  bomView = (view: VaultBomView) => {
    const { inspection, masked, busy } = this.snapshot;
    if (
      !this.snapshot.bomViews ||
      masked ||
      busy ||
      !inspection?.target.view ||
      inspection.target.view === view ||
      inspection.detail?.view === 'earlier'
    )
      return;
    return this.readInspection({ ...inspection.target, view }, inspection.trail);
  };
  moreDetails = () => {
    const { inspection, masked, busy } = this.snapshot;
    if (!this.snapshot.detailsEnabled || !inspection?.detail?.more || busy || masked) return;
    this.detailPages++;
    this.set({ busy: true });
    return this.detailPage(inspection.target, ++this.sequence, inspection.detail.more);
  };
  openVersion = (row: VaultFile) => {
    const { inspection, masked, versions } = this.snapshot;
    if (!this.snapshot.detailsEnabled || !inspection || masked || !versions?.includes(row)) return;
    const { id, master, version } = row;
    return this.readInspection({ kind: 'file', id, master, version, section: 'properties' }, [
      ...inspection.trail,
      { target: inspection.target },
    ]);
  };
  follow = (row: VaultLink) => {
    const { inspection, masked } = this.snapshot;
    if (
      !this.snapshot.detailsEnabled ||
      masked ||
      !row.subject ||
      !inspection?.detail?.links.includes(row)
    )
      return;
    const { kind, id, master, version } = row.subject;
    const { section } = inspection.target;
    // The reader can resolve a current request to an earlier iteration.
    // Follow the structure actually displayed, even if the child is still current.
    const view = inspection.detail.view === 'earlier' ? 'saved' : inspection.target.view;
    // Stay in the same direction when drilling down or tracing a parent one level at a time.
    return this.readInspection(
      {
        kind,
        id,
        master,
        version,
        section: isBomSection(section) ? section : 'properties',
        ...(view && { view }),
      },
      [...inspection.trail, { target: inspection.target, resolvedView: inspection.detail.view }],
    );
  };
  back = () => {
    const { inspection, masked } = this.snapshot;
    const previous = inspection?.trail.at(-1);
    if (!inspection || masked || !previous) return;
    return this.readInspection({ ...previous.target }, inspection.trail.slice(0, -1));
  };
  closeDetail = () => {
    if (this.snapshot.inspection && !this.snapshot.masked) {
      this.position = undefined;
      this.sequence++;
      this.set({ selected: undefined, inspection: undefined, versions: undefined, busy: false });
    }
  };
}
