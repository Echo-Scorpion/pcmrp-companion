import { sidecarCall } from '../hooks/useSidecar';
import { downloadReport } from './client';
import { uuid } from '../lib/commandJournal';

export type LocalPdf = { reportId: string; sha256: string; pages: number; length: number };

let statusTail: Promise<unknown> = Promise.resolve();
let waitingStatuses = 0;

export async function cachedPdf(reportId: string): Promise<LocalPdf | null> {
  // A retained Report list can mount all 32 controls at once. Serialize these
  // local reads before native admission; each read starts after prior I/O ends.
  if (waitingStatuses >= 32) throw new Error('PDF checks are busy');
  waitingStatuses++;
  const read = statusTail.then(() =>
    sidecarCall<LocalPdf | null>('pilot.artifact.status', { reportId }),
  );
  statusTail = read
    .catch(() => {})
    .finally(() => {
      waitingStatuses--;
    });
  const value = await read;
  if (value === null) return null;
  if (
    !value ||
    Object.keys(value).sort().join() !== 'length,pages,reportId,sha256' ||
    value.reportId !== reportId ||
    !uuid.test(value.reportId) ||
    typeof value.sha256 !== 'string' ||
    !/^[0-9a-f]{64}$/.test(value.sha256) ||
    !Number.isInteger(value.pages) ||
    value.pages < 1 ||
    value.pages > 4 ||
    !Number.isInteger(value.length) ||
    value.length < 1 ||
    value.length > 1048576
  )
    throw new Error('Invalid retained PDF response');
  return value;
}

export async function downloadPdf(reportId: string): Promise<LocalPdf> {
  const result = await downloadReport({
    headers: { 'X-PCMRP-Contract': 'pilot-v2' },
    path: { report_id: reportId },
    parseAs: 'blob',
  });
  if (
    result.response?.status !== 200 ||
    result.response.headers.get('X-PCMRP-Local-Artifact') !== reportId
  )
    throw new Error('PDF was not retained by the native client');
  const local = await cachedPdf(reportId);
  if (!local) throw new Error('PDF is unavailable locally');
  return local;
}

export async function openPdf(reportId: string) {
  const result = await sidecarCall<{ launched: boolean }>('pilot.artifact.open', { reportId });
  if (!result || Object.keys(result).join() !== 'launched' || result.launched !== true)
    throw new Error('PDF viewer handoff was not confirmed');
}

export async function savePdf(reportId: string): Promise<boolean> {
  const result = await sidecarCall<{ saved: boolean }>('pilot.artifact.save', { reportId });
  if (!result || Object.keys(result).join() !== 'saved' || typeof result.saved !== 'boolean')
    throw new Error('PDF save was not confirmed');
  return result.saved;
}
