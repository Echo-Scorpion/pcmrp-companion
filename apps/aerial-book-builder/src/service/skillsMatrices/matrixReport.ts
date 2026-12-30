import { UiFailure } from '../interfaceLanguage/issue';
import type { SkillsMatrices } from '../generated/types.gen';
import type { ExcelWorkbook } from '../excelWorkbook';
import { plannedOn } from '../skillsTools';
import { matrixCoverage } from './matrixCoverage';
import { sameSkill } from './matrixDraft';

const incomplete = 'The shared matrix changed. Refresh the list before reviewing coverage.';

export function matrixDashboard(data: SkillsMatrices) {
  const { dashboard, items } = data;
  if (
    !dashboard ||
    dashboard.length !== items.length ||
    new Set(items.map((s) => s.matrix_id)).size !== items.length
  )
    throw new UiFailure(incomplete);
  return items.map((summary, index) => {
    const definition = dashboard[index];
    if (
      summary.archived ||
      definition.matrix_id !== summary.matrix_id ||
      definition.name !== summary.name ||
      definition.employees.length !== summary.people_count ||
      definition.skills.length !== summary.skill_count
    )
      throw new UiFailure(incomplete);
    const members = new Set(definition.employees);
    const wanted = new Map(definition.skills.map((s) => [s.skill_id, s]));
    const selected = { ...summary, definition, latest_version: summary.version };
    const grid = matrixCoverage({
      ...data,
      selected,
      next_offset: null,
      targets: data.targets.filter(
        (row) =>
          members.has(row.target.employee_id) &&
          sameSkill(wanted.get(row.target.skill_id), row.target),
      ),
    });
    if (!grid) throw new UiFailure(incomplete);
    return { summary, grid };
  });
}

export function matrixWorkbook(data: SkillsMatrices): ExcelWorkbook {
  const grid = matrixCoverage(data);
  if (!data.selected || !grid) throw new UiFailure(incomplete);
  const { definition: matrix, version, supervisor_name } = data.selected;
  return {
    name: 'Skills ' + matrix.matrix_id + ' ' + data.today,
    sheets: [
      {
        name: 'Matrix',
        columns: ['Field', 'Value'],
        rows: [
          ['Matrix', matrix.name],
          ['Code', matrix.matrix_id],
          ['Version', version],
          ['Service date', data.today],
          ['Checked', data.checked_at],
          ['Accountable supervisor', supervisor_name],
          ...(matrix.second_supervisor_sid
            ? [['Second supervisor', data.selected.second_supervisor_name ?? 'Name unavailable']]
            : []),
          ['Manual signatures', matrix.require_signatures ? 'Required' : 'Optional'],
          ['Expectations met', grid.met],
          ['Total expectations', grid.total],
          ['Staffing gaps by skill', grid.shortage],
          ['Training planned', grid.planned],
          ['Past planned date', grid.overdue],
          ['Expired', grid.expired],
          ['Expires within 30 days', grid.expiring],
          ...matrix.levels.map((description, i) => ['Level ' + (i + 1), description]),
        ],
      },
      {
        name: 'By skill',
        columns: [
          'Skill ID',
          'Skill',
          'Required level',
          'Minimum people',
          'Qualified',
          'Still needed',
        ],
        rows: matrix.skills.map((s, i) => [
          s.skill_id,
          s.skill,
          s.level,
          s.minimum ?? matrix.employees.length,
          grid.counts[i],
          Math.max(0, (s.minimum ?? matrix.employees.length) - grid.counts[i]),
        ]),
      },
      {
        name: 'People and skills',
        columns: [
          'Employee ID',
          'Person',
          'Station',
          'Shift',
          'Skill ID',
          'Skill',
          'Required',
          'Achieved',
          'Status',
          'Planned',
          'Assessed',
          'Expires',
          'Procedure',
          'Assessed revision',
        ],
        rows: grid.rows.flatMap(({ person, id, cells }) =>
          cells.map(({ record, requirement: r, label }) => [
            id,
            person?.employee ?? null,
            person?.station ?? null,
            person?.shift ?? null,
            r.skill_id,
            r.skill,
            r.level,
            record?.level ?? null,
            label,
            record ? plannedOn(record) : null,
            record?.assessed_on ?? null,
            record?.expires_on ?? null,
            record?.target.procedure_id ?? r.procedure_id ?? null,
            record?.assessed_revision ?? null,
          ]),
        ),
      },
    ],
  };
}
