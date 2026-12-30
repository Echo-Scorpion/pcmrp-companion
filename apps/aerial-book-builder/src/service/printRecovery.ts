import { sidecarCall } from '../hooks/useSidecar';
import { canonicalUuid, isContext, sameContext } from '../lib/remoteProtocol';
import type { PacketPages } from './binderReview';
import { documentIdentity } from './documentOriginal';
import type { ServiceContext } from './generated/types.gen';
import { GroupReferenceJournal, groupIntentJournal } from './individualPrintJournal';
import {
  readGroupHistory,
  readGroupStatus,
  validGroupRequest,
  type PrintGroupHead,
} from './individualPrintProtocol';
import type { PrintReference } from './printFollowUp';
import { validReportSelection, type ReportSelection } from './reportFiles';
import {
  PrintIntentJournal,
  readPrintHistory,
  selectionKey,
  type PrintReceipt,
} from './reportPrintProtocol';

export type PrintDestination = {
  context: ServiceContext;
  workflow: 'reports' | 'work-orders' | 'books';
  jobId: string;
  print: PrintReference;
};
export type PrintEvidence =
  | { kind: 'report'; receipt: PrintReceipt }
  | { kind: 'book'; group: PrintGroupHead }
  | { kind: 'individual'; group: PrintGroupHead; pages: PacketPages[]; replaces: string | null };

function unavailable(): never {
  throw new Error(
    'Could not verify the original print record. Check the saved job on its original device.',
  );
}

function checkTarget({ context, workflow, jobId, print }: PrintDestination) {
  if (
    !isContext(context) ||
    !['work-orders', 'books', 'reports'].includes(workflow) ||
    !documentIdentity.test(jobId) ||
    !canonicalUuid(print.id) ||
    !canonicalUuid(print.device) ||
    print.id === '00000000-0000-0000-0000-000000000000' ||
    print.device === '00000000-0000-0000-0000-000000000000' ||
    (print.revision !== undefined && (!Number.isSafeInteger(print.revision) || print.revision < 1))
  )
    unavailable();
}

// A retained request can identify a forgotten PDF. It never authorizes a
// submission. The authenticated native history must still verify the target.
export function printRoot(
  target: PrintDestination,
  selected: ReportSelection | null,
  storage: Storage,
): ReportSelection | null {
  checkTarget(target);
  const { context, jobId, print, workflow } = target;
  const instance = context.instance_id;
  const belongs = (selection: ReportSelection) =>
    validReportSelection(selection) &&
    selection.job_id === jobId &&
    sameContext(selection.context, context);
  if (selected) return belongs(selected) ? selected : null;
  if (workflow === 'reports') {
    const request = new PrintIntentJournal(instance, storage)
      .load()
      .find(
        (row) =>
          row.device_id === print.device &&
          row.submission_id === print.id &&
          belongs(row.selection),
      );
    return request?.selection ?? null;
  }
  if (workflow === 'books') {
    const raw = storage.getItem('pcmrp-service:v1:' + instance + ':' + jobId + ':book-print');
    if (raw === null) return null;
    if (raw.length > 128 * 1024) unavailable();
    const row: unknown = JSON.parse(raw);
    if (!validGroupRequest(row)) unavailable();
    return row.device_id === print.device && row.group_id === print.id && belongs(row.selection)
      ? row.selection
      : null;
  }
  const roots = new Map<string, ReportSelection>();
  for (const request of [
    ...new GroupReferenceJournal(instance, storage).load(),
    ...groupIntentJournal(instance, storage)
      .load()
      .map((row) => row.body.request),
  ]) {
    if (
      request.device_id === print.device &&
      request.group_id === print.id &&
      belongs(request.selection)
    )
      roots.set(selectionKey(request.selection), request.selection);
  }
  if (roots.size > 1) unavailable();
  return roots.values().next().value ?? null;
}

export async function readPrintRecord(
  target: PrintDestination,
  selection: ReportSelection,
  signal: AbortSignal,
): Promise<PrintEvidence> {
  signal.throwIfAborted();
  checkTarget(target);
  const { workflow, print } = target;
  if (
    !validReportSelection(selection) ||
    !sameContext(selection.context, target.context) ||
    selection.job_id !== target.jobId
  )
    unavailable();
  const minimum = print.revision ?? 1;
  if (workflow === 'reports') {
    const history = readPrintHistory(
      await sidecarCall('service.report.print.history', selection),
      selection,
    );
    signal.throwIfAborted();
    const receipt = history.receipts.find((row) => row.request.submission_id === print.id);
    if (history.device_id !== print.device || !receipt || receipt.revision < minimum) unavailable();
    return { kind: 'report', receipt };
  }
  const result =
    workflow === 'books'
      ? await sidecarCall('service.books.print.history', selection)
      : await sidecarCall('service.work-orders.print.history', selection);
  signal.throwIfAborted();
  const history = readGroupHistory(result, selection);
  const group = history.groups.find((row) => row.group_id === print.id);
  if (history.device_id !== print.device || !group || group.revision < minimum) unavailable();
  if (workflow === 'books') return { kind: 'book', group };
  const status = readGroupStatus(
    await sidecarCall('service.work-orders.print.status', { selection, group_id: print.id }),
    selection,
    print.id,
  );
  signal.throwIfAborted();
  if (
    status.request.device_id !== print.device ||
    status.ordinal !== group.ordinal ||
    status.revision !== group.revision ||
    status.admitted !== group.admitted ||
    status.packets.length !== group.packet_count ||
    status.packets.filter((row) => row.attempted).length !== group.attempted ||
    status.packets.filter((row) => row.receipt?.state === 'submitted').length !== group.submitted ||
    status.packets.filter(
      (row) =>
        row.attempted && ((!row.receipt && !row.refused) || row.receipt?.state === 'uncertain'),
    ).length !== group.uncertain
  )
    unavailable();
  return {
    kind: 'individual',
    group,
    replaces: status.request.replaces,
    pages: status.packets.map((packet) => ({
      name: packet.part_number,
      pages: packet.request.selection.artifact.page_count,
    })),
  };
}
