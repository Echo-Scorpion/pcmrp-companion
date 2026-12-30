import { sameContext } from '../lib/remoteProtocol';
import { retainedWrite } from './buyerCommand';
import type { LeanReceipt, ServiceContext } from './generated/types.gen';
import type { LeanOwner } from './leanClient';
import type { UiKey } from './interfaceLanguage';
import { UiFailure } from './interfaceLanguage/issue';

export type CommandKind =
  | 'save-cards'
  | 'confirm-labels'
  | 'kanban-bulk'
  | 'kanban-review'
  | 'kanban-settings'
  | 'refill'
  | 'save-procedure'
  | 'review-procedure'
  | 'record-procedure'
  | 'resolve-record'
  | 'sop-assign'
  | 'sop-issue'
  | 'sop-placement'
  | 'sop-set-archived'
  | 'sop-set-access'
  | 'sop-organize'
  | 'sop-set-site-team'
  | 'sop-set-feedback'
  | 'sop-set-brand'
  | 'sop-pair'
  | 'sop-post'
  | 'sop-decide'
  | 'sop-request'
  | 'sop-start'
  | 'sop-upload'
  | 'task-assign'
  | 'task-set-alerts'
  | 'task-start'
  | 'task-submit'
  | 'task-change'
  | 'save-target'
  | 'assess'
  | 'skills-people'
  | 'skills-course'
  | 'skills-assign'
  | 'skills-group'
  | 'skills-matrix'
  | 'skills-record'
  | 'skills-board'
  | 'skills-item'
  | 'skills-session'
  | 'skills-upload'
  | 'skills-pass'
  | 'skills-pair'
  | 'skills-observation'
  | 'skills-submit'
  | 'skills-check'
  | 'skills-goal';

const kanbanReceiptLabels = {
  kanban_submitted: 'Cards sent for review',
  kanban_approved: 'Card approved and published',
  kanban_returned: 'Card returned for changes',
  kanban_withdrawn: 'Card withdrawn from review',
  kanban_queued: 'Added to the print queue',
  kanban_unqueued: 'Removed from the print queue',
  kanban_printed: 'Printing confirmed',
  kanban_configured: 'Kanban settings saved',
} as const;
export const receiptLabels: Record<
  LeanReceipt['outcome'] | keyof typeof kanbanReceiptLabels,
  UiKey
> = {
  ...kanbanReceiptLabels,
  sop_configured: 'Reading access updated',
  sop_issued: 'Paper copy issued. Save the PDF from Paper copies, then confirm where you put it.',
  sop_placed: 'Placement recorded',
  sop_withdrawn: 'Paper copy withdrawn',
  saved: 'Saved',
  labels_confirmed: 'Label placement confirmed',
  existing: 'Refill already on file',
  requested: 'Refill requested',
  reordered: 'Reorder details saved',
  refilled: 'Refill confirmed',
  partly_refilled: 'Partial refill recorded',
  cancelled: 'Refill cancelled',
  draft: 'Draft saved',
  approved: 'Procedure approved',
  reviewing: 'Review saved. A second supervisor must sign.',
  returned: 'Procedure returned for revision',
  recorded: 'Recorded',
  held: 'Recorded with a hold. Stop and contact the station supervisor.',
  resolved: 'Resolution recorded',
  assessed: 'Assessment saved',
};

type Send = (
  owner: LeanOwner,
  body: string,
  id: string,
  signal: AbortSignal,
) => Promise<LeanReceipt>;
type Command = {
  kind: CommandKind;
  body: string;
  scope: string;
  id: string;
  send: Send;
  onReplay?: (receipt: LeanReceipt) => void;
};
export type Recovery =
  | { status: 'unconfirmed'; command: Readonly<Command> }
  | { status: 'verified'; command: Readonly<Command>; receipt: LeanReceipt }
  | { status: 'rejected'; command: Readonly<Command>; message: string; label?: UiKey };

// A validation failure is distinct from a missing or unreadable acknowledgment.
// An access or routing check can also fail *before* the service checks old receipts.
export class LeanRejection extends Error {
  readonly rulesOutPriorSave: boolean;
  readonly localized?: UiFailure;
  constructor(message: string | UiFailure, rulesOutPriorSave: boolean) {
    super(typeof message === 'string' ? message : message.message);
    if (message instanceof UiFailure) this.localized = message;
    this.rulesOutPriorSave = rulesOutPriorSave;
  }
}

// One unresolved write per authorized page, independent of the displayed link.
// The exact request stays in memory. retainedWrite stores only a digest and ID.
export class LeanCommands {
  private readonly listeners = new Set<() => void>();
  private recovery: Recovery | null = null;
  private active: object | null = null;

  private readonly confirmed?: () => void;
  constructor(confirmed?: () => void) {
    this.confirmed = confirmed;
  }
  snapshot = () => this.recovery;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private publish(next: Recovery | null) {
    this.recovery = next;
    for (const listener of this.listeners) listener();
  }

  clear() {
    this.active = null;
    this.publish(null);
  }

  submit(
    owner: LeanOwner,
    kind: CommandKind,
    body: string,
    signal: AbortSignal,
    send: Send,
    onReplay?: (receipt: LeanReceipt) => void,
  ) {
    if (this.recovery)
      throw new UiFailure('Verify the original save before submitting more changes.');
    const command = { kind, body, scope: owner.scope ?? '', id: '', send, onReplay };
    return this.perform(owner, command, signal, false);
  }

  retry(owner: LeanOwner, signal: AbortSignal) {
    if (this.recovery?.status !== 'unconfirmed')
      throw new UiFailure('There is no unconfirmed save.');
    return this.perform(owner, this.recovery.command, signal, true);
  }

  private async perform(owner: LeanOwner, command: Command, signal: AbortSignal, replay: boolean) {
    if (this.active) throw new UiFailure('A save is already in progress.');
    signal.throwIfAborted();
    const body: { expected_context: ServiceContext } = JSON.parse(command.body);
    if (!owner.valid() || !sameContext(owner.context, body.expected_context)) {
      this.clear();
      owner.lost();
      throw new UiFailure('Your access changed. Reopen this page.');
    }
    const token = {};
    this.active = token;
    const uncertain = () => {
      if (this.active !== token) return;
      this.active = null;
      if (command.id && !replay) this.publish({ status: 'unconfirmed', command });
    };
    // Leaving a page may never settle the transport promise. Lock the submitted
    // values immediately if the request had already left this window.
    signal.addEventListener('abort', uncertain, { once: true });
    try {
      const receipt = await retainedWrite(
        'lean/' + command.kind,
        owner.context,
        body,
        (id) => {
          if (this.active !== token) throw new UiFailure('This save is no longer active.');
          if (!command.id) {
            command.id = id;
            Object.freeze(command);
          }
          return command.send(owner, command.body, command.id, signal);
        },
        signal,
      );
      signal.throwIfAborted();
      if (this.active !== token) throw new UiFailure('This save is no longer active.');
      if (replay) {
        command.onReplay?.(receipt);
        this.publish({ status: 'verified', command, receipt });
      }
      this.confirmed?.();
      return receipt;
    } catch (error) {
      if (this.active === token && error instanceof LeanRejection) {
        if (replay && error.rulesOutPriorSave)
          this.publish({
            status: 'rejected',
            command,
            message: error.message,
            label: error.localized?.label,
          });
      } else {
        uncertain();
      }
      throw error;
    } finally {
      signal.removeEventListener('abort', uncertain);
      if (this.active === token) this.active = null;
    }
  }
}
