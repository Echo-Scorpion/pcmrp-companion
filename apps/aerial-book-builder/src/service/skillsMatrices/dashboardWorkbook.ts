import type { SkillsMatrices } from '../generated/types.gen';
import type { ExcelCell, ExcelWorkbook } from '../excelWorkbook';
import { UiFailure } from '../interfaceLanguage/issue';
import { matrixDashboard } from './matrixReport';

const changed = () =>
  new UiFailure('The dashboard changed or is incomplete. Refresh the matrix list and try again.');
const fields = [
  'Matrix ID',
  'Matrix',
  'Version',
  'Supervisor',
  'Second supervisor',
  'People',
  'Skills',
  'Met',
  'Expectations',
  'Staffing gaps',
  'Planned',
  'Past plan',
  'Expires in 30 days',
  'Expired',
  'No target',
  'Unavailable',
  'Checked',
];
const details = [
  'Matrix ID',
  'Version',
  'Skill ID',
  'Skill',
  'Required level',
  'People needed',
  'Qualified',
  'Still needed',
];

function pageRows(page: SkillsMatrices) {
  const matrix: ExcelCell[][] = [];
  const skills: ExcelCell[][] = [];
  if (!page.items.length || !Number.isFinite(Date.parse(page.checked_at))) throw changed();
  for (const { summary: s, grid: g } of matrixDashboard(page)) {
    matrix.push([
      s.matrix_id,
      s.name,
      s.version,
      s.supervisor_active ? s.supervisor_name : null,
      s.second_supervisor_active ? (s.second_supervisor_name ?? null) : null,
      s.people_count,
      s.skill_count,
      g.met,
      g.total,
      g.shortage,
      g.planned,
      g.overdue,
      g.expiring,
      g.expired,
      g.missing,
      g.unavailable,
    ]);
    for (const [n, cell] of g.rows[0].cells.entries()) {
      const skill = cell.requirement;
      const minimum = skill.minimum ?? s.people_count;
      skills.push([
        s.matrix_id,
        s.version,
        skill.skill_id,
        skill.skill,
        skill.level,
        minimum,
        g.counts[n],
        Math.max(0, minimum - g.counts[n]),
      ]);
    }
  }
  return { matrix, skills, next: page.next_offset };
}

type Page = ReturnType<typeof pageRows>;
export async function dashboardWorkbook(
  visible: SkillsMatrices,
  query: { offset: number; search: string },
  read: (offset: number) => Promise<SkillsMatrices>,
  signal: AbortSignal,
): Promise<ExcelWorkbook> {
  const pages = new Map<number, Page>();
  const rows: ExcelCell[][] = [];
  const skills: ExcelCell[][] = [];
  const ids = new Set<string>();
  async function load(offset: number) {
    signal.throwIfAborted();
    const data = await read(offset);
    signal.throwIfAborted();
    if (
      data.today !== visible.today ||
      data.context.actor_sid !== visible.context.actor_sid ||
      data.context.instance_id !== visible.context.instance_id
    )
      throw changed();
    return { values: pageRows(data), checked: data.checked_at };
  }
  let offset = 0;
  for (;;) {
    const { values, checked } = await load(offset);
    pages.set(offset, values);
    for (const row of values.matrix) {
      const id = String(row[0]);
      if (ids.has(id)) throw changed();
      ids.add(id);
      rows.push([...row, checked]);
    }
    skills.push(...values.skills);
    if (
      (rows.length + 1) * fields.length + (skills.length + 1) * details.length + 12 > 1_000_000 ||
      skills.length > 100_000
    )
      throw new UiFailure(
        'Too many matrix results for Excel. Narrow the matrix search and try again.',
      );
    if (values.next === null) break;
    if (values.next !== offset + values.matrix.length) throw changed();
    offset = values.next;
  }
  if (JSON.stringify(pages.get(query.offset)) !== JSON.stringify(pageRows(visible)))
    throw changed();
  // Only explicit export requests read beyond the visible page. A second pass prevents
  // a changing result, roster, permission or sort order from silently mixing the pages.
  if (pages.size > 1) {
    for (const [start, first] of pages) {
      if (JSON.stringify((await load(start)).values) !== JSON.stringify(first)) throw changed();
    }
  }
  return {
    name: 'Skills dashboard ' + visible.today,
    sheets: [
      { name: 'Dashboard', columns: fields, rows },
      { name: 'By skill', columns: details, rows: skills },
      {
        name: 'Scope',
        columns: ['Field', 'Value'],
        rows: [
          ['Service day', visible.today],
          ['Active matrix search', query.search.trim() || 'All active matrices'],
          ['Matching matrices', rows.length],
          [
            'Counts',
            'Each matrix counts its own membership. Use Training analytics for unique activity across the account.',
          ],
          [
            'Dates',
            'Past plan is a subset of Planned. Upcoming expiries include qualifying results that expire today or in the next 30 days.',
          ],
        ],
      },
    ],
  };
}
