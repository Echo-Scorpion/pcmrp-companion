import { sameContext } from '../lib/remoteProtocol';
import { retainedWrite } from './buyerCommand';
import { client } from './generated/client.gen';
import type { BuyerReportResponse, InventoryResponse, ServiceContext } from './generated/types.gen';
import type { ReviewCommand, ReviewPage } from './planReview';
import { validPromises, type PromiseReport } from './promiseScore';
import { planningPartNumber } from './deliveryEvidence';
import type { BuyerIdentity } from './purchaseClient';
import type { SupplyPreview, SupplyProposal, SupplyTarget } from './supplyPreview';

type Reply = { contract: 'companion-v1'; context: ServiceContext };
export type Selection = Omit<BuyerReportResponse, 'result'>;

export function samePlan(view: Selection, reply: Selection) {
  return (
    sameContext(view.context, reply.context) &&
    view.role === reply.role &&
    view.generation_id === reply.generation_id &&
    view.policy_revision === reply.policy_revision &&
    view.freshness.last_load === reply.freshness.last_load
  );
}

// Keep planning requests on the generated client's service transport and the
// same native admission path as the other inventory and buyer reads.
async function request<T extends Reply>(
  owner: BuyerIdentity,
  signal: AbortSignal,
  url: string,
  body: object,
  commandId?: string,
) {
  const { data, response } = await client.post<{ 200: T }, { default: { error: string } }>({
    url,
    signal,
    body,
    headers: {
      'Content-Type': 'application/json',
      'X-PCMRP-Contract': 'companion-v1',
      ...(commandId ? { 'X-PCMRP-Command-Id': commandId } : {}),
    },
  });
  signal.throwIfAborted();
  if (
    response?.status === 401 ||
    response?.status === 403 ||
    (data && !sameContext(data.context, owner.context))
  ) {
    owner.onAccessLost();
    throw new Error('Access changed. Reconnect to continue.');
  }
  if (response?.status === 404 || response?.status === 426)
    throw new Error('This service version does not support this review.');
  if (response?.status === 409) throw new Error('The review changed. Refresh before continuing.');
  if (response?.status !== 200 || data?.contract !== 'companion-v1')
    throw new Error('The service could not verify this review. Try again.');
  return data;
}

export async function readSupplyPreview(
  owner: BuyerIdentity,
  view: Selection,
  target: SupplyTarget,
  proposal: SupplyProposal | undefined,
  signal: AbortSignal,
) {
  const data = await request<Selection & { result: SupplyPreview }>(
    owner,
    signal,
    '/inventory/supply-preview',
    {
      part_number: target.part,
      supply_id: target.id,
      proposal,
    },
  );
  if (!samePlan(view, data) || data.result.state === 'changed')
    throw new Error('The plan changed. Refresh before tracing this line.');
  if (data.result.state === 'invalid')
    throw new Error(
      'This change cannot be compared on the current plan. Check the date and quantities.',
    );
  return data.result;
}

export async function readReview(
  owner: BuyerIdentity,
  view: InventoryResponse,
  part: string | null,
  signal: AbortSignal,
) {
  const data = await request<Selection & { result: ReviewPage }>(
    owner,
    signal,
    '/inventory/plan-review',
    { part_number: part },
  );
  const page = data.result;
  const planning = view.result.planning;
  if (
    !samePlan(view, data) ||
    page.stamp.generation_id !== view.generation_id ||
    page.stamp.policy_revision !== view.policy_revision ||
    page.stamp.as_of_date !== planning.as_of_date ||
    page.stamp.snapshot_id !== planning.snapshot_id ||
    page.stamp.policy_version !== planning.policy_version ||
    (part ? page.focus?.part_number !== planningPartNumber(part) : !!page.focus)
  )
    throw new Error('The planning snapshot changed. Refresh the board before continuing.');
  return page;
}

export async function writeReview(
  owner: BuyerIdentity,
  command: ReviewCommand,
  signal: AbortSignal,
) {
  const body = { ...command, expected_context: owner.context };
  return retainedWrite(
    'plan-action',
    owner.context,
    body,
    async (key) => {
      const response = await request<Reply & { revision: string }>(
        owner,
        signal,
        '/inventory/plan-action',
        body,
        key,
      );
      if (!/^[1-9]\d*$/.test(response.revision)) throw new Error('Refresh to verify this save.');
      return response.revision;
    },
    signal,
  );
}

export async function readPromises(
  owner: BuyerIdentity,
  supplier: string | undefined,
  part: string | undefined,
  signal: AbortSignal,
) {
  const data = await request<Reply & PromiseReport>(
    owner,
    signal,
    '/purchase-orders/promise-score',
    {
      supplier_id: supplier,
      part_number: part,
    },
  );
  if (
    !validPromises(data) ||
    data.items.some(
      (line) =>
        (supplier && line.supplier_id !== supplier) ||
        (part && line.part_number !== planningPartNumber(part)),
    )
  ) {
    throw new Error(
      'Supplier delivery evidence is incomplete. Refresh and check the recorded lines.',
    );
  }
  return data;
}
