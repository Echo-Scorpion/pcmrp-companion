import { counter, record } from '../lib/remoteProtocol';
import type {
  MySuggestionsResponse,
  SuggestionReview,
  SuggestionsQuery,
  SuggestionStatus,
} from './generated/types.gen';

// Older services reject unknown request fields. Only retry the read, never a review.
export async function readSuggestionPage<T extends { response?: Response; error?: unknown }>(
  read: (options: Pick<SuggestionsQuery, 'include_outcomes'>) => Promise<T>,
  signal: AbortSignal,
) {
  const reply = await read({ include_outcomes: true });
  if (reply.response?.status === 400 && record(reply.error) && reply.error.error === 'invalid') {
    signal.throwIfAborted();
    return { reply: await read({}), guarded: false };
  }
  return { reply, guarded: true };
}

export const reviewLabels = {
  received: 'Received',
  reviewing: 'Reviewing',
  in_progress: 'In progress',
  complete: 'Complete',
  not_doing: 'Not doing',
  resolved: 'Resolved',
} as const;
export const reviewTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
});

function validTime(value: string) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function validNote(note: string | null) {
  return note === null || (typeof note === 'string' && Array.from(note).length <= 800);
}

export function validReview(review: SuggestionReview) {
  return (
    Object.hasOwn(reviewLabels, review.state) &&
    (review.revision === null || counter(review.revision)) &&
    (review.updated_at === null || validTime(review.updated_at)) &&
    (review.linked_to === null || counter(review.linked_to)) &&
    Number.isSafeInteger(review.linked_count) &&
    review.linked_count >= 0 &&
    validNote(review.reply) &&
    validNote(review.internal_note)
  );
}

function validStatus(entry: SuggestionStatus) {
  return (
    !!entry &&
    Object.keys(entry).sort().join() === 'reply,state,updated_at' &&
    Object.hasOwn(reviewLabels, entry.state) &&
    validTime(entry.updated_at) &&
    validNote(entry.reply)
  );
}

export function validHistory(data: MySuggestionsResponse, before?: string) {
  if (!Array.isArray(data.suggestions) || data.suggestions.length > 10) return false;
  let previous = before;
  for (const item of data.suggestions) {
    if (
      !item ||
      Object.keys(item).sort().join() !== 'history,message,submitted_at,suggestion_id' ||
      !counter(item.suggestion_id) ||
      (previous && BigInt(previous) <= BigInt(item.suggestion_id)) ||
      !validTime(item.submitted_at) ||
      typeof item.message !== 'string' ||
      !item.message.trim() ||
      Array.from(item.message).length > 4000 ||
      !Array.isArray(item.history) ||
      item.history.length > 10 ||
      !item.history.every(validStatus)
    )
      return false;
    previous = item.suggestion_id;
  }
  return (
    data.next_before_id === null ||
    (data.suggestions.length > 0 && data.next_before_id === previous)
  );
}
