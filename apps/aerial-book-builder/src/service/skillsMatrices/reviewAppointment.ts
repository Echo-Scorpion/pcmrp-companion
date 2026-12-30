import type { SkillCoverage, SkillsMatrixEdition } from '../generated/types.gen';
import { UiFailure } from '../interfaceLanguage/issue';
import type { LeanOwner } from '../leanClient';
import { training, type MatrixAppointment } from '../skillsClient';
import { plannedOn } from '../skillsTools';

export type Reviewed = { change: MatrixAppointment; preview: string };

export async function reviewAppointment(
  owner: LeanOwner,
  selected: SkillsMatrixEdition,
  row: SkillCoverage,
  day: string,
  signal: AbortSignal,
): Promise<Reviewed> {
  if (!owner.supervise) throw new UiFailure('Ask a Skills supervisor to review this record.');
  const { employee_id, skill_id } = row.target;
  const change: MatrixAppointment = {
    employee_id,
    skill_id,
    expected_version: row.version,
    matrix_id: selected.matrix_id,
    ...(day ? { planned_on: day } : { clear_plan: true }),
  };
  const page = await training.previewAppointment(owner, { validate_only: change }, signal);
  const { preview, items } = page;
  const here = items.find((record) => record.matrix_id === selected.matrix_id);
  if (
    !preview ||
    !/^[0-9a-f]{64}$/.test(preview.digest) ||
    preview.matrix_id !== selected.matrix_id ||
    preview.planned_on !== (day || null) ||
    preview.level !== row.level ||
    preview.expires_on !== row.expires_on ||
    page.next_offset !== null ||
    page.total !== items.length ||
    !here ||
    here.matrix_version !== selected.version ||
    here.planned_on !== plannedOn(row) ||
    new Set(items.map((record) => record.matrix_id)).size !== items.length ||
    items.some(
      (record) =>
        !record.matrix_id ||
        record.employee_id !== employee_id ||
        record.skill_id !== skill_id ||
        record.version !== row.version ||
        record.level !== row.level ||
        record.expires_on !== row.expires_on,
    )
  )
    throw new UiFailure('The selected matrix changed. Return to the list and open it again.');
  return { change, preview: preview.digest };
}
