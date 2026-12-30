import { sidecarCall } from '../../hooks/useSidecar';
import type { LeanOwner } from '../leanClient';
import type { Shown } from './passes';

export type Channel = 'email' | 'sms' | 'whatsapp';

function validEmail(value: string) {
  const [local, domain, extra] = value.split('@');
  return (
    value.length <= 254 &&
    extra === undefined &&
    !!domain &&
    /^[A-Za-z0-9_+.-]{1,64}$/.test(local) &&
    !local.startsWith('.') &&
    !local.endsWith('.') &&
    !local.includes('..') &&
    domain.length <= 253 &&
    domain.includes('.') &&
    domain
      .split('.')
      .every(
        (part) => /^[A-Za-z0-9-]{1,63}$/.test(part) && !part.startsWith('-') && !part.endsWith('-'),
      )
  );
}

export function recipientFor(channel: Channel, raw: string) {
  if (raw.length > 254 || /[^\x20-\x7e]/.test(raw)) return null;
  const trimmed = raw.trim();
  if (channel === 'email') return validEmail(trimmed) ? trimmed : null;
  const phone = trimmed.replace(/[ ().-]/g, '');
  return /^\+[1-9][0-9]{6,14}$/.test(phone) ? phone : null;
}

// The native window checks the signed link again before opening a local composer.
// No mail service, directory lookup or web redirect is involved.
export async function openDraft(
  owner: LeanOwner,
  key: Shown,
  origin: string,
  channel: Channel,
  recipient: string,
) {
  if (!owner.valid() || !owner.supervise || recipientFor(channel, recipient) !== recipient)
    return false;
  try {
    const result = await sidecarCall<{ opened: boolean }>('service.training.share-draft', {
      expected_context: owner.context,
      channel,
      recipient,
      origin,
      subject: key.subject,
      version: key.version,
      ticket: key.key,
    });
    return result?.opened === true;
  } catch {
    return false;
  }
}
