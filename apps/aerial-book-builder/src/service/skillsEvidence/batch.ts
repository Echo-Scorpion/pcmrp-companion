import type { SkillCoverage, SkillTarget, TrainingEvent } from '../generated/types.gen';
import type { UiText } from '../interfaceLanguage';
import { UiFailure } from '../interfaceLanguage/issue';
import { lean, type LeanOwner } from '../leanClient';
import { leanCode, leanId } from '../leanValues';
import {
  downloadCertificate,
  inspectCertificate,
  uploadCertificate,
  type Selection,
} from './certificate';

type Identity = Pick<SkillTarget, 'employee_id' | 'skill_id'>;
type Reviewed = Identity & {
  employee: string;
  skill: string;
  assessment_version: string;
  expected_version: string;
  assessed_on: string;
  level: number;
  expires_on?: string | null;
  trainer?: string | null;
};
type Result =
  | 'invalid'
  | 'unmatched'
  | 'unassessed'
  | 'unavailable'
  | 'occupied'
  | 'ready'
  | 'changed'
  | 'retry'
  | 'attached';
export type CertificateRow = {
  id: string;
  name: string;
  selected?: Selection;
  match?: Reviewed;
  state: Result;
  checked: boolean;
  attempted?: boolean;
};
export type RowStatus = Result | 'duplicate' | 'collision';

function active(owner: LeanOwner, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!owner.supervise || !owner.valid())
    throw new UiFailure('Reopen Skills and check your supervisor access.');
}
export function suggestedMatch(name: string): Identity | null {
  if (!/\.pdf$/i.test(name)) return null;
  const pair = name.slice(0, -4).split('__');
  if (
    pair.length !== 2 ||
    !pair.every((token) => token === token.trim() && leanId.test(leanCode(token)))
  )
    return null;
  return { employee_id: leanCode(pair[0]), skill_id: leanCode(pair[1]) };
}

function same(a: Identity, b: Identity) {
  return a.employee_id === b.employee_id && a.skill_id === b.skill_id;
}
export function batchStatus(rows: CertificateRow[], row: CertificateRow): RowStatus {
  if (!row.selected || row.state === 'attached') return row.state;
  const duplicates = rows.filter(
    (other) => other.selected?.file.sha256 === row.selected!.file.sha256,
  );
  if (duplicates.some((other) => other.state === 'attached') || duplicates[0]?.id !== row.id)
    return 'duplicate';
  if (
    row.match &&
    rows.some(
      (other) =>
        other.id !== row.id &&
        other.selected?.file.sha256 !== row.selected?.file.sha256 &&
        other.match &&
        same(row.match!, other.match) &&
        other.state !== 'occupied',
    )
  )
    return 'collision';
  return row.state;
}
function eligible(rows: CertificateRow[], row: CertificateRow) {
  const status = batchStatus(rows, row);
  return row.checked && (status === 'ready' || status === 'retry') && !!row.match && !!row.selected;
}
export const actionable = (rows: CertificateRow[]) => rows.filter((row) => eligible(rows, row));

async function byId(owner: LeanOwner, key: Identity, signal: AbortSignal) {
  // Exact ID matching only. A name or fuzzy match must be chosen by the supervisor.
  let offset = 0;
  while (true) {
    active(owner, signal);
    const page = await lean.skills(
      owner,
      { search: key.employee_id, archived: false, offset },
      signal,
    );
    active(owner, signal);
    const found = page.items.find((row) => same(row.target, key));
    if (found) return found;
    if (page.next_offset === null || page.next_offset <= offset) return;
    offset = page.next_offset;
  }
}
async function latestGrade(owner: LeanOwner, key: Identity, version: string, signal: AbortSignal) {
  const { employee_id, skill_id } = key;
  let offset = 0;
  while (true) {
    active(owner, signal);
    const page = await lean.history(owner, { employee_id, skill_id, offset }, signal);
    active(owner, signal);
    if (!offset && page.events[0]?.version !== version) return;
    if (page.events.some((event) => !same(event.target, key))) return;
    const graded = page.events.find((event) => event.assessment);
    if (graded) return graded;
    if (page.next_offset === null || page.next_offset <= offset) return;
    offset = page.next_offset;
  }
}
function record(event: TrainingEvent, expected_version: string): Reviewed {
  const { employee_id, employee, skill_id, skill } = event.target;
  const { assessed_on, expires_on, level, trainer } = event.assessment!;
  return {
    employee_id,
    employee,
    skill_id,
    skill,
    assessment_version: event.version,
    expected_version,
    assessed_on,
    expires_on,
    level,
    trainer,
  };
}
function original(event: TrainingEvent) {
  return event.assessment?.certificate ?? event.certificate_addendum?.file;
}
export async function chooseRecord(
  owner: LeanOwner,
  row: CertificateRow,
  target: SkillCoverage,
  signal: AbortSignal,
): Promise<CertificateRow> {
  active(owner, signal);
  if (row.state === 'attached' || !row.selected) return row;
  // Changing the mapping after a partial transfer always starts a new upload.
  const pending: CertificateRow = {
    ...row,
    selected: { ...row.selected, upload_id: crypto.randomUUID() },
    checked: false,
    attempted: false,
    match: undefined,
  };
  if (
    target.target.archived ||
    target.gaps.some((gap) => ['archived', 'unavailable', 'name_conflict'].includes(gap))
  )
    return { ...pending, state: 'unavailable' };
  if (!target.assessed_on || target.level === null) return { ...pending, state: 'unassessed' };
  try {
    const grade = await latestGrade(owner, target.target, target.version, signal);
    if (
      !grade?.assessment ||
      grade.target.archived ||
      grade.target.employee !== target.target.employee ||
      grade.target.skill !== target.target.skill ||
      grade.target.procedure_id !== target.target.procedure_id ||
      grade.target.manual?.code !== target.target.manual?.code ||
      grade.target.manual?.revision !== target.target.manual?.revision ||
      grade.assessment.level !== target.level ||
      grade.assessment.assessed_on !== target.assessed_on
    )
      return { ...pending, state: 'changed' };
    return {
      ...pending,
      match: record(grade, target.version),
      state: original(grade) ? 'occupied' : 'ready',
    };
  } catch {
    active(owner, signal);
    return { ...pending, state: 'unavailable' };
  }
}
export async function inspectPdf(
  owner: LeanOwner,
  file: File,
  signal: AbortSignal,
): Promise<CertificateRow> {
  active(owner, signal);
  const base: CertificateRow = {
    id: crypto.randomUUID(),
    name: file.name,
    state: 'invalid',
    checked: false,
  };
  if (!/\.pdf$/i.test(file.name) || (file.type && file.type !== 'application/pdf')) return base;
  let selected: Selection;
  try {
    const bytes = file.type ? file : file.slice(0, file.size, 'application/pdf');
    selected = await inspectCertificate(bytes);
    if (!/%%EOF\s*$/.test(await bytes.slice(-1024).text())) return base;
  } catch {
    active(owner, signal);
    return base;
  }
  active(owner, signal);
  const next: CertificateRow = { ...base, selected, state: 'unmatched' };
  const ids = suggestedMatch(file.name);
  if (!ids) return next;
  try {
    const row = await byId(owner, ids, signal);
    return row ? chooseRecord(owner, next, row, signal) : next;
  } catch {
    active(owner, signal);
    return { ...next, state: 'unavailable' };
  }
}

async function attach(
  owner: LeanOwner,
  row: CertificateRow,
  signal: AbortSignal,
  progress: (text: string) => void,
  t: UiText,
): Promise<Result> {
  const match = row.match!,
    selected = row.selected!;
  const current = await latestGrade(owner, match, match.expected_version, signal);
  if (
    !current?.assessment ||
    JSON.stringify(record(current, match.expected_version)) !== JSON.stringify(match)
  )
    return 'changed';
  const { employee_id, skill_id, assessment_version: version, expected_version } = match;
  const file = original(current);
  if (file) {
    // A reply may have gone missing. Confirm the stored bytes before resolving
    // this row. Never send the next file into the same assessment.
    if (
      !row.attempted ||
      file.sha256 !== selected.file.sha256 ||
      current.certificate_addendum?.uploaded_by !== owner.context.actor_sid
    )
      return 'occupied';
  } else {
    await uploadCertificate(
      owner,
      { employee_id, skill_id, expected_version },
      selected,
      signal,
      progress,
      t,
      version,
    );
  }
  await downloadCertificate(owner, { employee_id, skill_id, version }, selected.file, signal);
  return 'attached';
}

export async function commitBatch(
  owner: LeanOwner,
  rows: CertificateRow[],
  signal: AbortSignal,
  update: (row: CertificateRow) => void,
  progress: (text: string) => void,
  t: UiText,
) {
  active(owner, signal);
  const queue = actionable(rows);
  for (const [index, row] of queue.entries()) {
    active(owner, signal);
    const label = index + 1 + ' / ' + queue.length + ' · ' + row.name;
    progress(label);
    const pending = { ...row, attempted: true };
    update(pending);
    let state: Result;
    try {
      state = await attach(owner, row, signal, (value) => progress(label + ' · ' + value), t);
    } catch {
      active(owner, signal);
      state = 'retry';
    }
    active(owner, signal);
    update({ ...pending, state, checked: state === 'retry' });
    if (owner.commands.snapshot()) break;
  }
}
