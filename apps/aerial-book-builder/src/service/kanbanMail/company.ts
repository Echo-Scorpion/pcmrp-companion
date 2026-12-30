import { canonicalUuid, counter, sameContext } from '../../lib/remoteProtocol';
import { readKanbanReorder, sendKanbanReorder } from '../generated/sdk.gen';
import type { KanbanReorderQuery, KanbanReorderView, LeanReceipt } from '../generated/types.gen';
import type { CardPage, ReleasedCard } from '../kanbanClient';
import { sameSupplier, supplierAddresses } from '../kanbanInquiryDraft';
import { refillProgress } from '../kanbanProgress';
import { checkOrderLine, summarizeLine } from '../kanbanQuoteCheck';
import { leanRead } from '../leanClient';
import { reorderProblem, type Options } from './reorder';
import { mailChoice, selectedMail } from './presets';

type Input = Omit<Options, 'note'>;
type Request = Omit<KanbanReorderQuery, 'expected_context'>;
export type Recorded = {
  status: 'accepted' | 'blocked' | 'refused' | 'uncertain';
  operation_id: string;
  event: string;
};
export type CompanyResult = Recorded | { status: 'changed'; operation_id?: undefined };
const read = leanRead<KanbanReorderQuery, KanbanReorderView>(readKanbanReorder);

function selection(input: Input): Request {
  input.signal.throwIfAborted();
  const { card, refill, version, pending } = input.row;
  if (
    !refill ||
    pending ||
    refill.expected_date ||
    refill.reference ||
    reorderProblem({ ...input, note: '' })
  )
    throw Error('review');
  const choice = mailChoice(input.row);
  return {
    card_id: card.card_id,
    version,
    request: refill.request,
    event: refill.event,
    ...(choice && { email_choice: choice }),
  };
}

function record(data: KanbanReorderView, request: Request): Recorded {
  const { status, operation_id, event } = data;
  if (
    !operation_id ||
    !canonicalUuid(operation_id) ||
    !event ||
    !counter(event) ||
    BigInt(event) < BigInt(request.request) ||
    BigInt(event) > BigInt(request.event) ||
    data.preview ||
    data.preview_sha256 ||
    data.expires ||
    (status !== 'accepted' &&
      status !== 'refused' &&
      status !== 'blocked' &&
      status !== 'uncertain')
  )
    throw Error('status');
  return { status, operation_id, event };
}

export function recordedReorder(
  row: ReleasedCard,
  history: CardPage['history'],
): Recorded | undefined {
  if (!row.refill) return;
  const { request, event } = row.refill;
  const existing = history.find(
    (entry) =>
      entry.reorder &&
      entry.version === row.version &&
      entry.refill.request === request &&
      counter(entry.refill.event) &&
      counter(event) &&
      BigInt(entry.refill.event) <= BigInt(event),
  );
  if (existing?.reorder) return { ...existing.reorder, event: existing.refill.event };
}

// A colleague may have handed this request off since the scan. The relevant
// event can also be on a different history page after many small placements.
export async function priorHandoff(input: Input): Promise<Recorded | undefined> {
  const request = selection(input);
  const data = await read(input.owner, request, input.signal);
  selection(input);
  if ((data.status === 'disabled' || data.status === 'ready') && !data.operation_id) return;
  const result = record(data, request);
  if (result.status === 'accepted' || result.status === 'uncertain') return result;
}

export async function checkCompany(input: Input, operation: string): Promise<Recorded> {
  const request = selection(input);
  const result = record(await read(input.owner, request, input.signal), request);
  selection(input);
  if (result.operation_id !== operation) throw Error('operation');
  return result;
}

function previewOf(input: Input, data: KanbanReorderView) {
  const { card, refill, version } = input.row;
  const { preview, event } = data;
  const balance = refillProgress(card, refill);
  const fields = supplierAddresses(input.row);
  const mail = selectedMail(input.row);
  if (
    !preview ||
    !balance ||
    !refill ||
    event !== refill.event ||
    data.operation_id ||
    preview.to !== mail?.email ||
    JSON.stringify(preview.to_more ?? []) !== JSON.stringify(mail?.to_more ?? []) ||
    !Array.isArray(preview.cc) ||
    !Array.isArray(preview.bcc) ||
    JSON.stringify(preview.cc) !== JSON.stringify(mail?.cc ?? []) ||
    JSON.stringify(preview.bcc) !== JSON.stringify(mail?.bcc ?? []) ||
    !Array.isArray(preview.incoming) ||
    preview.incoming.length > 64
  )
    throw Error('preview');
  const quantity = balance.remaining + ' ' + balance.unit;
  const item = card.design?.item_code;
  const message = [
    'Hello,',
    '',
    'Please prepare this reorder and confirm the pack size, price and delivery date.',
    'Part ' + card.part_number,
    ...(item ? ['Your item ' + item] : []),
    'Requested quantity · ' + quantity + ' (stock units)',
    'Reorder reference ' + [card.card_id, version, refill.request].join('/'),
    ...(mail?.message ? ['', mail.message] : []),
    '',
    'Please wait for an approved purchase order before shipping.',
    '',
    'Thank you',
  ].join('\n');
  if (
    preview.subject !== (mail?.subject ?? 'Reorder request for ' + card.part_number) ||
    preview.message !== message ||
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}@]/u.test(preview.subject + message.replaceAll('\n', ''))
  )
    throw Error('message');
  const seen = new Set<string>();
  const warnings = preview.incoming.map((line) => {
    checkOrderLine(line, balance.unit, seen);
    return summarizeLine(line, balance.remaining, balance.unit, card.card_id);
  });
  return { ...fields, quantity, subject: preview.subject, message, warnings };
}

export async function reviewCompany(input: Input) {
  const request = selection(input);
  await input.session.refreshAccess();
  selection(input);
  const data = await read(input.owner, request, input.signal);
  selection(input);
  if (data.status === 'disabled' && !data.operation_id && !data.preview)
    return { status: 'disabled' as const };
  if (data.status !== 'ready') return record(data, request);
  const { expires, preview_sha256 } = data;
  if (
    !expires ||
    !Number.isSafeInteger(expires) ||
    expires <= 0 ||
    !preview_sha256 ||
    !/^[0-9a-f]{64}$/.test(preview_sha256)
  )
    throw Error('review');
  const preview = previewOf(input, data);
  let consumed = false;
  return {
    status: 'ready' as const,
    preview,
    async submit(next: Input, operation: string, confirmed: boolean): Promise<CompanyResult> {
      if (consumed) throw Error('used');
      consumed = true;
      if (
        !confirmed ||
        !canonicalUuid(operation) ||
        !sameContext(input.owner.context, next.owner.context) ||
        !sameSupplier(input.row, next.row) ||
        JSON.stringify(request) !== JSON.stringify(selection(next))
      )
        throw Error('changed');
      const { owner, session, signal } = next;
      await session.refreshAccess();
      selection(next);
      let refused = false;
      // One signed write. Only the independent status read can be repeated.
      try {
        const reply = await sendKanbanReorder({
          body: {
            ...request,
            expected_context: owner.context,
            confirmed: true,
            preview_sha256,
            expires,
          },
          headers: { 'X-PCMRP-Contract': 'companion-v1', 'X-PCMRP-Command-Id': operation },
          signal,
        });
        const code = reply.response?.status;
        const receipt: LeanReceipt | undefined = reply.data;
        if (
          code === 401 ||
          code === 403 ||
          reply.error?.error === 'context_changed' ||
          (receipt && !sameContext(owner.context, receipt.context))
        ) {
          owner.commands.clear();
          owner.lost();
          return { status: 'uncertain', operation_id: operation, event: request.event };
        }
        refused = code === 409;
      } catch {
        // A missing reply may follow a durable handoff.
      }
      try {
        const state = await read(owner, request, signal);
        selection(next);
        if (refused && state.status === 'ready') return { status: 'changed' };
        const latest = record(state, request);
        if (latest.operation_id === operation || refused) return latest;
      } catch {
        // No unverified status, provider messages, or retry button.
      }
      return { status: 'uncertain', operation_id: operation, event: request.event };
    },
  };
}
export type CompanyView = Awaited<ReturnType<typeof reviewCompany>> | CompanyResult;
