import {
  createContext,
  useContext,
  useLayoutEffect,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';
import type { KanbanLink, ProcedureLink } from './leanHooks';
import type { LeanCommands } from './leanCommands';
import { hasStepEntries, type ProcedureRun, type StepEntries } from './procedureRun';

// One book per authorized screen. Only working values and navigation survive
// a visit. A dispatched save can only resume through explicit verification.
export type DraftBook = {
  scope: string;
  values: Map<string, unknown>;
  edits?: LeanDraftCounts;
  commands?: LeanCommands;
};
export const LeanDraftContext = createContext<DraftBook | null>(null);
type Slot = readonly (string | number | boolean | null | undefined)[];

export function cardScope(link: KanbanLink) {
  return JSON.stringify([link.cardId, link.cardVersion, link.partNumber]);
}

export function instructionScope(link: ProcedureLink) {
  if (link.copyId) return JSON.stringify(['tracked-copy', link.copyId]);
  if (link.task) return JSON.stringify(['scheduled', link.task.task_id, link.task.due_on]);
  return JSON.stringify([
    link.procedureId,
    link.revision,
    link.job,
    link.operationId,
    link.operation?.trim().toLowerCase(),
    link.serial,
    link.partNumber,
    link.occurrence,
  ]);
}

export function draftKey(scope: string, slot: Slot) {
  return JSON.stringify([scope, ...slot]);
}

// A screen may keep several edits across visits. Only the count escapes its
// authorized workspace. Never include navigation, scans, filters or label previews.
export class LeanDraftCounts {
  private readonly groups = new Map<string, string>();
  private readonly listeners = new Set<() => void>();
  private total = 0;
  snapshot = () => this.total;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private publish() {
    const total = new Set(this.groups.values()).size;
    if (this.total === total) return;
    this.total = total;
    for (const listener of this.listeners) listener();
  }
  changed(scope: string, slot: Slot, value: unknown) {
    const [field, ...rest] = slot;
    let group = field;
    switch (field) {
      case 'paired':
      case 'sop-team':
      case 'sop-owner':
      case 'sop-signers':
      case 'kanban-note':
        group = 'edit';
        break;
      case 'supply-reference':
      case 'supply-date':
        group = 'supply';
        break;
      case 'run': {
        const run = value as ProcedureRun;
        if (
          !run.note &&
          !run.startId &&
          !hasStepEntries(run) &&
          !Object.values(run.notes).some(Boolean)
        )
          return this.forget(scope, slot);
        break;
      }
      case 'task-work': {
        const work = value as StepEntries & { note: string; photo: unknown };
        if (!work.note && !work.photo && !hasStepEntries(work)) return this.forget(scope, slot);
        break;
      }
      case 'task-assign':
      case 'catalog-revise':
      case 'task-change':
      case 'edit':
      case 'kanban-bulk':
      case 'kanban-placement':
      case 'kanban-settings':
      case 'kanban-review':
      case 'import':
      case 'target':
      case 'skills-course':
      case 'skills-assignment':
      case 'skills-group':
      case 'skills-session':
      case 'skills-matrix':
      case 'skills-observation':
      case 'skills-people':
      case 'skills-import':
      case 'skills-goal':
      case 'skills-check':
      case 'skills-submit':
      case 'assessment':
      case 'cancel':
      case 'review':
      case 'sop-feedback':
      case 'sop-request':
      case 'sop-decision':
      case 'resolution':
        break;
      default:
        return;
    }
    if (value === '') return this.forget(scope, slot);
    const key = draftKey(scope, slot);
    if (this.groups.has(key)) return;
    this.groups.set(key, draftKey(scope, [group, ...rest]));
    this.publish();
  }
  forget(scope: string, slot: Slot) {
    if (this.groups.delete(draftKey(scope, slot))) this.publish();
  }
  clear() {
    this.groups.clear();
    this.publish();
  }
}

export function discardFields(book: DraftBook | null, slot: Slot) {
  if (!book) return;
  book.values.delete(draftKey(book.scope, slot));
  book.edits?.forget(book.scope, slot);
}

export function useLeanDraft<T>(slot: Slot, initial: T | (() => T), resume?: (value: T) => T) {
  const book = useContext(LeanDraftContext);
  const key = draftKey(book?.scope ?? '', slot);
  function open() {
    const restored = book?.values.has(key) ?? false;
    const value: T = restored
      ? (book!.values.get(key) as T)
      : typeof initial === 'function'
        ? (initial as () => T)()
        : initial;
    return {
      key,
      slot,
      restored,
      changed: false,
      value: restored && resume ? resume(value) : value,
    };
  }
  const [stored, setEntry] = useState(open);
  const entry = stored.key === key ? stored : open();
  if (stored.key !== key) setEntry(entry);
  // Only a committed change belongs to the draft. Reading a record does not cache it.
  useLayoutEffect(() => {
    if (entry.changed && book) {
      book.values.set(entry.key, entry.value);
      book.edits?.changed(book.scope, entry.slot, entry.value);
    }
  }, [entry, book]);
  const set: Dispatch<SetStateAction<T>> = (action) =>
    setEntry((old) => ({
      ...old,
      changed: true,
      value: typeof action === 'function' ? (action as (v: T) => T)(old.value) : action,
    }));
  function discard() {
    discardFields(book, slot);
  }
  // A recovered receipt settles the original slot while its form is unmounted.
  function replace(value: T) {
    book?.values.set(key, value);
    book?.edits?.changed(book.scope, slot, value);
  }
  return [entry.value, set, discard, entry.restored, replace] as const;
}
