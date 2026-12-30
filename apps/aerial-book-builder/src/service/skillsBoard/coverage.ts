import { UiFailure } from '../interfaceLanguage/issue';
import type { LeanOwner } from '../leanClient';
import { leanLabel } from '../leanValues';
import { training, type SkillsFilter, type SkillsReport } from '../skillsClient';
import { addDays, pending, teams, type SkillsTeam } from '../skillsTools';

export type BoardFilter = Pick<SkillsFilter, 'station' | 'shift'>;
type CoverageRow = Omit<SkillsTeam, 'station' | 'shift' | 'goal'> & {
  minimum: number;
  level?: number;
};
type Shift = {
  station: string;
  shift: string;
  rows: CoverageRow[];
  openCourses: number;
  waiting: number;
};
export type Coverage = { today: string; shifts: Shift[] };

const shiftKey = ({ station, shift }: BoardFilter) => JSON.stringify([station, shift]);
const completeTeam = (item: BoardFilter) => leanLabel(item.station) && leanLabel(item.shift);
const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
const level = (n: number) => count(n) && n >= 1 && n <= 4;
const incomplete = 'Coverage is incomplete. Refresh before using this display.';

function complete(report: SkillsReport & { next_offset?: number | null }) {
  const { today, goals, targets, assignments } = report;
  if (
    report.next_offset != null ||
    !/^\d{4}-\d{2}-\d{2}$/.test(today) ||
    addDays(today, 0) !== today
  )
    return false;
  const seen = new Set<string>();
  for (const { target, gaps, level: achieved } of targets) {
    if (target.archived) continue;
    const key = JSON.stringify([target.employee_id, target.skill_id]);
    if (
      seen.has(key) ||
      !target.employee_id ||
      !completeTeam(target) ||
      !target.skill_id ||
      !leanLabel(target.skill) ||
      !level(target.level) ||
      !Array.isArray(gaps) ||
      (achieved === null ? !gaps.length : !count(achieved) || achieved > 4)
    )
      return false;
    seen.add(key);
  }
  return (
    goals.every(
      (goal) =>
        completeTeam(goal) &&
        goal.skill_id &&
        leanLabel(goal.skill) &&
        level(goal.level) &&
        count(goal.minimum),
    ) &&
    assignments.every(
      (a) =>
        completeTeam(a) &&
        typeof a.archived === 'boolean' &&
        typeof a.cancelled === 'boolean' &&
        count(a.done) &&
        count(a.total) &&
        count(a.waiting) &&
        a.done + a.waiting <= a.total,
    )
  );
}

// Transform the complete report on the read boundary. Keep only team totals in
// component state, including while the user reviews a print snapshot.
export async function readCoverage(
  owner: LeanOwner,
  { station, shift }: BoardFilter,
  signal: AbortSignal,
): Promise<Coverage> {
  if (!owner.supervise) throw new UiFailure('Skills supervisor access is required.');
  const report = await training.report(owner, { station, shift }, signal).catch(() => {
    signal.throwIfAborted();
    throw new UiFailure('Coverage unavailable. Check the connection or try one station and shift.');
  });
  try {
    if (complete(report)) return aggregate(report, { station, shift });
  } catch {
    // Never send service diagnostics, malformed records or partial totals to the wall.
  }
  throw new UiFailure(incomplete);
}

function aggregate(report: SkillsReport, { station, shift }: BoardFilter): Coverage {
  const selected = (item: BoardFilter) =>
    (!station || item.station === station) && (!shift || item.shift === shift);
  const targets = report.targets.filter(({ target }) => selected(target));
  const shifts = new Map<string, Shift>();
  for (const team of teams(targets, report.today, report.goals.filter(selected))) {
    const { station, shift, goal, ...row } = team;
    const key = shiftKey(team);
    const group: Shift = shifts.get(key) ?? {
      station,
      shift,
      rows: [],
      openCourses: 0,
      waiting: 0,
    };
    group.rows.push({ ...row, minimum: goal?.minimum ?? 0, level: goal?.level });
    shifts.set(key, group);
  }
  // Assignments carry the issuing shift and a total awaiting sign-off, not
  // individual item states. Never attribute those checks to each listed skill.
  for (const assignment of report.assignments) {
    const group = shifts.get(shiftKey(assignment));
    if (!group || !pending(assignment)) continue;
    group.openCourses++;
    group.waiting += assignment.waiting;
  }
  return { today: report.today, shifts: [...shifts.values()] };
}

export async function verifyCoverage(
  owner: LeanOwner,
  filters: BoardFilter,
  displayed: Coverage,
  signal: AbortSignal,
) {
  const fresh = await readCoverage(owner, filters, signal);
  if (JSON.stringify(fresh) !== JSON.stringify(displayed))
    throw new UiFailure('Coverage changed. Refresh and check the new totals before printing.');
}
