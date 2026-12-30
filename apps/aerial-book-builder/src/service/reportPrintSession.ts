import { sidecarCall } from '../hooks/useSidecar';
import { observePrintReceipt } from './printFollowUp';
import type { ReportSelection } from './reportFiles';
import {
  PrintIntentJournal,
  readPrintHistory,
  readPrintReceipt,
  readPrintOutcome,
  readPrinters,
  requestKey,
  selectionKey,
} from './reportPrintProtocol';
import type { PrintRequest, PrintReceipt, PrinterQueue } from './reportPrintProtocol';

type Options = Pick<
  PrintRequest,
  | 'printer_name'
  | 'copies'
  | 'staple'
  | 'direct_pdf_confirmed'
  | 'replaces'
  | 'duplicate_risk_confirmed'
>;
export type PrintState = {
  deviceId: string | null;
  receipts: readonly PrintReceipt[];
  pending: readonly PrintRequest[];
  printers: readonly PrinterQueue[];
  connected: boolean;
  busy: boolean;
  storageError: boolean;
  message: string;
};

/** No print or spool observation occurs on mount/reconnect/history reads. */
export class ReportPrintSession {
  private readonly storage: Storage;
  private readonly selection: ReportSelection;
  private readonly journal: PrintIntentJournal;
  private readonly listeners = new Set<() => void>();
  private lifetime = 0;
  private running = false;
  private state: PrintState = {
    deviceId: null,
    receipts: [],
    pending: [],
    printers: [],
    connected: false,
    busy: false,
    storageError: false,
    message: '',
  };
  constructor(selection: ReportSelection, storage: Storage) {
    this.storage = storage;
    this.selection = selection;
    this.journal = new PrintIntentJournal(selection.context.instance_id, storage);
    try {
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
  private update(change: Partial<PrintState>) {
    for (const receipt of change.receipts ?? []) observePrintReceipt(this.storage, receipt);
    this.state = { ...this.state, ...change };
    this.listeners.forEach((listener) => listener());
  }
  private pending() {
    const pending = this.journal
      .load()
      .filter((item) => selectionKey(item.selection) === selectionKey(this.selection));
    this.update({ pending });
    return pending;
  }
  private storageFailure() {
    this.update({
      storageError: true,
      message:
        'Print recovery storage needs attention. Existing intents and Windows evidence are preserved.',
    });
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
          receipts: [],
          message:
            typeof error === 'string'
              ? error
              : error instanceof Error
                ? error.message
                : 'Print work is unavailable. No automatic retry occurred.',
        });
      return false;
    } finally {
      if (this.current(lifetime)) this.update({ busy: false });
    }
  }
  refresh = () =>
    this.action(async (lifetime) => {
      const history = readPrintHistory(
        await sidecarCall('service.report.print.history', this.selection),
        this.selection,
      );
      if (!this.current(lifetime)) return;
      try {
        for (const pending of this.pending()) {
          const receipt = history.receipts.find(
            (item) => item.request.submission_id === pending.submission_id,
          );
          if (receipt) {
            if (requestKey(receipt.request) !== requestKey(pending))
              throw new Error('Print receipt identity changed');
            this.journal.acknowledge(pending);
          }
        }
        this.pending();
      } catch {
        this.storageFailure();
      }
      this.update({
        deviceId: history.device_id,
        receipts: history.receipts,
        connected: true,
        message: 'Retained Windows evidence loaded. No print was submitted.',
      });
    });
  printers = () =>
    this.action(async (lifetime) => {
      const printers = readPrinters(await sidecarCall('service.report.print.printers', {}));
      if (this.current(lifetime))
        this.update({
          printers,
          message: printers.length
            ? 'Choose a queue that accepts direct PDF/PJL.'
            : 'No Windows queues are available.',
        });
    });
  submit = (options: Options) =>
    this.action(async (lifetime) => {
      if (!this.state.connected || !this.state.deviceId || this.state.storageError)
        throw new Error('Check authenticated print history before submitting.');
      if (this.pending().length)
        throw new Error('Recover the existing print intent before another submission.');
      if (!this.state.printers.some((item) => item.name === options.printer_name))
        throw new Error('Load and select a Windows queue first.');
      const request: PrintRequest = {
        submission_id: crypto.randomUUID(),
        device_id: this.state.deviceId,
        selection: this.selection,
        ...options,
      };
      try {
        this.journal.retain(request);
        this.pending();
      } catch {
        this.storageFailure();
        return;
      }
      await this.send(request, lifetime);
    });
  recover = (id: string) =>
    this.action(async (lifetime) => {
      if (this.state.storageError || !this.state.connected || !this.state.deviceId)
        throw new Error('Check print history before recovery.');
      const request = this.pending().find((item) => item.submission_id === id);
      if (!request || request.device_id !== this.state.deviceId)
        throw new Error(
          'This retained print intent belongs to another device. Use its original device to recover it.',
        );
      await this.send(request, lifetime);
    });
  private async send(request: PrintRequest, lifetime: number) {
    const receipt = readPrintOutcome(await sidecarCall('service.report.print.submit', request));
    if (!this.current(lifetime)) return;
    if (requestKey(receipt.request) !== requestKey(request))
      throw new Error('The print receipt does not match the retained intent.');
    try {
      this.journal.acknowledge(request);
      this.pending();
    } catch {
      this.storageFailure();
    }
    if ('not_submitted' in receipt) {
      throw new Error(
        receipt.reason === 'previous_submission_required'
          ? 'Another submission exists. Check print history and review physical output before another copy.'
          : receipt.reason === 'history_full'
            ? 'Print history is full. Existing evidence is preserved; nothing was submitted.'
            : 'The verified original is unavailable. Check the device copy before another print; nothing was submitted.',
      );
    }
    this.update({
      receipts: [
        ...this.state.receipts.filter(
          (item) => item.request.submission_id !== request.submission_id,
        ),
        receipt,
      ],
      message: 'Windows submission evidence retained. Physical output is not confirmed.',
    });
  }
  observe = (id: string) =>
    this.action(async (lifetime) => {
      const prior = this.state.receipts.find((item) => item.request.submission_id === id);
      if (!prior || !this.state.connected || prior.device_id !== this.state.deviceId)
        throw new Error('Check authenticated print history first.');
      const receipt = readPrintReceipt(
        await sidecarCall('service.report.print.observe', prior.request),
      );
      if (!this.current(lifetime)) return;
      if (
        requestKey(receipt.request) !== requestKey(prior.request) ||
        receipt.revision < prior.revision
      )
        throw new Error('Windows observation identity changed.');
      this.update({
        receipts: this.state.receipts.map((item) =>
          item.request.submission_id === id ? receipt : item,
        ),
        message:
          'Windows queue observed. No print was resubmitted; physical output is not confirmed.',
      });
    });
}
