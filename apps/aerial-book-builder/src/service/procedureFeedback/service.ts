import { UiFailure } from '../interfaceLanguage/issue';
import type {
  ProcedureLogEntry,
  ProcedureResponse,
  SopLink,
  SopMyFeedbackItem,
  SopMyFeedbackQuery,
} from '../generated/types.gen';
import { lean, type LeanOwner } from '../leanClient';
import { leanId } from '../leanValues';
import { feedbackCode, feedbackLink } from './code';

export type ApprovedSheet = ProcedureResponse & {
  current: NonNullable<ProcedureResponse['current']>;
};
type Query = Omit<SopMyFeedbackQuery, 'expected_context'>;
export const pageSize = 20;

function validSource(value: SopLink) {
  return (
    typeof value.procedure_id === 'string' &&
    leanId.test(value.procedure_id) &&
    typeof value.revision === 'string' &&
    feedbackLink(feedbackCode(value))?.revision === value.revision
  );
}

export async function readSheet(
  owner: LeanOwner,
  source: SopLink,
  signal: AbortSignal,
): Promise<ApprovedSheet> {
  const problem = new UiFailure(
    'This exact approved revision is unavailable. Check the feedback code with your supervisor.',
  );
  if (!owner.procedures || !validSource(source)) throw problem;
  const detail = await lean.procedure(owner, source, signal);
  const { current, selected, content } = detail;
  if (
    selected?.status !== 'approved' ||
    current?.status !== 'approved' ||
    selected.procedure_id !== source.procedure_id ||
    selected.revision !== source.revision ||
    current.procedure_id !== source.procedure_id ||
    !validSource(current) ||
    BigInt(current.revision) < BigInt(selected.revision) ||
    content?.procedure_id !== source.procedure_id ||
    !content.steps?.length ||
    !selected.languages?.includes(content.language)
  )
    throw problem;
  return { ...detail, current };
}

const filled = (value: unknown) => typeof value === 'string' && !!value.trim();
const dated = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value));

type AuthorEntry = ProcedureLogEntry & { procedure_id: string; procedure_title: string };

function openCorrection(entry: ProcedureLogEntry): entry is AuthorEntry {
  return (
    entry &&
    entry.action === 'feedback' &&
    typeof entry.procedure_id === 'string' &&
    validSource({ procedure_id: entry.procedure_id, revision: entry.revision }) &&
    typeof entry.record_id === 'string' &&
    leanId.test(entry.record_id) &&
    [entry.procedure_title, entry.actor, entry.language, entry.note].every(filled) &&
    dated(entry.recorded_at) &&
    entry.resolution === null &&
    entry.resolved_at === null &&
    entry.resolved_by === null &&
    !entry.resolved_by_name &&
    Array.isArray(entry.failed) &&
    !entry.failed.length &&
    Array.isArray(entry.answers) &&
    !entry.answers.length
  );
}

export async function readAuthorFeedback(
  owner: LeanOwner,
  { offset }: { offset: number },
  signal: AbortSignal,
) {
  if (!owner.procedures || !owner.supervise)
    throw new UiFailure('Reopen Procedures to see your feedback.');
  const result = await lean.log(
    owner,
    { show: 'feedback_for_me', open_only: true, offset },
    signal,
  );
  const { entries, next_offset: next } = result;
  if (
    !Array.isArray(entries) ||
    entries.length > pageSize ||
    !entries.every(openCorrection) ||
    new Set(entries.map((entry) => entry.record_id)).size !== entries.length ||
    (next !== null && (next !== offset + pageSize || entries.length !== pageSize))
  )
    throw new UiFailure('Your feedback could not be verified. Refresh to try again.');
  return { entries, next_offset: next };
}

function matches(row: SopMyFeedbackItem, query: Query) {
  return (
    row &&
    validSource(row) &&
    typeof row.record_id === 'string' &&
    leanId.test(row.record_id) &&
    !('actor' in row || 'actor_sid' in row || 'assignee' in row || 'resolved_by' in row) &&
    (!query.procedure_id || row.procedure_id === query.procedure_id) &&
    (!query.revision || row.revision === query.revision) &&
    [row.title, row.station, row.language, row.note].every(filled) &&
    dated(row.recorded_at) &&
    (row.step === null || (Number.isInteger(row.step) && row.step > 0 && row.step <= 40)) &&
    (row.job === null || filled(row.job)) &&
    ((row.resolution === null && row.resolved_at === null) ||
      (!query.open_only && filled(row.resolution) && dated(row.resolved_at)))
  );
}

export async function readFeedback(owner: LeanOwner, query: Query, signal: AbortSignal) {
  if (!owner.procedures) throw new UiFailure('Reopen Procedures to see your feedback.');
  const result = await lean.sopMyFeedback(owner, query, signal);
  const { items, next_offset: next } = result;
  if (
    !Array.isArray(items) ||
    items.length > pageSize ||
    !items.every((item) => matches(item, query)) ||
    new Set(items.map((item) => item.record_id)).size !== items.length ||
    (next !== null && (next !== (query.offset ?? 0) + pageSize || items.length !== pageSize))
  )
    throw new UiFailure('Your feedback could not be verified. Refresh to try again.');
  return result;
}
