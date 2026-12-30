import { sameContext } from '../lib/remoteProtocol';
import { readEngineeringBomAnalysis } from './generated/sdk.gen';
import type { BomAnalysisQuery, ServiceContext } from './generated/types.gen';

export type BomAuthority = { context: ServiceContext; onAccessLost: () => void };

export async function readBomAnalysis(
  authority: BomAuthority,
  query: BomAnalysisQuery,
  signal: AbortSignal,
) {
  const reply = await readEngineeringBomAnalysis({
    headers: { 'X-PCMRP-Contract': 'companion-v1' },
    body: query,
    signal,
  });
  signal.throwIfAborted();
  if (
    reply.response?.status === 401 ||
    reply.response?.status === 403 ||
    reply.response?.status === 426 ||
    reply.error?.error === 'context_changed' ||
    (reply.data && !sameContext(reply.data.context, authority.context))
  ) {
    authority.onAccessLost();
    throw new Error('Your Windows session changed. Reopen Engineering.');
  }
  if (reply.error?.error === 'bom_unit_confirmation')
    throw new Error(
      'A saved stock unit is missing or changed. Check Quantities & reports and confirm the affected usage before estimating materials.',
    );
  if (reply.response?.status === 409)
    throw new Error(
      'The source changed or a BOM is recursive. Review the source and any selected child drafts.',
    );
  if (reply.error?.error === 'bom_analysis_limit')
    throw new Error(
      'This report exceeds the service limits. Try fewer levels, a smaller assembly or a smaller build quantity.',
    );
  if (
    !reply.data ||
    reply.data.contract !== 'companion-v1' ||
    !reply.data.analysis ||
    reply.data.analysis.parent_part_number !== query.parent_part_number ||
    reply.data.analysis.mode !== query.mode
  )
    throw new Error('Could not load the Engineering analysis. Try again.');
  return reply.data.analysis;
}
