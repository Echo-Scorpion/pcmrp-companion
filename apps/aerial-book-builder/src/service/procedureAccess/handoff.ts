import type {
  ProcedureSummary,
  SopHandoff,
  SopHandoffView,
  SopPerson,
} from '../generated/types.gen';

export type Handover = { contributors: string[]; note: string; ordered: boolean };

export function handoffFrom(
  value?: SopHandoffView | null,
  status?: ProcedureSummary['status'],
): Handover {
  const active = status === 'approved' ? null : value;
  return {
    contributors: active?.contributors.map((p) => p.sid) ?? [],
    note: active?.note ?? '',
    ordered: !!value?.ordered,
  };
}

export function handoffProblem(value: Handover, names: ReadonlyMap<string, string>) {
  if (value.contributors.some((sid) => !sid || !names.has(sid)))
    return 'Choose an available Procedures supervisor in each row or remove the empty row.' as const;
  if (new Set(value.contributors).size !== value.contributors.length)
    return 'Choose each colleague only once.' as const;
  if (value.note.trim() && !value.contributors.length)
    return 'Choose who should receive your handover note.' as const;
  return null;
}

// Sending an explicit empty object clears a previous handover. Leaving the
// field absent keeps the original request shape for older saved commands.
export function sendHandoff(
  value: Handover,
  reviewers: number,
  previous: boolean,
): SopHandoff | undefined {
  const note = value.note.trim();
  const order = reviewers === 2 && value.ordered;
  if (!value.contributors.length && !order) return previous ? {} : undefined;
  return {
    ...(value.contributors.length
      ? { contributors: value.contributors, ...(note ? { note } : {}) }
      : {}),
    ...(order ? { ordered: true } : {}),
  };
}

export function stage(
  value: SopHandoffView | null | undefined,
  assigned: SopPerson[],
  signed: number,
  actor: string,
) {
  const next = assigned[signed];
  if (!value?.ordered)
    return { turn: !assigned.length || assigned.some((p) => p.sid === actor), next: '' };
  return {
    turn:
      assigned.length === 2 &&
      next?.sid === actor &&
      !assigned.some((p) => value.unavailable.includes(p.sid)),
    next: next?.name || 'the assigned reviewer',
  };
}
