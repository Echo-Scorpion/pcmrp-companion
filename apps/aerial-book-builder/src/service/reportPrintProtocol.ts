import { canonicalUuid, record } from '../lib/remoteProtocol';
import { validReportSelection, type ReportSelection } from './reportFiles';

export const staples = [
  'None',
  'StapleTopLeft',
  'StapleTopRight',
  'StapleDualLeft',
  'StapleDualTop',
] as const;
export type PrintRequest = {
  submission_id: string;
  device_id: string;
  selection: ReportSelection;
  printer_name: string;
  copies: number;
  staple: (typeof staples)[number];
  direct_pdf_confirmed: boolean;
  replaces: string | null;
  duplicate_risk_confirmed: boolean;
};
export type PrinterQueue = { name: string; attributes: number };
export type SpoolEvidence = {
  state: 'observed' | 'missing' | 'identity_mismatch' | 'unavailable';
  job_id: number | null;
  status_bits: number | null;
  total_pages: number | null;
  pages_printed: number | null;
  win32_error: number | null;
};
export type PrintReceipt = {
  version: 1;
  device_id: string;
  request: PrintRequest;
  revision: number;
  observed_at: number;
  state: 'not_submitted' | 'submitted' | 'uncertain';
  spool_job_id: number | null;
  bytes_expected: number;
  bytes_written: number;
  end_doc_confirmed: boolean;
  win32_error: number | null;
  cleanup_failed: boolean;
  spool: SpoolEvidence | null;
};
export type PrintHistory = {
  version: 1;
  device_id: string;
  selection: ReportSelection;
  receipts: PrintReceipt[];
};
export type PrintRejection = {
  version: 1;
  device_id: string;
  request: PrintRequest;
  not_submitted: true;
  reason: 'history_full' | 'previous_submission_required' | 'original_unavailable';
};
export function readPrintOutcome(value: unknown): PrintReceipt | PrintRejection {
  if (
    record(value) &&
    keys(value, 'device_id,not_submitted,reason,request,version') &&
    value.version === 1 &&
    id(value.device_id) &&
    validPrintRequest(value.request) &&
    value.device_id === value.request.device_id &&
    value.not_submitted === true &&
    ['history_full', 'previous_submission_required', 'original_unavailable'].includes(
      String(value.reason),
    )
  )
    return value as PrintRejection;
  return readPrintReceipt(value);
}
const keys = (value: Record<string, unknown>, expected: string) =>
  Object.keys(value).sort().join() === expected;
const id = (value: unknown): value is string =>
  canonicalUuid(value) && value !== '00000000-0000-0000-0000-000000000000';
const uint = (value: unknown, max = 4294967295): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max;
const nullableUint = (value: unknown) => value === null || uint(value);
const name = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 512 &&
  !Array.from(value).some(
    (c) => c.charCodeAt(0) < 32 || (c.charCodeAt(0) >= 127 && c.charCodeAt(0) <= 159),
  );

export function selectionKey(value: ReportSelection) {
  const a = value.artifact;
  return JSON.stringify([
    value.context.instance_id,
    value.context.actor_sid,
    value.job_id,
    a.version,
    a.artifact_id,
    a.sha256,
    a.byte_length,
    a.page_count,
    a.page_sizes,
  ]);
}
export function requestKey(value: PrintRequest) {
  return JSON.stringify([
    value.submission_id,
    value.device_id,
    selectionKey(value.selection),
    value.printer_name,
    value.copies,
    value.staple,
    value.direct_pdf_confirmed,
    value.replaces,
    value.duplicate_risk_confirmed,
  ]);
}
export function validPrintRequest(value: unknown): value is PrintRequest {
  return (
    record(value) &&
    keys(
      value,
      'copies,device_id,direct_pdf_confirmed,duplicate_risk_confirmed,printer_name,replaces,selection,staple,submission_id',
    ) &&
    id(value.submission_id) &&
    id(value.device_id) &&
    validReportSelection(value.selection) &&
    name(value.printer_name) &&
    uint(value.copies, 99) &&
    value.copies >= 1 &&
    typeof value.staple === 'string' &&
    (staples as readonly string[]).includes(value.staple) &&
    value.direct_pdf_confirmed === true &&
    (value.replaces === null || (id(value.replaces) && value.replaces !== value.submission_id)) &&
    value.duplicate_risk_confirmed === (value.replaces !== null)
  );
}
function validSpool(value: unknown): value is SpoolEvidence {
  return (
    record(value) &&
    keys(value, 'job_id,pages_printed,state,status_bits,total_pages,win32_error') &&
    ['observed', 'missing', 'identity_mismatch', 'unavailable'].includes(String(value.state)) &&
    nullableUint(value.job_id) &&
    value.job_id !== 0 &&
    nullableUint(value.status_bits) &&
    nullableUint(value.total_pages) &&
    nullableUint(value.pages_printed) &&
    nullableUint(value.win32_error) &&
    (value.state === 'observed'
      ? value.job_id !== null &&
        value.status_bits !== null &&
        value.total_pages !== null &&
        value.pages_printed !== null &&
        value.win32_error === null
      : value.job_id === null &&
        value.status_bits === null &&
        value.total_pages === null &&
        value.pages_printed === null)
  );
}
export function readPrintReceipt(value: unknown): PrintReceipt {
  if (
    !record(value) ||
    !keys(
      value,
      'bytes_expected,bytes_written,cleanup_failed,device_id,end_doc_confirmed,observed_at,request,revision,spool,spool_job_id,state,version,win32_error',
    ) ||
    value.version !== 1 ||
    !id(value.device_id) ||
    !validPrintRequest(value.request) ||
    value.device_id !== value.request.device_id ||
    !uint(value.revision, 64) ||
    value.revision < 1 ||
    !uint(value.observed_at, 253402300799) ||
    !['not_submitted', 'submitted', 'uncertain'].includes(String(value.state)) ||
    !nullableUint(value.spool_job_id) ||
    value.spool_job_id === 0 ||
    !uint(value.bytes_expected, 64 * 1024 * 1024 + 256) ||
    value.bytes_expected < value.request.selection.artifact.byte_length ||
    value.bytes_expected > value.request.selection.artifact.byte_length + 256 ||
    !uint(value.bytes_written, value.bytes_expected) ||
    typeof value.end_doc_confirmed !== 'boolean' ||
    value.end_doc_confirmed !== (value.state === 'submitted') ||
    (value.state === 'submitted' &&
      (value.bytes_written !== value.bytes_expected || value.spool_job_id === null)) ||
    !nullableUint(value.win32_error) ||
    typeof value.cleanup_failed !== 'boolean' ||
    (value.spool !== null && !validSpool(value.spool))
  ) {
    throw new Error('The native print receipt is invalid. Nothing was retried automatically.');
  }
  return value as PrintReceipt;
}
export function readPrintHistory(value: unknown, selection: ReportSelection): PrintHistory {
  if (
    !record(value) ||
    !keys(value, 'device_id,receipts,selection,version') ||
    value.version !== 1 ||
    !id(value.device_id) ||
    !validReportSelection(value.selection) ||
    selectionKey(value.selection) !== selectionKey(selection) ||
    !Array.isArray(value.receipts) ||
    value.receipts.length > 256
  )
    throw new Error('Print history could not be verified.');
  const receipts = value.receipts.map(readPrintReceipt);
  if (
    new Set(receipts.map((item) => item.request.submission_id)).size !== receipts.length ||
    receipts.some(
      (item) =>
        item.device_id !== value.device_id ||
        selectionKey(item.request.selection) !== selectionKey(selection),
    )
  )
    throw new Error('Print history belongs to another original or device.');
  return { version: 1, device_id: value.device_id, selection, receipts };
}
export function readPrinters(value: unknown): PrinterQueue[] {
  if (
    !Array.isArray(value) ||
    value.length > 1024 ||
    value.some(
      (item) =>
        !record(item) ||
        !keys(item, 'attributes,name') ||
        !name(item.name) ||
        !uint(item.attributes),
    ) ||
    new Set(value.map((item) => item.name)).size !== value.length
  )
    throw new Error('Windows returned an invalid printer list.');
  return value as PrinterQueue[];
}

/** Pending webview intent is bound to the native device before any submit IPC. */
export class PrintIntentJournal {
  private readonly prefix: string;
  private readonly storage: Storage;
  private readonly instance: string;
  constructor(instance: string, storage: Storage) {
    if (!id(instance)) throw new Error('Invalid print service');
    this.instance = instance;
    this.storage = storage;
    this.prefix = `pcmrp-service:v1:${instance}:report-print-command:`;
  }
  load(): PrintRequest[] {
    if (this.storage.length > 1000) throw new Error('Print recovery index exceeds its bound');
    const requests: PrintRequest[] = [];
    for (let index = 0; index < this.storage.length; index++) {
      const key = this.storage.key(index);
      if (!key?.startsWith(this.prefix)) continue;
      const raw = this.storage.getItem(key);
      if (!raw || new TextEncoder().encode(raw).length > 128 * 1024)
        throw new Error('Invalid retained print intent');
      const value: unknown = JSON.parse(raw);
      if (
        !record(value) ||
        !keys(value, 'request,version') ||
        value.version !== 1 ||
        !validPrintRequest(value.request) ||
        value.request.selection.context.instance_id !== this.instance ||
        key !== this.prefix + value.request.submission_id ||
        requests.length >= 16
      )
        throw new Error('Invalid retained print ownership');
      requests.push(value.request);
    }
    return requests;
  }
  retain(request: PrintRequest) {
    if (
      !validPrintRequest(request) ||
      request.selection.context.instance_id !== this.instance ||
      this.load().length >= 16
    )
      throw new Error('Cannot retain another print intent');
    const key = this.prefix + request.submission_id;
    if (this.storage.getItem(key) !== null) throw new Error('Print identity is already retained');
    const raw = JSON.stringify({ version: 1, request });
    if (new TextEncoder().encode(raw).length > 128 * 1024)
      throw new Error('Print intent exceeds its bound');
    this.storage.setItem(key, raw);
    if (this.storage.getItem(key) !== raw) throw new Error('Print intent was not saved');
  }
  acknowledge(request: PrintRequest) {
    const prior = this.load().find((item) => item.submission_id === request.submission_id);
    if (!prior || requestKey(prior) !== requestKey(request))
      throw new Error('Retained print identity changed');
    const key = this.prefix + request.submission_id;
    this.storage.removeItem(key);
    if (this.storage.getItem(key) !== null)
      throw new Error('Print recovery storage could not be cleared');
  }
}
