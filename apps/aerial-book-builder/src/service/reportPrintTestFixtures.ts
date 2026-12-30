import { reportSelection, type ReportSelection } from './reportFiles';
import { generated } from './reportTestFixtures';
import type { PrintRequest, PrintReceipt } from './reportPrintProtocol';
export const printDevice = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const printQueue = 'Fixture direct-PDF queue';
export function printRequest(
  selection: ReportSelection = reportSelection(generated()),
): PrintRequest {
  return {
    submission_id: crypto.randomUUID(),
    device_id: printDevice,
    selection,
    printer_name: printQueue,
    copies: 1,
    staple: 'None',
    direct_pdf_confirmed: true,
    replaces: null,
    duplicate_risk_confirmed: false,
  };
}
/** Synthetic edge receipt; does not contact a printer or establish physical output. */
export function printReceipt(
  request: PrintRequest,
  state: PrintReceipt['state'] = 'submitted',
): PrintReceipt {
  return {
    version: 1,
    device_id: request.device_id,
    request,
    revision: 6,
    observed_at: 1793810000,
    state,
    spool_job_id: state === 'not_submitted' ? null : 701,
    bytes_expected: request.selection.artifact.byte_length + 42,
    bytes_written: state === 'submitted' ? request.selection.artifact.byte_length + 42 : 0,
    end_doc_confirmed: state === 'submitted',
    win32_error: state === 'uncertain' ? 1722 : null,
    cleanup_failed: false,
    spool:
      state === 'submitted'
        ? {
            state: 'observed',
            job_id: 701,
            status_bits: 0x80,
            total_pages: 1,
            pages_printed: 1,
            win32_error: null,
          }
        : null,
  };
}
