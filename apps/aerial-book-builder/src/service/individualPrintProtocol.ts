import { canonicalUuid, record, sameContext } from '../lib/remoteProtocol';
import { validReportSelection, type ReportSelection } from './reportFiles';
import { validIndividualPart } from './individualIdentity';
import {
  readPrintReceipt,
  validPrintRequest,
  requestKey,
  selectionKey,
  type PrintRequest,
  type PrintReceipt,
  type PrintRejection,
} from './reportPrintProtocol';

export type PrintGroupRequest = Omit<PrintRequest, 'submission_id'> & {
  group_id: string;
  replaces_revision: number | null;
};
export type PrintGroupPacket = {
  part_number: string;
  qty: number;
  has_drawing: boolean;
  request: PrintRequest;
  attempted: boolean;
  receipt: PrintReceipt | null;
  journal_unavailable: boolean;
  refused: PrintRejection['reason'] | null;
};
export type PrintGroupStatus = {
  version: 1;
  request: PrintGroupRequest;
  ordinal: number;
  revision: number;
  admitted: boolean;
  packets: PrintGroupPacket[];
};
export type PrintGroupHead = {
  group_id: string;
  ordinal: number;
  revision: number;
  admitted: boolean;
  packet_count: number;
  attempted: number;
  submitted: number;
  uncertain: number;
};
export type PrintGroupHistory = {
  version: 1;
  device_id: string;
  selection: ReportSelection;
  groups: PrintGroupHead[];
};
const keys = (value: Record<string, unknown>, expected: string) =>
  Object.keys(value).sort().join() === expected;
const id = (value: unknown): value is string =>
  canonicalUuid(value) && value !== '00000000-0000-0000-0000-000000000000';
const uint = (value: unknown, max: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max;
const revision = (value: unknown): value is number => uint(value, 33066) && value >= 1;
const invalid = () =>
  new Error('Work Order print evidence is invalid or changed. Nothing was retried automatically.');
export function groupRequestKey(value: PrintGroupRequest) {
  const { group_id, replaces_revision, ...request } = value;
  return JSON.stringify([requestKey({ ...request, submission_id: group_id }), replaces_revision]);
}
export function validGroupRequest(value: unknown): value is PrintGroupRequest {
  if (
    !record(value) ||
    !keys(
      value,
      'copies,device_id,direct_pdf_confirmed,duplicate_risk_confirmed,group_id,printer_name,replaces,replaces_revision,selection,staple',
    )
  )
    return false;
  const { group_id, replaces_revision, ...request } = value;
  return (
    validPrintRequest({ ...request, submission_id: group_id }) &&
    (value.replaces === null ? replaces_revision === null : revision(replaces_revision))
  );
}
export function readGroupStatus(
  value: unknown,
  selection: ReportSelection,
  groupId?: string,
): PrintGroupStatus {
  if (
    !record(value) ||
    !keys(value, 'admitted,ordinal,packets,request,revision,version') ||
    value.version !== 1 ||
    !validGroupRequest(value.request) ||
    selectionKey(value.request.selection) !== selectionKey(selection) ||
    (groupId !== undefined && value.request.group_id !== groupId) ||
    !uint(value.ordinal, 64) ||
    value.ordinal < 1 ||
    !revision(value.revision) ||
    typeof value.admitted !== 'boolean' ||
    !Array.isArray(value.packets) ||
    value.packets.length > 500
  )
    throw invalid();
  if (!value.admitted) {
    if (value.packets.length || value.revision !== 1) throw invalid();
    return value as PrintGroupStatus;
  }
  if (!value.packets.length || value.revision < 2) throw invalid();
  const group = value.request;
  const parts = new Set<string>(),
    artifacts = new Set([selection.artifact.artifact_id]),
    submissions = new Set<string>();
  const sizes: number[][] = [];
  let bytes = selection.artifact.byte_length,
    minimumRevision = 2,
    unavailable = 0;
  for (const row of value.packets) {
    if (
      !record(row) ||
      !keys(
        row,
        'attempted,has_drawing,journal_unavailable,part_number,qty,receipt,refused,request',
      ) ||
      !validIndividualPart(row.part_number) ||
      !Number.isSafeInteger(row.qty) ||
      (row.qty as number) < 1 ||
      typeof row.has_drawing !== 'boolean' ||
      !validPrintRequest(row.request) ||
      typeof row.attempted !== 'boolean' ||
      typeof row.journal_unavailable !== 'boolean' ||
      (row.refused !== null &&
        !['history_full', 'previous_submission_required', 'original_unavailable'].includes(
          String(row.refused),
        ))
    )
      throw invalid();
    const request = row.request;
    if (
      !sameContext(request.selection.context, selection.context) ||
      request.selection.job_id !== selection.job_id ||
      parts.has(row.part_number) ||
      artifacts.has(request.selection.artifact.artifact_id) ||
      submissions.has(request.submission_id) ||
      request.device_id !== group.device_id ||
      request.printer_name !== group.printer_name ||
      request.copies !== group.copies ||
      request.staple !== group.staple ||
      (group.replaces === null && request.replaces !== null) ||
      (row.has_drawing && request.selection.artifact.page_count < 2)
    )
      throw invalid();
    if (!row.attempted && (row.receipt !== null || row.refused !== null || row.journal_unavailable))
      throw invalid();
    if (row.journal_unavailable && (row.receipt !== null || row.refused !== null)) throw invalid();
    if (row.receipt !== null) {
      const receipt = readPrintReceipt(row.receipt);
      if (
        !row.attempted ||
        row.refused !== null ||
        requestKey(receipt.request) !== requestKey(request)
      )
        throw invalid();
      minimumRevision += receipt.revision;
    }
    minimumRevision += Number(row.attempted) + Number(row.refused !== null);
    unavailable += Number(row.journal_unavailable);
    parts.add(row.part_number);
    artifacts.add(request.selection.artifact.artifact_id);
    submissions.add(request.submission_id);
    sizes.push(...request.selection.artifact.page_sizes);
    bytes += request.selection.artifact.byte_length;
  }
  if (
    bytes > 128 * 1024 * 1024 ||
    JSON.stringify(sizes) !== JSON.stringify(selection.artifact.page_sizes) ||
    value.revision < minimumRevision ||
    value.revision > minimumRevision + 64 + unavailable * 64
  )
    throw invalid();
  return value as PrintGroupStatus;
}
export function readGroupHistory(value: unknown, selection: ReportSelection): PrintGroupHistory {
  if (
    !record(value) ||
    !keys(value, 'device_id,groups,selection,version') ||
    value.version !== 1 ||
    !id(value.device_id) ||
    !validReportSelection(value.selection) ||
    selectionKey(value.selection) !== selectionKey(selection) ||
    !Array.isArray(value.groups) ||
    value.groups.length > 64
  )
    throw invalid();
  const ids = new Set<string>();
  let ordinal = 0;
  for (const row of value.groups) {
    if (
      !record(row) ||
      !keys(row, 'admitted,attempted,group_id,ordinal,packet_count,revision,submitted,uncertain') ||
      !id(row.group_id) ||
      ids.has(row.group_id) ||
      !uint(row.ordinal, 64) ||
      row.ordinal <= ordinal ||
      !revision(row.revision) ||
      typeof row.admitted !== 'boolean' ||
      !uint(row.packet_count, 500) ||
      !uint(row.attempted, row.packet_count) ||
      !uint(row.submitted, row.attempted) ||
      !uint(row.uncertain, row.attempted - row.submitted) ||
      (row.admitted
        ? row.packet_count < 1 || row.revision < 2
        : row.packet_count !== 0 || row.revision !== 1)
    )
      throw invalid();
    ids.add(row.group_id);
    ordinal = row.ordinal;
  }
  return value as PrintGroupHistory;
}
export function assertGroupProgress(before: PrintGroupStatus, after: PrintGroupStatus) {
  if (
    groupRequestKey(before.request) !== groupRequestKey(after.request) ||
    before.ordinal !== after.ordinal ||
    after.revision < before.revision ||
    (before.admitted && !after.admitted)
  )
    throw invalid();
  if (!before.admitted) return;
  if (before.packets.length !== after.packets.length) throw invalid();
  before.packets.forEach((row, index) => {
    const next = after.packets[index];
    if (
      requestKey(row.request) !== requestKey(next.request) ||
      row.part_number !== next.part_number ||
      row.qty !== next.qty ||
      row.has_drawing !== next.has_drawing ||
      (row.attempted && !next.attempted) ||
      (row.refused !== null && row.refused !== next.refused) ||
      (row.receipt !== null &&
        (next.receipt === null ||
          next.receipt.revision < row.receipt.revision ||
          next.receipt.bytes_written < row.receipt.bytes_written ||
          next.receipt.bytes_expected !== row.receipt.bytes_expected ||
          (row.receipt.end_doc_confirmed && !next.receipt.end_doc_confirmed) ||
          (row.receipt.cleanup_failed && !next.receipt.cleanup_failed) ||
          (row.receipt.spool_job_id !== null &&
            row.receipt.spool_job_id !== next.receipt.spool_job_id) ||
          (row.receipt.revision === next.receipt.revision &&
            receiptKey(row.receipt) !== receiptKey(next.receipt))))
    )
      throw invalid();
  });
  if (before.revision === after.revision && groupEvidenceKey(before) !== groupEvidenceKey(after))
    throw invalid();
}

function receiptKey(value: PrintReceipt) {
  const spool = value.spool;
  return JSON.stringify([
    requestKey(value.request),
    value.device_id,
    value.revision,
    value.observed_at,
    value.state,
    value.spool_job_id,
    value.bytes_expected,
    value.bytes_written,
    value.end_doc_confirmed,
    value.win32_error,
    value.cleanup_failed,
    spool && [
      spool.state,
      spool.job_id,
      spool.status_bits,
      spool.total_pages,
      spool.pages_printed,
      spool.win32_error,
    ],
  ]);
}
function groupEvidenceKey(value: PrintGroupStatus) {
  return JSON.stringify([
    value.admitted,
    value.packets.map((row) => [
      row.part_number,
      row.qty,
      row.has_drawing,
      requestKey(row.request),
      row.attempted,
      row.journal_unavailable,
      row.refused,
      row.receipt && receiptKey(row.receipt),
    ]),
  ]);
}
export function assertGroupHeads(
  before: readonly PrintGroupHead[],
  after: readonly PrintGroupHead[],
) {
  for (const previous of before) {
    const next = after.find((row) => row.group_id === previous.group_id);
    if (
      !next ||
      previous.ordinal !== next.ordinal ||
      next.revision < previous.revision ||
      (previous.admitted && (!next.admitted || previous.packet_count !== next.packet_count)) ||
      next.attempted < previous.attempted ||
      next.submitted < previous.submitted ||
      next.uncertain < previous.uncertain ||
      (next.revision === previous.revision &&
        JSON.stringify([
          next.admitted,
          next.packet_count,
          next.attempted,
          next.submitted,
          next.uncertain,
        ]) !==
          JSON.stringify([
            previous.admitted,
            previous.packet_count,
            previous.attempted,
            previous.submitted,
            previous.uncertain,
          ]))
    )
      throw invalid();
  }
}
