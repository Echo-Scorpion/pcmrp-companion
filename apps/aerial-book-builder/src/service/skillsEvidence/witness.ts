import type {
  SkillsSignatures,
  SkillsWitnessQuery,
  SkillsWitnessView,
} from '../generated/types.gen';
import { UiFailure } from '../interfaceLanguage/issue';
import { sameContext } from '../../lib/remoteProtocol';
import { leanLabel } from '../leanValues';
import { inRange } from '../procedureMediaStudio/captureBounds';

export type WitnessRecord = SkillsWitnessQuery['record'];
export type WitnessLink = {
  pair_id: string;
  context: SkillsWitnessView['context'];
  reviewed: string;
  until: number;
  qr?: string[];
  operator?: string;
  trainer?: string;
};

const missing = 'This phone link is unavailable. Reopen the draft or make a new code.';

export function prepareOffer(view: SkillsWitnessView, record: WitnessRecord, start: number) {
  const { pair_id, ticket_sha256, qr } = view;
  if (
    view.state !== 'offer' ||
    !sameContext(view.context, record.expected_context) ||
    view.trainer != null ||
    view.operator != null ||
    view.remaining_seconds != null ||
    record.assessment.signatures ||
    record.witness_pair_id ||
    !ticket_sha256 ||
    !/^[a-f0-9]{64}$/.test(ticket_sha256) ||
    pair_id !== 'C' + ticket_sha256.slice(0, 24).toUpperCase() ||
    !Array.isArray(qr) ||
    !inRange(qr.length, 21, 57) ||
    qr.length % 4 !== 1 ||
    qr.some((row) => typeof row !== 'string' || row.length !== qr.length || /[^01]/.test(row))
  )
    throw new UiFailure(missing);
  return {
    pair_id,
    ticket_sha256,
    qr,
    context: view.context,
    reviewed: JSON.stringify(record),
    until: start + 900_000,
  };
}

export function readStatus(link: WitnessLink, view: SkillsWitnessView, start: number): WitnessLink {
  const { state, remaining_seconds: seconds, trainer, operator } = view;
  if (
    !sameContext(view.context, link.context) ||
    view.pair_id !== link.pair_id ||
    view.qr != null ||
    view.ticket_sha256 != null ||
    !seconds ||
    !inRange(seconds, 1, 900) ||
    start >= link.until
  )
    throw new UiFailure(missing);
  const until = Math.min(link.until, start + seconds * 1000);
  const active = { reviewed: link.reviewed, pair_id: link.pair_id, context: link.context, until };
  if (state === 'waiting' && link.qr && trainer == null && operator == null)
    return { ...active, qr: link.qr };
  if (
    state === 'ready' &&
    typeof trainer === 'string' &&
    typeof operator === 'string' &&
    leanLabel(trainer) &&
    leanLabel(operator) &&
    (!link.operator || (operator === link.operator && trainer === link.trainer))
  )
    return { ...active, trainer, operator };
  throw new UiFailure(missing);
}

export function signedLink(link: WitnessLink | undefined, record: WitnessRecord, now: number) {
  if (
    link?.trainer &&
    link.operator &&
    now < link.until &&
    link.reviewed === JSON.stringify(record)
  )
    return link.pair_id;
}

// The transport adds the account. Every other field must match the reviewed
// draft, including any certificate handle and versioned class roster.
export function signRecord<T extends WitnessRecord>(
  record: T,
  signatures?: SkillsSignatures,
  pairId?: string,
) {
  const { expected_context, ...values } = record;
  return {
    ...values,
    ...(pairId ? { witness_pair_id: pairId } : {}),
    assessment: { ...record.assessment, ...(!pairId && signatures ? { signatures } : {}) },
  };
}
