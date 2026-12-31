import type {
  ProcedureContent,
  ProcedureSummary,
  ProcedureSuggestion,
} from '../generated/types.gen';
import { leanCode } from '../leanValues';

export function nextId(value: string | null | undefined, manual: boolean, existing: string) {
  return existing || (!manual && value && /^SOP-[0-9]{6,27}$/.test(value) ? value : '');
}

export function uniqueOperation(rows: ProcedureSuggestion[], more?: number | null) {
  if (more != null || !rows.length) return;
  const first = rows[0];
  if (
    rows.every(
      (row) =>
        leanCode(row.value) === leanCode(first.value) &&
        leanCode(row.station ?? '') === leanCode(first.station ?? ''),
    )
  )
    return first;
}

export function pickOperation(
  row: ProcedureSuggestion,
  current: Pick<ProcedureContent, 'part_number' | 'station'>,
): Partial<ProcedureContent> | undefined {
  const part = leanCode(current.part_number ?? '');
  if (part && row.part_number && part !== leanCode(row.part_number)) return;
  return {
    operation: row.value,
    ...(!part &&
      row.part_number &&
      row.part_number.length <= 48 && { part_number: row.part_number }),
    ...(!current.station.trim() && row.station && { station: row.station }),
  };
}

export type Choice = ProcedureSuggestion | { source: 'settings'; value: string };
export function stationChoices(names: string[], rows: ProcedureSuggestion[], search: string) {
  const values = new Map<string, Choice>();
  const term = leanCode(search).normalize('NFC');
  for (const name of names) {
    const key = leanCode(name).normalize('NFC');
    if (key.includes(term)) values.set(key, { value: name, source: 'settings' });
  }
  for (const row of rows) {
    const key = leanCode(row.value).normalize('NFC');
    if (!values.has(key) && key.includes(term)) values.set(key, row);
  }
  return [...values.values()];
}
export function matchingInstructions(rows: ProcedureSummary[], parts: string[], operation: string) {
  const name = leanCode(operation);
  return rows.filter(
    (row) =>
      row.status === 'approved' &&
      (!row.part_number || parts.includes(leanCode(row.part_number))) &&
      (!row.operation || !name || leanCode(row.operation) === name),
  );
}
