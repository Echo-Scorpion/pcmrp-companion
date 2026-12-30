import type { UiText } from '../interfaceLanguage';
import { UiFailure } from '../interfaceLanguage/issue';
import { sidecarCall } from '../../hooks/useSidecar';
import { canonicalUuid } from '../../lib/remoteProtocol';
import { selectedMail, mailChoice, type MailCard } from './presets';
import {
  inquiryFields,
  inquiryNoteProblem,
  prepareInquiry,
  sameSupplier,
} from '../kanbanInquiryDraft';
import { refillProgress } from '../kanbanProgress';
import { canQuoteRefill, type QuoteSession } from '../kanbanQuoteCheck';
import type { LeanOwner } from '../leanClient';

const method = 'service.kanban.reorder-draft';
const changed =
  'The refill, supplier, open orders or access changed. Review the current card again.';
const unknown =
  'The draft could not be confirmed. Check for an open Outlook window before preparing another draft.';
const denied =
  'The reorder editor is unavailable. Check the enrolled desktop, approved supplier details and Purchasing access.';
export const unavailable =
  'Reorder drafts require the enrolled Windows desktop. Practice cannot open email.';
export function reorderError(cause: unknown, t: UiText = (key) => key) {
  if (cause instanceof Error) {
    const known = ([changed, unknown, denied, unavailable] as const).find(
      (label) => label === cause.message,
    );
    if (known) return t(known);
  }
  return t('The draft could not be verified. Check your access and refresh this card.');
}
export type Options = {
  owner: LeanOwner;
  row: MailCard;
  session: QuoteSession;
  note: string;
  placementDraft: string;
  signal: AbortSignal;
};

export function reorderProblem({
  owner,
  session,
  row,
  note,
  placementDraft,
}: Omit<Options, 'signal'>) {
  const { access } = session.getSnapshot();
  if (
    !canQuoteRefill(owner, session, row) ||
    !access ||
    (access.role !== 'Administrator' &&
      (access.permissions.purchasing !== true || access.permissions.prepare_purchases !== true))
  )
    return 'A Kanban supervisor needs current permission to prepare purchases.';
  if (row.refill?.state !== 'requested' || row.refill.line)
    return 'Use a requested refill without an arranged supply or a linked purchase order.';
  if (placementDraft.trim())
    return 'Record or clear the unsaved placement before requesting a reorder.';
  return inquiryNoteProblem(note) ?? '';
}

function verify(options: Options) {
  options.signal.throwIfAborted();
  const problem = reorderProblem(options);
  if (problem) throw Error(problem);
}

// The native command independently reads the signed card. Bind that result to
// what the buyer sees without putting addresses in command parameters.
async function reviewDigest({ row, note }: Options) {
  const { card, refill, version } = row;
  const progress = refillProgress(card, refill);
  if (!progress || !refill) throw Error(changed);
  const { to, cc, bcc } = inquiryFields(row, note);
  const choice = mailChoice(row),
    mail = selectedMail(row);
  const agreement = JSON.stringify([
    card.card_id,
    version,
    refill.request,
    refill.event,
    card.source,
    card.part_number,
    card.design?.item_code ?? '',
    progress.remaining,
    progress.unit,
    to,
    cc,
    bcc,
    note.trim(),
    ...(choice ? [choice, mail?.subject ?? '', mail?.message ?? ''] : []),
  ]);
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(agreement));
  return Array.from(new Uint8Array(hash), (v) => v.toString(16).padStart(2, '0')).join('');
}

type NativePreview = { id: string; subject: string; message: string };
async function review(options: Options, digest: string, quantity: string) {
  const { owner, row, note } = options;
  const mail = selectedMail(row);
  try {
    const data = await sidecarCall<NativePreview>(method, {
      expected_context: owner.context,
      command: { action: 'review', card_id: row.card.card_id, note: note.trim(), digest },
    });
    if (
      !data ||
      Object.keys(data).sort().join() !== 'id,message,subject' ||
      !canonicalUuid(data.id) ||
      data.subject !== (mail?.subject ?? 'Reorder request for ' + row.card.part_number) ||
      typeof data.message !== 'string' ||
      data.message.length > 3600 ||
      (mail?.message && !data.message.includes(mail.message)) ||
      /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}@]/u.test(data.subject + data.message.replaceAll('\n', '')) ||
      !data.message.includes('Requested quantity · ' + quantity) ||
      !data.message.includes(
        'Reorder reference ' + [row.card.card_id, row.version, row.refill?.request].join('/'),
      ) ||
      !data.message.includes(note.trim())
    )
      throw Error(denied);
    return data;
  } catch {
    throw Error(denied);
  }
}

export async function prepareReorder(options: Options) {
  verify(options);
  const { owner, session, row, note, signal } = options;
  const checked = await prepareInquiry(owner, session, row, signal);
  const digest = await reviewDigest(options);
  verify(options);
  const { id, subject, message } = await review(options, digest, checked.quantity);
  verify(options);
  const { to, cc, bcc } = checked.fields;
  let consumed = false;
  return {
    to,
    cc,
    bcc,
    subject,
    message,
    warnings: checked.warnings,
    quantity: checked.quantity,
    async display(next: Options, reviewed: boolean) {
      if (consumed) throw new UiFailure('Prepare a new draft and review it again.');
      consumed = true;
      verify(next);
      if (
        !reviewed ||
        note !== next.note ||
        !sameSupplier(row, next.row) ||
        owner.context.actor_sid !== next.owner.context.actor_sid ||
        owner.context.instance_id !== next.owner.context.instance_id ||
        (await reviewDigest(next)) !== digest
      )
        throw Error(changed);
      const current = await prepareInquiry(next.owner, next.session, next.row, next.signal);
      if (
        current.key !== checked.key ||
        JSON.stringify(current.fields) !== JSON.stringify(checked.fields)
      )
        throw Error(changed);
      verify(next);
      try {
        const result = await sidecarCall<{ displayed: boolean }>(method, {
          expected_context: next.owner.context,
          command: { action: 'display', id, note: note.trim() },
        });
        if (result?.displayed !== true || Object.keys(result).length !== 1) throw Error(unknown);
      } catch {
        throw Error(unknown);
      }
    },
  };
}
export type ReorderPreview = Awaited<ReturnType<typeof prepareReorder>>;
