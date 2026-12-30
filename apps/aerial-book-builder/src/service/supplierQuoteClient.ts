import { sameContext } from '../lib/remoteProtocol';
import { retainedWrite } from './buyerCommand';
import {
  createSupplierQuoteRequest,
  createSupplierQuoteBatch,
  getSupplierQuoteRequest,
  listSupplierQuoteRequests,
  recordSupplierQuoteReply,
  recordSupplierQuoteReplies,
} from './client';
import type {
  ServiceContext,
  QuoteContents,
  QuoteFollowUp,
  QuoteHistoryQuery,
  QuoteLine,
  QuoteSupplier,
  QuoteReplyBody,
  QuoteReplyBatch,
} from './generated/types.gen';
export type {
  QuoteDetail as QuoteRequest,
  QuoteLine,
  QuoteSupplier,
  QuoteReply as SupplierReply,
  QuoteListResponse as QuoteList,
} from './generated/types.gen';
export type ReplyInput = Omit<QuoteReplyBody, 'expected_context'>;

const headers = { 'X-PCMRP-Contract': 'companion-v1' } as const;
type Authority = {
  context: ServiceContext;
  onAccessLost: () => void;
};
type Envelope = { contract: 'companion-v1'; context: ServiceContext };
type Transport<T> = { data?: T; response?: Response };

function checked<T extends Envelope>(
  reply: Transport<T>,
  authority: Authority,
  writing = false,
): T {
  const status = reply.response?.status;
  if (
    status === 401 ||
    status === 403 ||
    (reply.data && !sameContext(reply.data.context, authority.context))
  ) {
    authority.onAccessLost();
    throw new Error('Access to shared quotes is unavailable for this sign-in.');
  }
  if (status === 404 || status === 405 || status === 426)
    throw new Error('This quote or service is unavailable. Refresh the request list.');
  if (status === 409)
    throw new Error('The saved quote changed. Reopen the request to review the latest reply.');
  if (status === 400 || status === 422)
    throw new Error('Check the part, supplier, quantities, units and dates, then try again.');
  if (!reply.data || reply.data.contract !== 'companion-v1' || (status !== 200 && status !== 201))
    throw new Error(
      writing
        ? 'The save could not be confirmed. Retry with the same details.'
        : 'Quotes could not be loaded. Try again.',
    );
  return reply.data;
}

export async function listQuotes(
  authority: Authority,
  search: string,
  before: string | undefined,
  signal: AbortSignal,
  partNumber?: string,
) {
  const reply = await listSupplierQuoteRequests({
    headers,
    body: {
      limit: 40,
      ...(search && { search }),
      ...(before && { before_id: before }),
      ...(partNumber && { part_number: partNumber }),
    },
    signal,
  });
  signal.throwIfAborted();
  return checked(reply, authority);
}

export async function readQuote(
  authority: Authority,
  id: string,
  signal: AbortSignal,
  compare = false,
) {
  const load = (include: boolean) =>
    getSupplierQuoteRequest({
      headers,
      body: { request_id: id, ...(include && { include_comparisons: true }) },
      signal,
    });
  let reply = await load(compare);
  signal.throwIfAborted();
  // Earlier workers reject unknown fields. Retry only this idempotent read.
  if (compare && (reply.response?.status === 400 || reply.response?.status === 422))
    reply = await load(false);
  signal.throwIfAborted();
  const result = checked(reply, authority).request;
  if (result.request_id !== id)
    throw new Error('The service returned another request. Reopen this quote.');
  return result;
}

async function command<T extends Envelope>(
  kind: string,
  authority: Authority,
  body: object,
  write: (id: string) => Promise<Transport<T>>,
  signal: AbortSignal,
) {
  return retainedWrite(
    kind,
    authority.context,
    body,
    async (id) => checked(await write(id), authority, true),
    signal,
  );
}

export async function createQuote(
  authority: Authority,
  lines: QuoteLine[],
  suppliers: QuoteSupplier[],
  signal: AbortSignal,
  follow_up?: QuoteFollowUp | null,
) {
  const body = {
    expected_context: authority.context,
    lines,
    suppliers,
    ...(follow_up && { follow_up }),
  };
  return (
    await command(
      'create',
      authority,
      body,
      (id) =>
        createSupplierQuoteRequest({
          headers: { ...headers, 'X-PCMRP-Command-Id': id },
          body,
          signal,
        }),
      signal,
    )
  ).request;
}

export async function createQuoteGroups(
  authority: Authority,
  requests: QuoteContents[],
  signal: AbortSignal,
): Promise<string[]> {
  if (requests.length === 1) {
    const { lines, suppliers, follow_up } = requests[0];
    return [(await createQuote(authority, lines, suppliers, signal, follow_up)).request_id];
  }
  const body = { expected_context: authority.context, requests };
  const data = await command(
    'create-batch',
    authority,
    body,
    (id) =>
      createSupplierQuoteBatch({ headers: { ...headers, 'X-PCMRP-Command-Id': id }, body, signal }),
    signal,
  );
  return data.request_ids;
}

export async function readQuoteHistory(
  authority: Authority,
  request_id: string,
  history: QuoteHistoryQuery,
  signal: AbortSignal,
) {
  const reply = await getSupplierQuoteRequest({ headers, body: { request_id, history }, signal });
  signal.throwIfAborted();
  const request = checked(reply, authority).request;
  if (request.request_id !== request_id || !request.history)
    throw new Error('This reply history is unavailable. Reopen the request.');
  return request.history;
}

export async function saveQuoteReply(
  authority: Authority,
  fields: ReplyInput,
  signal: AbortSignal,
) {
  const body = { ...fields, expected_context: authority.context };
  const result = (
    await command(
      'reply',
      authority,
      body,
      (id) =>
        recordSupplierQuoteReply({
          headers: { ...headers, 'X-PCMRP-Command-Id': id },
          body,
          signal,
        }),
      signal,
    )
  ).request;
  if (result.request_id !== fields.request_id)
    throw new Error('The service returned another request. Reopen this quote.');
  return result;
}

export async function saveQuoteReplies(
  authority: Authority,
  fields: Omit<QuoteReplyBatch, 'expected_context'>,
  signal: AbortSignal,
) {
  const body = { ...fields, expected_context: authority.context };
  const result = (
    await command(
      'reply-batch',
      authority,
      body,
      (id) =>
        recordSupplierQuoteReplies({
          headers: { ...headers, 'X-PCMRP-Command-Id': id },
          body,
          signal,
        }),
      signal,
    )
  ).request;
  if (result.request_id !== fields.request_id)
    throw new Error('The service returned another request. Reopen this quote.');
  return result;
}
