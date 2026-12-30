import { canonicalUuid, counter, record } from '../lib/remoteProtocol';
import type {
  OperatorTraceEvent,
  OperatorTraceResponse,
  ServiceContext,
} from './generated/types.gen';
import { validIndividualPart } from './individualIdentity';
import { evidenceEnvelope } from './reviewEvidence';

export type TraceTarget =
  | { workflow: 'ecns'; part: string; proposalId: string }
  | { workflow: 'purchase-orders'; orderId: string; revision: string }
  | { workflow: 'inventory'; part: string };

export function traceTarget(event: OperatorTraceEvent, part: string): TraceTarget | null {
  if (event.kind === 'part_ecn' && event.proposal_id)
    return { workflow: 'ecns', part, proposalId: event.proposal_id };
  if (event.kind === 'purchase' && event.order_id)
    return { workflow: 'purchase-orders', orderId: event.order_id, revision: event.revision };
  return null;
}

function safe(text: unknown, limit: number) {
  return (
    typeof text === 'string' &&
    text.length > 0 &&
    text.length <= limit &&
    !/[^A-Za-z0-9 ,.'()#&%+\-·→:]|S-\d+-\d+-|(?:\d{1,3}\.){3}\d{1,3}|\b(?:password|login|username|token|credential|bearer)\b/i.test(
      text,
    )
  );
}

function invalid(): never {
  throw new Error('Part history could not be verified.');
}

export function partTrace(value: unknown, context: ServiceContext, part: string, buying: boolean) {
  if (
    !evidenceEnvelope(value, context, 'context,contract,events,has_more,part_number,purchasing') ||
    !validIndividualPart(part) ||
    value.part_number !== part ||
    typeof value.has_more !== 'boolean' ||
    typeof value.purchasing !== 'boolean' ||
    (value.purchasing && !buying) ||
    !Array.isArray(value.events) ||
    value.events.length > 64
  )
    invalid();
  const sizes = { classification: 0, part_ecn: 0, purchase: 0, publication: 0 };
  let previous = '';
  for (const row of value.events) {
    if (
      !record(row) ||
      Object.keys(row).sort().join() !==
        'kind,occurred_at,order_id,proposal_id,reason,revision,summary' ||
      typeof row.kind !== 'string' ||
      !Object.hasOwn(sizes, row.kind) ||
      typeof row.occurred_at !== 'string' ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(row.occurred_at) ||
      !Number.isFinite(Date.parse(row.occurred_at)) ||
      new Date(row.occurred_at).toISOString().slice(0, 19) !== row.occurred_at.slice(0, 19) ||
      (previous && previous < row.occurred_at) ||
      !counter(row.revision) ||
      !safe(row.summary, 300) ||
      (row.reason !== null &&
        (!['part_ecn', 'purchase'].includes(row.kind) || !safe(row.reason, 200))) ||
      (row.proposal_id !== null && (row.kind !== 'part_ecn' || !canonicalUuid(row.proposal_id))) ||
      (row.kind === 'purchase'
        ? !value.purchasing || !counter(row.order_id)
        : row.order_id !== null)
    )
      invalid();
    if (++sizes[row.kind as keyof typeof sizes] > 16) invalid();
    previous = row.occurred_at;
  }
  return value as OperatorTraceResponse;
}
