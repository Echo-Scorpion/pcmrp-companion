import { sidecarCall } from '../hooks/useSidecar';
import { isContext, record } from '../lib/remoteProtocol';
import { validDocumentOriginal as validOriginal } from './documentOriginal';
import type { OriginalPdf, ReportWorkResponse, ServiceContext } from './generated/types.gen';

export type ReportSelection = {
  context: ServiceContext;
  job_id: string;
  artifact: OriginalPdf;
};
export type ReportFileAction = 'status' | 'download' | 'open' | 'save';
const identity = /^(?!0{32}$)[0-9a-f]{32}$/;

/** Closed device identity, also used when restoring a retained print intent. */
export function validReportSelection(value: unknown): value is ReportSelection {
  return (
    record(value) &&
    Object.keys(value).sort().join() === 'artifact,context,job_id' &&
    isContext(value.context) &&
    typeof value.job_id === 'string' &&
    identity.test(value.job_id) &&
    validOriginal(value.artifact) &&
    Object.keys(value.artifact).sort().join() ===
      'artifact_id,byte_length,page_count,page_sizes,sha256,version'
  );
}

/** Select identities/metadata only; the native authenticated read proves them. */
export function reportSelection(job: ReportWorkResponse): ReportSelection {
  const original = job.pdf?.artifact;
  if (
    job.contract !== 'companion-v1' ||
    job.operation !== 'generate' ||
    job.state !== 'completed' ||
    job.error !== null ||
    !identity.test(job.job_id) ||
    !isContext(job.context) ||
    !validOriginal(original)
  ) {
    throw new Error('A completed Report with verified original metadata is required.');
  }
  return {
    context: { instance_id: job.context.instance_id, actor_sid: job.context.actor_sid },
    job_id: job.job_id,
    artifact: {
      version: 1,
      artifact_id: original.artifact_id,
      sha256: original.sha256,
      byte_length: original.byte_length,
      page_count: original.page_count,
      page_sizes: original.page_sizes.map(([width, height]) => [width, height]),
    },
  };
}

/** False means absent for status, or a cancelled native Save dialog. */
export async function reportFileAction(action: ReportFileAction, selection: ReportSelection) {
  const value = await sidecarCall<unknown>(`service.report.${action}`, selection);
  const field = action === 'save' ? 'saved' : action === 'open' ? 'launched' : 'available';
  if (
    !record(value) ||
    Object.keys(value).join() !== field ||
    typeof value[field] !== 'boolean' ||
    ((action === 'open' || action === 'download') && value[field] !== true)
  ) {
    throw new Error('The native Report action returned an invalid receipt.');
  }
  return value[field];
}
