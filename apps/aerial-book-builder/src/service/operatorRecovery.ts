import { CommandJournal } from '../lib/commandJournal';
import { canonicalUuid, counter, isContext, record, sameContext } from '../lib/remoteProtocol';
import { validBookIntent } from './bookIntent';
import { documentIdentity } from './documentOriginal';
import type { OperatorRecoveryResponse, ServiceContext } from './generated/types.gen';
import { groupIntentJournal } from './individualPrintJournal';
import { validGroupRequest, type PrintGroupRequest } from './individualPrintProtocol';
import { validIndividualIntent } from './individualProtocol';
import { validIntent as validPolicyIntent } from './policyCommands';
import { unconfirmedOrders } from './postedRecovery';
import { printFollowUp, type PrintReference } from './printFollowUp';
import { pendingPosts } from './purchasePosting';
import { receiptIndexIncomplete, savedReceipts, type SavedReceipt } from './savedReceipt';
import { PrintIntentJournal } from './reportPrintProtocol';
import { validReportIntent } from './reportProtocol';

export type ReviewEntry = { title: string; note: string } & (
  | { workflow: 'books' | 'reports' | 'work-orders'; jobId?: string; print?: PrintReference }
  | {
      workflow: 'purchase-orders';
      orderId: string;
      commandId?: string;
      revision?: string;
      receipt?: SavedReceipt;
    }
  | { workflow: 'inventory' }
);

function invalid(): never {
  throw new Error('Recovery could not be verified.');
}
const exact = (v: Record<string, unknown>, keys: string) => Object.keys(v).sort().join() === keys;
const workflows = { book: 'books', report: 'reports', individual: 'work-orders' } as const;
const operations = { prepare: 'preparation', generate: 'PDF', table: 'calculation' };

export function operatorWork(value: unknown, context: ServiceContext, buying: boolean) {
  if (
    !record(value) ||
    !exact(value, 'context,contract,documents_available,has_more_orders,jobs,orders') ||
    value.contract !== 'companion-v1' ||
    !isContext(value.context) ||
    !sameContext(value.context, context) ||
    typeof value.documents_available !== 'boolean' ||
    typeof value.has_more_orders !== 'boolean' ||
    !Array.isArray(value.jobs) ||
    value.jobs.length > 8 ||
    (!value.documents_available && value.jobs.length > 0) ||
    !Array.isArray(value.orders) ||
    value.orders.length > 24
  )
    invalid();
  const data = value as OperatorRecoveryResponse;
  const entries: ReviewEntry[] = [];
  const seen = new Set<string>();
  for (const job of data.jobs) {
    if (
      !record(job) ||
      !exact(job, 'job_id,kind,operation,state') ||
      typeof job.job_id !== 'string' ||
      !documentIdentity.test(job.job_id) ||
      seen.has(job.job_id) ||
      typeof job.kind !== 'string' ||
      !Object.hasOwn(workflows, job.kind) ||
      typeof job.operation !== 'string' ||
      !Object.hasOwn(operations, job.operation) ||
      !['queued', 'running', 'uncertain'].includes(job.state)
    )
      invalid();
    seen.add(job.job_id);
    entries.push({
      workflow: workflows[job.kind],
      jobId: job.job_id,
      title: operations[job.operation] + ' · ' + job.state,
      note:
        job.state === 'uncertain'
          ? 'Ask support to check this job. Do not create a replacement.'
          : 'Check this job before starting another.',
    });
  }
  for (const order of data.orders) {
    if (
      !record(order) ||
      (!exact(order, 'operation,order_id,status') &&
        !exact(order, 'command_id,operation,order_id,status')) ||
      (order.command_id != null && !canonicalUuid(order.command_id)) ||
      !counter(order.order_id) ||
      seen.has(order.order_id) ||
      typeof order.operation !== 'string' ||
      !Object.hasOwn(pendingPosts, order.operation) ||
      !['sending', 'uncertain'].includes(order.status)
    )
      invalid();
    seen.add(order.order_id);
    if (!buying) continue;
    const info = pendingPosts[order.operation];
    entries.push({
      workflow: 'purchase-orders',
      orderId: order.order_id,
      commandId: order.command_id ?? undefined,
      title: info.title + ' · ' + order.status,
      note: 'Check the original order. ' + info.avoid,
    });
  }
  return {
    entries,
    documents: data.documents_available,
    moreOrders: buying && data.has_more_orders,
  };
}

export function reviewLists(shared: ReviewEntry[], local: ReviewEntry[]) {
  const device = [...local];
  const additional = shared.filter((item) => {
    if (item.workflow !== 'purchase-orders' || !item.commandId) return true;
    const index = device.findIndex(
      (row) =>
        row.workflow === 'purchase-orders' &&
        row.orderId === item.orderId &&
        row.commandId === item.commandId,
    );
    if (index < 0) return true;
    // Keep the service state and the exact local check action together.
    device[index] = { ...device[index], title: item.title };
    return false;
  });
  return { shared: additional, device };
}

function bookPrintRequests(storage: Storage, context: ServiceContext) {
  const start = 'pcmrp-service:v1:' + context.instance_id + ':';
  const jobs: PrintGroupRequest[] = [];
  let found = 0;
  for (let i = 0; i < storage.length; i++) {
    const name = storage.key(i);
    if (!name?.startsWith(start) || !name.endsWith(':book-print')) continue;
    const jobId = name.slice(start.length, -':book-print'.length);
    if (!documentIdentity.test(jobId) || ++found > 16) invalid();
    const raw = storage.getItem(name);
    if (!raw || raw.length > 128 * 1024) invalid();
    const value: unknown = JSON.parse(raw);
    if (!validGroupRequest(value) || value.selection.job_id !== jobId) invalid();
    if (sameContext(value.selection.context, context)) jobs.push(value);
  }
  return jobs;
}

export function collectDeviceWork(
  storage: Storage,
  context: ServiceContext,
  buying: boolean,
  receiving = false,
) {
  const entries: ReviewEntry[] = [];
  let incomplete = false;
  function attempt(read: () => void) {
    try {
      read();
    } catch {
      incomplete = true;
    }
  }
  if (!isContext(context)) return { entries, incomplete: true };
  const id = context.instance_id;
  const commands = (
    workflow: 'reports' | 'work-orders' | 'books' | 'inventory',
    rows: { body: { expected_context: ServiceContext } }[],
  ) => {
    const count = rows.filter((row) => sameContext(row.body.expected_context, context)).length;
    if (count)
      entries.push({
        workflow,
        title: count === 1 ? '1 unconfirmed request' : count + ' unconfirmed requests',
        note: 'Review saved requests on this device before starting another.',
      });
  };
  function print(
    workflow: 'reports' | 'work-orders' | 'books',
    jobId: string,
    ref: PrintReference,
    title = 'Unconfirmed print request',
  ) {
    const prior = entries.find(
      (entry) =>
        entry.workflow === workflow &&
        entry.jobId === jobId &&
        entry.print?.device === ref.device &&
        entry.print.id === ref.id,
    );
    if (prior && 'print' in prior) {
      // A retained request and a later native observation can describe the
      // same event. Preserve the observation without adding a second action.
      if (ref.revision !== undefined) {
        prior.print = ref;
        prior.title = title;
      }
      return;
    }
    entries.push({
      workflow,
      jobId,
      title,
      print: ref,
      note: 'Last known on this device. Check print history and the physical output before another copy.',
    });
  }
  attempt(() => {
    if (storage.length > 1000) invalid();
    attempt(() =>
      commands('books', new CommandJournal(id, storage, 'service-book', validBookIntent).load()),
    );
    attempt(() =>
      commands(
        'reports',
        new CommandJournal(id, storage, 'service-report', validReportIntent).load(),
      ),
    );
    attempt(() =>
      commands(
        'work-orders',
        new CommandJournal(id, storage, 'service-individual', validIndividualIntent).load(),
      ),
    );
    attempt(() =>
      commands(
        'inventory',
        new CommandJournal(id, storage, 'service-policy', validPolicyIntent).load(),
      ),
    );
    attempt(() => {
      for (const request of new PrintIntentJournal(id, storage).load())
        if (sameContext(request.selection.context, context))
          print('reports', request.selection.job_id, {
            id: request.submission_id,
            device: request.device_id,
          });
    });
    attempt(() => {
      for (const { body } of groupIntentJournal(id, storage).load())
        if (sameContext(body.expected_context, context)) {
          const request = body.request;
          print('work-orders', request.selection.job_id, {
            id: request.group_id,
            device: request.device_id,
          });
        }
    });
    attempt(() => {
      for (const request of bookPrintRequests(storage, context))
        print('books', request.selection.job_id, {
          id: request.group_id,
          device: request.device_id,
        });
    });
    attempt(() => {
      const result = printFollowUp(storage, context);
      incomplete ||= result.incomplete;
      for (const flag of result.flags)
        print(
          flag.workflow,
          flag.jobId,
          { id: flag.id, device: flag.device, revision: flag.revision },
          flag.state === 'paused' ? 'Paused print group' : 'Uncertain print submission',
        );
    });
  });
  if (buying) {
    const ids = unconfirmedOrders(context);
    incomplete ||= ids.length > 24;
    const visible = ids.slice(0, 24);
    if (receiving)
      attempt(() => {
        incomplete ||= receiptIndexIncomplete(context);
        for (const saved of savedReceipts(storage, context)) {
          if (visible.some((id) => id.orderId === saved.order && id.commandId === saved.command))
            continue;
          entries.push({
            workflow: 'purchase-orders',
            orderId: saved.order,
            commandId: saved.command,
            receipt: saved,
            title: 'Receipt reply missing on this device',
            note: 'Check the original command before entering another receipt. This reminder contains no receipt details.',
          });
        }
      });
    for (const { orderId, commandId } of visible)
      entries.push({
        workflow: 'purchase-orders',
        orderId,
        commandId,
        title: 'Posting reply missing',
        note: 'Use Check order on the original order. Do not enter the receipt or post again.',
      });
  }
  return { entries, incomplete };
}
