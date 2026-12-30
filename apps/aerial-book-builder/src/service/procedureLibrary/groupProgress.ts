import type { ProcedureSummary } from '../generated/types.gen';
import { discardFields, draftKey, type DraftBook } from '../leanDrafts';
import type { BatchResult } from './batch';
import { selectionKey, type Change } from './catalog';

export type Group = { keys: string[]; eligible: string[]; destination?: string; mode?: 'copy' };
export type Choices<T = Change> = { input: T; note: string; outcomes?: BatchResult[] };
export const groupSlot = ['catalog-progress'] as const;
export const choicesSlot = (keys: string[], destination?: string, mode?: Group['mode']) =>
  [
    'catalog-revise',
    [...keys].sort().join(','),
    // Ordinary moves use a string (or no folder). The boolean keeps site
    // copies separate while letting the existing draft counter track them.
    mode === 'copy' ? true : destination,
  ] as const;

// Only the reviewed keys, working values, and results belong in this authorized
// in-memory draft. Never retain a loaded procedure, media or approval response.
export function beginGroup<T>(book: DraftBook | null, group: Group, initial: Choices<T>) {
  const slot = choicesSlot(group.keys, group.destination, group.mode);
  const active = { ...group };
  const token = draftKey(book?.scope ?? '', groupSlot);
  const eligible = new Set(group.eligible.map((key) => key.split('/')[0]));
  let outcomes = initial.outcomes ?? [];
  function remember() {
    if (!book) return;
    const saved = { ...initial, outcomes };
    book.values.set(draftKey(book.scope, slot), saved);
    book.edits?.changed(book.scope, slot, saved);
  }
  book?.values.set(token, active);
  remember();
  return (result: BatchResult) => {
    // Verification can settle after the editor unmounts. A cleared or newer
    // session must never be repopulated by an old callback.
    if (book && book.values.get(token) !== active) return;
    if (!eligible.has(result.id) || outcomes.some((row) => row.id === result.id)) return;
    outcomes = [...outcomes, result];
    remember();
    return outcomes;
  };
}

export function resumeGroup(book: DraftBook | null, rows: ProcedureSummary[], sites?: string[]) {
  if (!book) return;
  const group = book.values.get(draftKey(book.scope, groupSlot)) as Group | undefined;
  if (!group) return;
  const key = draftKey(book.scope, choicesSlot(group.keys, group.destination, group.mode));
  const choices = book.values.get(key) as Choices<unknown> | undefined;
  if (!choices) return;
  if (group.mode === 'copy' && (!group.destination || !sites?.includes(group.destination)))
    return { group, choices, confirmed: [], remaining: [], unavailable: true };
  const byRevision = new Map(
    rows.filter((row) => row.status === 'approved').map((row) => [selectionKey(row), row]),
  );
  const authorized = new Set(rows.map(({ procedure_id }) => procedure_id));
  const outcomes = choices.outcomes ?? [];
  const settled = new Set(outcomes.map(({ id }) => id));
  const confirmed = outcomes.filter((item) => item.submitted && authorized.has(item.id));
  const pending = group.eligible.filter((original) => !settled.has(original.split('/')[0]));
  const remaining = pending.flatMap((original) => byRevision.get(original) ?? []);
  return { group, choices, confirmed, remaining, unavailable: remaining.length !== pending.length };
}

export function finishGroup(book: DraftBook | null, group: Group) {
  discardFields(book, choicesSlot(group.keys, group.destination, group.mode));
  discardFields(book, groupSlot);
}
