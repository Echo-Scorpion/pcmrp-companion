import { sameContext } from '../lib/remoteProtocol';
import { retainedWrite } from './buyerCommand';
import { queryInventory, readLeadHistory, readObservedLeads, reviewObservedLead } from './client';
import type {
  InventoryResponse,
  InventoryRow,
  LeadBasis,
  LeadGroup,
  LeadReceipt,
  LeadReport,
  LeadReview,
  LeadSourceReport,
  ServiceContext,
} from './generated/types.gen';

const headers = { 'X-PCMRP-Contract': 'companion-v1' } as const;
export const leadPageSize = 30;
export type LeadScope = LeadBasis['kind'] | 'history';
export type LeadReader = {
  context: ServiceContext;
  generation: string;
  policy: string;
  onAccessLost: () => void;
};
export type LeadSelection = { scope: LeadScope; search: string; offset: number; basis?: LeadBasis };
export type LeadVisit = { authority: string; initialKind: LeadScope; initialSearch: string };

// The shell only supplies Inventory link props to the visible page. Its absence
// while hidden must not turn a linked visit into a fresh, unfiltered visit.
export function leadVisit(previous: LeadVisit | null, next: LeadVisit | null, active: boolean) {
  if (!next) return null;
  if (previous?.authority !== next.authority) return active ? next : null;
  if (
    !active ||
    (previous.initialKind === next.initialKind && previous.initialSearch === next.initialSearch)
  )
    return previous;
  return next;
}

export type ConfiguredLead = Pick<InventoryRow, 'lead_days' | 'lead_source'>;
export type LeadResult =
  | { history: LeadSourceReport }
  | { report: LeadReport; configured: ConfiguredLead | null };

type Reply<T> = { data?: T; response?: Response; error?: { error?: string } };
type Result = LeadReceipt | LeadReport | LeadSourceReport | InventoryResponse;

export class LeadAccessLost extends Error {}
export class LeadConflict extends Error {}

export function sameBasis(left: LeadBasis, right: LeadBasis) {
  return (
    left.kind === right.kind &&
    left.part_number === right.part_number &&
    left.supplier_id === right.supplier_id &&
    left.site === right.site &&
    left.unit === right.unit &&
    left.revision === right.revision &&
    left.lot === right.lot
  );
}

// Keep only submitted decisions in the authorized window. The original group
// supplies the evidence and expected revision even if a later read has changed.
export type LeadAttempt = {
  visit: LeadVisit;
  search: string;
  page: number;
  detailPage: number;
  group: LeadGroup;
  action: LeadReview['action'];
  reason: string;
  conflict?: string;
};
export type LeadReviewChange =
  | { type: 'remember'; attempt: LeadAttempt }
  | { type: 'remove'; basis: LeadBasis }
  | { type: 'denied' };

export function updateLeadReviews(reviews: LeadAttempt[], change: LeadReviewChange): LeadAttempt[] {
  if (change.type === 'denied') return [];
  if (change.type === 'remove')
    return reviews.filter((item) => !sameBasis(item.group.basis, change.basis));
  const next = change.attempt;
  return [
    next,
    ...reviews.filter(
      (item) =>
        item.visit.authority === next.visit.authority &&
        !sameBasis(item.group.basis, next.group.basis),
    ),
  ];
}

// A returning link restores its last unresolved group. Within a visit, match
// the complete basis so another supplier, lot or revision gets its own form.
export function leadReviewFor(reviews: LeadAttempt[], visit: LeadVisit, basis?: LeadBasis) {
  return reviews.find(
    (item) =>
      item.visit.authority === visit.authority &&
      (basis
        ? sameBasis(item.group.basis, basis)
        : item.visit.initialKind === visit.initialKind &&
          item.visit.initialSearch === visit.initialSearch),
  );
}

function checked<T extends Result>(reply: Reply<T>, reader: LeadReader, signal: AbortSignal): T {
  signal.throwIfAborted();
  const { data, error, response } = reply;
  if (
    response?.status === 401 ||
    response?.status === 403 ||
    error?.error === 'context_changed' ||
    (data && !sameContext(data.context, reader.context))
  ) {
    reader.onAccessLost();
    throw new LeadAccessLost('Access changed. Check your sign-in and refresh Lead Times.');
  }
  if (response?.status === 409) {
    throw new LeadConflict(
      error?.error === 'no_lead_sample'
        ? 'There is no eligible estimate to publish. Refresh to check the observations.'
        : 'The records or review changed. Refresh and check the latest evidence before continuing.',
    );
  }
  if (response?.status === 400 || response?.status === 422)
    throw new LeadConflict(
      'The service rejected the details. Refresh and check the selection and review reason.',
    );
  if (response?.status === 404 || response?.status === 426)
    throw new LeadConflict('Lead Times is unavailable on this service version.');
  if (response?.status !== 200 || data?.contract !== 'companion-v1')
    throw new Error('The service did not confirm the request.');
  return data;
}

async function configuredLead(reader: LeadReader, part: string, signal: AbortSignal) {
  if (!part) return null;
  try {
    const response = await queryInventory({
      body: {
        require_purchasing: true,
        column_filters: { partno: { type: 'set', values: [part] } },
        limit: 1,
      },
      headers,
      signal,
    });
    const view = checked<InventoryResponse>(response, reader, signal);
    const row = view.result.items[0];
    if (
      view.generation_id === reader.generation &&
      view.policy_revision === reader.policy &&
      view.result.total === 1 &&
      row?.partno === part
    )
      return { lead_days: row.lead_days, lead_source: row.lead_source };
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof LeadAccessLost) throw error;
  }
  return null;
}

export async function loadLeads(
  reader: LeadReader,
  selection: LeadSelection,
  signal: AbortSignal,
): Promise<LeadResult> {
  const { scope, basis, offset, search } = selection;
  const page = {
    expected_context: reader.context,
    limit: leadPageSize,
    offset,
    search: basis ? '' : search,
  };
  if (scope === 'history') {
    const history = checked<LeadSourceReport>(
      await readLeadHistory({ body: page, headers, signal }),
      reader,
      signal,
    );
    if (history.generation_id !== reader.generation)
      throw new LeadConflict('The source changed. Refresh to see current purchase history.');
    return { history };
  }
  const report = checked<LeadReport>(
    await readObservedLeads({ body: { ...page, kind: scope, basis }, headers, signal }),
    reader,
    signal,
  );
  if (
    report.kind !== scope ||
    report.groups.some(
      (group) => group.basis.kind !== scope || (basis && !sameBasis(basis, group.basis)),
    ) ||
    (basis && report.groups.length > 1)
  )
    throw new LeadConflict('The service returned a different group. Refresh to continue.');
  const configured =
    basis && report.groups.length ? await configuredLead(reader, basis.part_number, signal) : null;
  return { report, configured };
}

export function saveLeadReview(
  reader: LeadReader,
  group: LeadGroup,
  action: LeadReview['action'],
  reason: string,
  signal: AbortSignal,
) {
  const body: LeadReview = {
    expected_context: reader.context,
    expected_evidence: group.evidence,
    expected_revision: group.latest?.revision ?? '0',
    basis: group.basis,
    action,
    reason: reason.trim(),
  };
  return retainedWrite(
    'observed-lead-review',
    reader.context,
    body,
    async (id) => {
      const receipt = checked<LeadReceipt>(
        await reviewObservedLead({
          body,
          headers: { ...headers, 'X-PCMRP-Command-Id': id },
          signal,
        }),
        reader,
        signal,
      );
      const value = receipt.decision;
      if (
        !sameBasis(value.basis, group.basis) ||
        value.action !== action ||
        value.evidence !== group.evidence ||
        value.reason !== body.reason ||
        value.revision !== String(BigInt(body.expected_revision) + 1n) ||
        value.days !== (action === 'publish' ? group.estimate.days : null)
      )
        // A mismatched success reply cannot rule out a committed review.
        throw new Error('The service could not confirm this decision. Refresh the review history.');
      return value;
    },
    signal,
  );
}
