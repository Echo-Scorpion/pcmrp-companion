import { createContext, useContext, useState } from 'react';
import type { DispatchCounts, DispatchStart } from './generated/types.gen';

type Fields = {
  traveler: string;
  search: string;
  center: string;
  operation: number;
  assignmentOpen: boolean;
  historyOpen: boolean;
  counts: Required<DispatchCounts>;
  phase: NonNullable<DispatchStart['phase']>;
  reason: string;
  workers: string[];
  handoff: string;
  replacement: string;
  replacementReason: string;
  review: string;
  correction: { version: string; employee?: string } | null;
  seconds: string;
  corrected: Required<DispatchCounts>;
  correctionReason: string;
};
type Group = number | string;

/** Only employee input, scoped to one signed-in workspace and job version. No job rows or browser storage. */
export class DispatchDraft {
  readonly version: string;
  before?: string;
  needsRefresh = false;
  private readonly inputs = new Map<Group, Partial<Fields>>();
  private readonly edits = new Map<Group, Set<keyof Fields>>();
  get dirty() {
    return this.edits.size > 0;
  }
  private readonly changed?: () => void;
  constructor(version: string, changed?: () => void) {
    this.changed = changed;
    this.version = version;
  }
  read<K extends keyof Fields>(field: K, group: Group = 0) {
    return this.inputs.get(group)?.[field];
  }
  write<K extends keyof Fields>(field: K, value: Fields[K], group: Group = 0, initial?: Fields[K]) {
    const values: Partial<Fields> = this.inputs.get(group) ?? {};
    values[field] = value;
    this.inputs.set(group, values);
    // Opening a tab, choosing an operation or finding a job is not an unsaved report.
    if (
      [
        'traveler',
        'search',
        'center',
        'operation',
        'assignmentOpen',
        'historyOpen',
        'correction',
      ].includes(field)
    )
      return;
    const before = this.dirty;
    const changes = this.edits.get(group) ?? new Set<keyof Fields>();
    if (JSON.stringify(initial) === JSON.stringify(value)) changes.delete(field);
    else changes.add(field);
    if (changes.size) this.edits.set(group, changes);
    else this.edits.delete(group);
    if (before !== this.dirty) this.changed?.();
  }
  clear(group: Group) {
    this.inputs.delete(group);
    if (this.edits.delete(group) && !this.dirty) this.changed?.();
  }
}

export const DispatchDraftContext = createContext<DispatchDraft | null>(null);

export function useDispatchField<K extends keyof Fields>(
  field: K,
  initial: Fields[K],
  group: Group = 0,
) {
  const draft = useContext(DispatchDraftContext);
  const [value, setValue] = useState<Fields[K]>(() => draft?.read(field, group) ?? initial);
  function change(next: Fields[K]) {
    draft?.write(field, next, group, initial);
    setValue(next);
  }
  return [value, change] as const;
}
