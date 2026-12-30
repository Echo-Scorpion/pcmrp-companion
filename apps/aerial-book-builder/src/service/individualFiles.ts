import { sidecarCall } from '../hooks/useSidecar';
import { record } from '../lib/remoteProtocol';
import { readIndividualJob } from './individualProtocol';
import type { IndividualWorkResponse, OriginalPdf, ServiceContext } from './generated/types.gen';

export type IndividualSelection = {
  context: ServiceContext;
  job_id: string;
  artifact: OriginalPdf;
};
export type IndividualFileAction = 'status' | 'download' | 'open' | 'save';

/** Metadata selects an original; the native authenticated owner proves membership. */
export function individualSelection(
  value: IndividualWorkResponse,
  artifactId?: string,
): IndividualSelection {
  const job = readIndividualJob(value, value.context);
  if (job.operation !== 'generate' || job.state !== 'completed' || !job.pdf)
    throw new Error('Select a completed Work Order PDF.');
  const artifact =
    artifactId === undefined
      ? job.pdf.artifact
      : [job.pdf.artifact, ...job.pdf.packets.map((row) => row.artifact)].find(
          (row) => row.artifact_id === artifactId,
        );
  if (!artifact) throw new Error('This original is not a member of the retained Work Order group.');
  return structuredClone({ context: job.context, job_id: job.job_id, artifact });
}

export async function individualFileAction(
  action: IndividualFileAction,
  selection: IndividualSelection,
) {
  const value = await sidecarCall<unknown>(`service.work-orders.${action}`, selection);
  const field = action === 'save' ? 'saved' : action === 'open' ? 'launched' : 'available';
  if (
    !record(value) ||
    Object.keys(value).join() !== field ||
    typeof value[field] !== 'boolean' ||
    ((action === 'open' || action === 'download') && value[field] !== true)
  )
    throw new Error('The native Work Order action returned an invalid receipt.');
  return value[field];
}
