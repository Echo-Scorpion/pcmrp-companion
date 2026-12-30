import type { KanbanEmailFields, KanbanSupplier, ReleasedCard } from '../kanbanClient';

// Selection is view state. Only the choice ID and the signed version cross the
// service boundary. Saved addresses and text are checked again before use.
export type MailCard = ReleasedCard & { mailChoice?: 'primary' | 'second' };

export function mailChoice(row: MailCard) {
  const primary = row.card.supplier;
  if (row.mailChoice === 'second') return 'second';
  return primary?.second_email || primary?.to_more?.length || primary?.subject || primary?.message
    ? 'primary'
    : undefined;
}

export function selectedMail(row: MailCard): KanbanEmailFields | undefined {
  const primary = row.card.supplier;
  return (mailChoice(row) === 'second' ? primary?.second_email : primary) ?? undefined;
}

export function mailValues(mail?: KanbanEmailFields | null) {
  if (!mail) return null;
  return [
    mail.email,
    mail.to_more ?? [],
    mail.cc ?? [],
    mail.bcc ?? [],
    mail.subject,
    mail.message,
  ];
}

export function toList(mail?: KanbanEmailFields | null, separator = ', ') {
  return mail?.email || mail?.to_more?.length
    ? [mail.email ?? '', ...(mail.to_more ?? [])].join(separator)
    : '';
}

export function enteredRecipients(value: string) {
  const [email, ...to_more] = value.split(',');
  return { email, to_more: to_more.length ? to_more : undefined };
}

export function presetProblem({
  email,
  cc = [],
  bcc = [],
  to_more = [],
  subject,
  message,
}: KanbanEmailFields) {
  if (!email && (cc.length || bcc.length || to_more.length || subject || message))
    return 'Add the supplier email before copies.' as const;
  if (
    (subject != null && (!subject.trim() || [...subject].length > 255 || subject.includes('\n'))) ||
    (message != null && (!message.trim() || [...message].length > 1000)) ||
    [subject, message].some(
      (value) =>
        value &&
        (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}@]/u.test(value.replaceAll('\n', '')) ||
          /^\s*(to|cc|bcc|from|reply-to|subject)\s*:/im.test(value)),
    )
  )
    return 'Keep addresses and mail headers out of the note. Use plain text.' as const;
  const addresses = [...(email ? [email] : []), ...to_more, ...cc, ...bcc];
  if (
    cc.length > 8 ||
    bcc.length > 8 ||
    to_more.length > 7 ||
    addresses.some(
      (s) =>
        typeof s !== 'string' ||
        s.length > 160 ||
        !/^[-a-z\d._%+]+@[-a-z\d.]+\.[a-z]{2,63}$/i.test(s),
    ) ||
    new Set(addresses.map((s) => s.toLowerCase())).size !== addresses.length
  )
    return 'Enter different email addresses. Use up to 8 each for CC and BCC.' as const;
  return null;
}

const addresses = (values: string[] | undefined) =>
  (values ?? []).map((s) => s.trim()).filter(Boolean);
function normalized(mail: KanbanEmailFields) {
  const extra = addresses(mail.to_more);
  return {
    email: mail.email?.trim() || '',
    ...(extra.length && { to_more: extra }),
    cc: addresses(mail.cc),
    bcc: addresses(mail.bcc),
    ...(mail.subject?.trim() && { subject: mail.subject.trim() }),
    ...(mail.message?.trim() && { message: mail.message.trim() }),
  };
}
function present(mail: KanbanEmailFields) {
  return !!(
    mail.email ||
    mail.to_more?.length ||
    mail.cc?.length ||
    mail.bcc?.length ||
    mail.subject ||
    mail.message
  );
}
export function normalizedMail(terms: KanbanSupplier) {
  const primary = normalized(terms);
  const second = terms.second_email && normalized(terms.second_email);
  if (!present(primary) && !(second && present(second))) return null;
  return {
    ...primary,
    email: primary.email || null,
    ...(second && present(second) && { second_email: second }),
  };
}
