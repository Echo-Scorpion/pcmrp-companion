import { UiFailure } from './interfaceLanguage/issue';
import { openPull, supplierProblem } from './kanbanCards';
import type { ReleasedCard } from './kanbanClient';
import { refillProgress } from './kanbanProgress';
import {
  canQuoteRefill,
  checkKanbanQuote,
  type QuoteSession,
  type QuoteNotice,
} from './kanbanQuoteCheck';
import type { LeanOwner } from './leanClient';
import { leanId } from './leanValues';
import { mailValues, selectedMail, toList, type MailCard } from './kanbanMail/presets';

const changed = 'The supplier details changed. Refresh the card and check the addresses again.';
const invalid = 'Check the saved supplier email, CC and BCC on this Buy card.';
const unsafe = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}@]/u;

export function inquiryNoteProblem(note: string) {
  if (note.length > 600) return 'Keep your note within 600 characters.';
  if (
    unsafe.test(note.replaceAll('\n', '')) ||
    /^\s*(to|cc|bcc|from|reply-to|subject)\s*:/im.test(note)
  )
    return 'Keep addresses and mail headers out of the note. Use plain text.';
  return null;
}

export function supplierAddresses(row: MailCard) {
  const mail = selectedMail(row);
  const { email, to_more = [], cc = [], bcc = [] } = mail ?? {};
  if (
    !email ||
    !Array.isArray(cc) ||
    !Array.isArray(bcc) ||
    !Array.isArray(to_more) ||
    [email, ...to_more, ...cc, ...bcc].some(
      (item) => typeof item !== 'string' || /\s/.test(item),
    ) ||
    supplierProblem(row.card.supplier)
  )
    throw new UiFailure(invalid);
  return { to: toList(mail), cc: cc.join(', '), bcc: bcc.join(', ') };
}

export function sameSupplier(row: ReleasedCard, latest: ReleasedCard) {
  const snapshot = ({ card, version, refill }: ReleasedCard) =>
    JSON.stringify([
      card.card_id,
      version,
      refill?.request,
      refill?.event,
      refill?.state,
      card.source_kind,
      card.source,
      card.part_number,
      card.design?.item_code,
      card.refill,
      card.stock_unit,
      card.order_quantity,
      card.order_unit,
      mailValues(card.supplier),
      mailValues(card.supplier?.second_email),
      card.supplier?.links ?? [],
    ]);
  return !latest.card.retired && snapshot(row) === snapshot(latest);
}

// Deliberately construct the outbound fields from an allowlist. Internal order
// references, buyer notes, prices, links and recipients are not part of the text.
export function inquiryFields(row: MailCard, note: string) {
  const { card, refill } = row;
  const progress = refillProgress(card, refill);
  const code = card.design?.item_code;
  if (
    !openPull(row) ||
    !refill ||
    !progress ||
    card.retired ||
    card.source_kind !== 'buy' ||
    !leanId.test(card.card_id) ||
    [card.part_number, code, card.stock_unit].some((item) => item && unsafe.test(item))
  )
    throw new UiFailure('Refresh this Buy card and check the open refill and item codes.');
  const problem = inquiryNoteProblem(note);
  if (problem) throw new UiFailure(problem);
  const mail = selectedMail(row);
  const subject = mail?.subject ?? 'Price and availability inquiry for ' + card.part_number;
  const message = [
    'Hello,',
    '',
    'Please confirm your price, availability, minimum pack and delivery time for this item.',
    'Part ' + card.part_number,
    ...(code ? ['Your item ' + code] : []),
    'Requested quantity · ' + progress.remaining + ' ' + progress.unit + ' (stock units)',
    'Inquiry reference ' + [card.card_id, row.version, refill.request].join('/'),
    ...(mail?.message ? ['', mail.message] : []),
    ...(note.trim() ? ['', note.trim()] : []),
    '',
    'This is an inquiry only. Please do not ship or treat this message as a purchase order.',
    '',
    'Thank you',
  ].join('\n');
  return {
    ...supplierAddresses(row),
    subject,
    message,
    draft: 'Subject: ' + subject + '\n\n' + message,
  };
}

export type InquiryField = keyof ReturnType<typeof inquiryFields>;
export type InquiryPreview = {
  key: string;
  quantity: string;
  warnings: QuoteNotice[];
  fields: ReturnType<typeof inquiryFields>;
};

export async function prepareInquiry(
  owner: LeanOwner,
  session: QuoteSession,
  row: ReleasedCard,
  signal: AbortSignal,
): Promise<InquiryPreview> {
  if (!canQuoteRefill(owner, session, row))
    throw new UiFailure('Check your Kanban and Purchasing access and refresh the Buy refill.');
  const fields = inquiryFields(row, '');
  const checked = await checkKanbanQuote(owner, session, row, signal, (latest) => {
    if (!latest.card.supplier) owner.lost();
    if (!sameSupplier(row, latest)) throw new UiFailure(changed);
  });
  const quantity = checked.seed.quantity + ' ' + checked.seed.unit;
  return { key: checked.key, quantity, warnings: checked.notices, fields };
}

export class ClipboardUnavailable extends UiFailure {}

export async function copyInquiry({
  owner,
  session,
  row,
  preview,
  signal,
  note,
  field,
  writeText,
}: {
  owner: LeanOwner;
  session: QuoteSession;
  row: ReleasedCard;
  preview: InquiryPreview;
  signal: AbortSignal;
  note: string;
  field: InquiryField;
  writeText: (text: string) => Promise<void>;
}) {
  const fields = inquiryFields(row, note);
  if (!fields[field]) throw new UiFailure('Choose a populated email field.');
  const current = await prepareInquiry(owner, session, row, signal);
  if (JSON.stringify(current.fields) !== JSON.stringify(preview.fields))
    throw new UiFailure(changed);
  if (current.key !== preview.key)
    throw new UiFailure(
      'Open orders changed. Prepare the inquiry again and review incoming supply.',
    );
  signal.throwIfAborted();
  if (!canQuoteRefill(owner, session, row))
    throw new UiFailure('Purchasing access changed. Refresh the card.');
  try {
    await writeText(fields[field]);
  } catch {
    throw new ClipboardUnavailable(
      'The clipboard is unavailable. Check clipboard access and try copying again.',
    );
  }
}
