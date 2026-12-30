import { sidecarCall } from '../hooks/useSidecar';
import { observePrintGroup } from './printFollowUp';
import type { RetainedCommand } from '../lib/commandJournal';
import type { ReportSelection } from './reportFiles';
import { readPrinters, selectionKey, type PrinterQueue } from './reportPrintProtocol';
import {
  GroupReferenceJournal,
  groupIntentJournal,
  type GroupIntent,
} from './individualPrintJournal';
import {
  assertGroupProgress,
  assertGroupHeads,
  groupRequestKey,
  readGroupHistory,
  readGroupStatus,
  validGroupRequest,
  type PrintGroupRequest,
  type PrintGroupStatus,
  type PrintGroupHead,
} from './individualPrintProtocol';

export type GroupPrintOptions = Pick<
  PrintGroupRequest,
  | 'printer_name'
  | 'copies'
  | 'staple'
  | 'direct_pdf_confirmed'
  | 'replaces'
  | 'replaces_revision'
  | 'duplicate_risk_confirmed'
>;
export type GroupPrintState = {
  deviceId: string | null;
  groups: readonly PrintGroupHead[];
  selected: PrintGroupStatus | null;
  pending: readonly RetainedCommand<GroupIntent>[];
  printers: readonly PrinterQueue[];
  connected: boolean;
  busy: boolean;
  storageError: boolean;
  message: string;
};

/** Mount, history and status reads never submit or resume a group. */
export class IndividualPrintSession {
  private readonly selection: ReportSelection;
  private readonly journal: ReturnType<typeof groupIntentJournal>;
  private readonly references: GroupReferenceJournal;
  private readonly storage: Storage;
  private readonly listeners = new Set<() => void>();
  private readonly observed = new Map<string, PrintGroupStatus>();
  private observedDeviceId: string | null = null;
  private running = false;
  private lifetime = 0;
  private state: GroupPrintState = {
    deviceId: null,
    groups: [],
    selected: null,
    pending: [],
    printers: [],
    connected: false,
    busy: false,
    storageError: false,
    message: '',
  };
  constructor(selection: ReportSelection, storage: Storage) {
    this.storage = storage;
    this.selection = structuredClone(selection);
    this.journal = groupIntentJournal(selection.context.instance_id, storage);
    this.references = new GroupReferenceJournal(selection.context.instance_id, storage);
    try {
      this.references.load();
      this.pending();
    } catch {
      this.storageFailure();
    }
  }
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private update(change: Partial<GroupPrintState>) {
    this.state = { ...this.state, ...change };
    this.listeners.forEach((listener) => listener());
  }
  private storageFailure() {
    this.update({
      storageError: true,
      message:
        'Print recovery storage needs attention. Saved intents and native group evidence are preserved.',
    });
  }
  private pending() {
    const pending = this.journal
      .load()
      .filter((row) => selectionKey(row.body.request.selection) === selectionKey(this.selection));
    this.update({ pending });
    return pending;
  }
  private current(lifetime: number) {
    return this.running && this.lifetime === lifetime;
  }
  start = () => {
    this.running = true;
    const lifetime = ++this.lifetime;
    void this.refresh();
    return () => {
      if (this.lifetime === lifetime) {
        this.running = false;
        this.lifetime++;
        this.update({ busy: false });
      }
    };
  };
  private async action(work: (lifetime: number) => Promise<void>) {
    if (!this.running || this.state.busy) return false;
    const lifetime = this.lifetime;
    this.update({ busy: true });
    try {
      await work(lifetime);
      return this.current(lifetime) && !this.state.storageError;
    } catch (error) {
      if (this.current(lifetime))
        this.update({
          connected: false,
          deviceId: null,
          message:
            typeof error === 'string'
              ? error
              : error instanceof Error
                ? error.message
                : 'Group printing is unavailable. No automatic retry occurred.',
        });
      return false;
    } finally {
      if (this.current(lifetime)) this.update({ busy: false });
    }
  }
  private async history(lifetime: number) {
    const history = readGroupHistory(
      await sidecarCall('service.work-orders.print.history', this.selection),
      this.selection,
    );
    if (!this.current(lifetime)) return;
    if (this.observedDeviceId === history.device_id)
      assertGroupHeads(this.state.groups, history.groups);
    else this.observed.clear();
    this.observedDeviceId = history.device_id;
    for (const head of history.groups) {
      observePrintGroup(
        this.storage,
        this.selection.context,
        'work-orders',
        this.selection.job_id,
        history.device_id,
        head,
      );
    }
    try {
      this.pending();
    } catch {
      this.storageFailure();
    }
    this.update({
      deviceId: history.device_id,
      groups: history.groups,
      connected: true,
      selected:
        this.state.selected?.request.device_id === history.device_id ? this.state.selected : null,
      message: 'Retained group history loaded. Nothing was submitted or resumed.',
    });
  }
  refresh = () => this.action((lifetime) => this.history(lifetime));
  printers = () =>
    this.action(async (lifetime) => {
      const printers = readPrinters(await sidecarCall('service.work-orders.print.printers', {}));
      if (this.current(lifetime))
        this.update({ printers, message: 'Choose a queue that accepts direct PDF/PJL.' });
    });
  private publish(status: PrintGroupStatus) {
    if (status.request.device_id !== this.state.deviceId)
      throw new Error('This print group belongs to another device.');
    const previous = this.observed.get(status.request.group_id);
    if (previous) assertGroupProgress(previous, status);
    if (!previous && this.observed.size >= 64) throw new Error('Observed group history is full.');
    if (
      this.state.groups.some(
        (row) => row.ordinal === status.ordinal && row.group_id !== status.request.group_id,
      )
    )
      throw new Error('Group history order changed.');
    const head: PrintGroupHead = {
      group_id: status.request.group_id,
      ordinal: status.ordinal,
      revision: status.revision,
      admitted: status.admitted,
      packet_count: status.packets.length,
      attempted: status.packets.filter((row) => row.attempted).length,
      submitted: status.packets.filter((row) => row.receipt?.state === 'submitted').length,
      uncertain: status.packets.filter(
        (row) =>
          row.attempted && ((!row.receipt && !row.refused) || row.receipt?.state === 'uncertain'),
      ).length,
    };
    const known = this.state.groups.find((row) => row.group_id === head.group_id);
    if (known) assertGroupHeads([known], [head]);
    this.observed.set(status.request.group_id, status);
    observePrintGroup(
      this.storage,
      this.selection.context,
      'work-orders',
      this.selection.job_id,
      status.request.device_id,
      head,
    );
    this.update({
      selected: status,
      groups: [...this.state.groups.filter((row) => row.group_id !== head.group_id), head].sort(
        (a, b) => a.ordinal - b.ordinal,
      ),
      message: 'Windows submission evidence retained. Physical output is not confirmed.',
    });
  }
  private async read(id: string, lifetime: number) {
    const status = readGroupStatus(
      await sidecarCall('service.work-orders.print.status', {
        selection: this.selection,
        group_id: id,
      }),
      this.selection,
      id,
    );
    if (!this.current(lifetime)) return null;
    this.publish(status);
    return status;
  }
  select = (id: string) =>
    this.action(async (lifetime) => {
      if (!this.state.connected || !this.state.groups.some((row) => row.group_id === id))
        throw new Error('Read current group history first.');
      await this.read(id, lifetime);
    });
  private retain(body: GroupIntent) {
    try {
      const command = this.journal.retain(body);
      this.pending();
      return command;
    } catch {
      this.storageFailure();
      return null;
    }
  }
  private acknowledge(command: RetainedCommand<GroupIntent>) {
    try {
      const retained = this.journal.load().find((row) => row.id === command.id);
      if (!retained || JSON.stringify(retained) !== JSON.stringify(command))
        throw new Error('Retained group command changed');
      // Publish the independent history route before removing its pending
      // route. Generation Forget cannot create a gap in print recovery.
      this.references.retain(command.body.request);
      this.journal.acknowledge(command.id);
      this.pending();
    } catch {
      this.storageFailure();
    }
  }
  private ready() {
    if (!this.state.connected || !this.state.deviceId || this.state.storageError)
      throw new Error('Read authenticated group history before printing.');
    let pending;
    try {
      this.references.load();
      pending = this.pending();
    } catch {
      this.storageFailure();
      throw new Error('Read saved group recovery before printing.');
    }
    return pending;
  }
  private async send(command: RetainedCommand<GroupIntent>, lifetime: number) {
    const intent = command.body;
    const value = await sidecarCall(
      `service.work-orders.print.${intent.kind}`,
      intent.kind === 'submit'
        ? intent.request
        : {
            request: intent.request,
            expected_revision: intent.expected_revision,
            remaining_risk_confirmed: intent.remaining_risk_confirmed,
          },
    );
    if (!this.current(lifetime)) return;
    const status = readGroupStatus(value, this.selection, intent.request.group_id);
    if (groupRequestKey(status.request) !== groupRequestKey(intent.request))
      throw new Error('The group receipt changed its saved intent.');
    this.publish(status);
    this.acknowledge(command);
  }
  submit = (options: GroupPrintOptions) =>
    this.action(async (lifetime) => {
      if (this.ready().length)
        throw new Error('Recover the saved group intent before another submission.');
      if (!this.state.printers.some((row) => row.name === options.printer_name))
        throw new Error('Load and select a Windows queue first.');
      const latest = this.state.groups.at(-1);
      if (
        latest
          ? options.replaces !== latest.group_id || options.replaces_revision !== latest.revision
          : options.replaces !== null
      )
        throw new Error(
          'Review the latest group and confirm duplicate risk before a retained-PDF reprint.',
        );
      const request: PrintGroupRequest = {
        ...options,
        group_id: crypto.randomUUID(),
        device_id: this.state.deviceId!,
        selection: this.selection,
      };
      if (!validGroupRequest(request)) throw new Error('Invalid print group options.');
      const command = this.retain({
        kind: 'submit',
        expected_context: this.selection.context,
        request,
      });
      if (command) await this.send(command, lifetime);
    });
  resume = (remainingRiskConfirmed: boolean) =>
    this.action(async (lifetime) => {
      if (this.ready().length) throw new Error('Read the saved group result before continuing.');
      const selected = this.state.selected;
      if (!selected) throw new Error('Select and review a retained group first.');
      const current = await this.read(selected.request.group_id, lifetime);
      if (!current) return;
      if (current.revision !== selected.revision)
        throw new Error('Group history changed. Review it and confirm again.');
      if (current.admitted && current.packets.every((row) => row.attempted))
        throw new Error(
          'This group has no unattempted packets. A repeat requires a new linked reprint.',
        );
      const unknown = current.packets.some(
        (row) =>
          row.attempted &&
          (!row.receipt || row.receipt.state !== 'submitted' || row.receipt.cleanup_failed),
      );
      if (unknown && !remainingRiskConfirmed)
        throw new Error(
          'Review uncertain or refused packets before continuing only the unattempted remainder.',
        );
      const command = this.retain({
        kind: 'resume',
        expected_context: this.selection.context,
        request: current.request,
        expected_revision: current.revision,
        remaining_risk_confirmed: remainingRiskConfirmed,
      });
      if (command) await this.send(command, lifetime);
    });
  recover = (id: string) =>
    this.action(async (lifetime) => {
      const command = this.ready().find((row) => row.id === id);
      if (!command || command.body.request.device_id !== this.state.deviceId)
        throw new Error('Recover this intent on its original device.');
      if (command.body.kind === 'submit') {
        await this.send(command, lifetime);
        return;
      }
      // A saved Resume is reconciled by a read. Repeating Resume after a lost
      // acknowledgement requires a fresh reviewed revision and another action.
      const status = await this.read(command.body.request.group_id, lifetime);
      if (!status) return;
      if (groupRequestKey(status.request) !== groupRequestKey(command.body.request))
        throw new Error('Retained group identity changed.');
      this.acknowledge(command);
      this.update({
        message:
          'Saved continuation reconciled by reading history. Review the remaining packets before explicitly continuing.',
      });
    });
}
