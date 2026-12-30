import type { UiText, UiKey } from './interfaceLanguage';
import { formatUi, UiFailure } from './interfaceLanguage/issue';
import type { ProcedureContent, SkillCoverage } from './generated/types.gen';
import { leanCode, leanId, leanLabel } from './leanValues';
import { parseTable } from './bomChangePreview';
import { skillLevels } from './skillCoverage';
import type {
  SkillsAssignment,
  SkillsGoal,
  SkillsCourse,
  SkillsItem,
  SkillsPersonChange,
  SkillsQuestion,
} from './skillsClient';

export const newQuestion = (): SkillsQuestion => ({ prompt: '', choices: ['', ''] });

export function blankItem(): SkillsItem {
  return {
    skill_id: '',
    skill: '',
    material: '',
    level: 3,
    check: 'trainer',
    trainer_check: false,
    renew_days: null,
    procedure_id: null,
    procedure_revision: null,
    questions: [],
  };
}

export function blankCourse(): SkillsCourse {
  return {
    course_id: '',
    title: '',
    description: '',
    minutes: 15,
    retries: 1,
    require_signature: true,
    require_photo: false,
    show_failures: true,
    archived: false,
    levels: skillLevels.slice(1),
    sections: [{ title: 'Getting started', items: [blankItem()] }],
  };
}

export function courseProblem(course: SkillsCourse, t: UiText = (key) => key) {
  if (!leanId.test(course.course_id)) return t('Enter a course ID, such as BAY-4.');
  if (!leanLabel(course.title) || !course.description.trim())
    return t('Name the course and explain what the employee will learn.');
  if (!course.levels.every((value) => leanLabel(value))) return t('Name all four levels.');
  if (!Number.isInteger(course.minutes) || course.minutes < 1 || course.minutes > 10080)
    return t('Enter the estimated minutes, from 1 to 10,080.');
  if (!Number.isInteger(course.retries) || course.retries < 0 || course.retries > 10)
    return t('Choose from 0 to 10 retries.');
  const seen = new Set<string>();
  for (const section of course.sections) {
    if (!leanLabel(section.title) || !section.items.length)
      return t('Name each section and add at least one item.');
    for (const item of section.items) {
      if (!leanId.test(item.skill_id) || !leanLabel(item.skill) || !item.material.trim())
        return formatUi(t('Add a skill ID, name and instructions to each item in {section}.'), {
          section: section.title,
        });
      if (seen.has(item.skill_id))
        return formatUi(t('Use {id} only once in this course.'), { id: item.skill_id });
      seen.add(item.skill_id);
      if (item.procedure_id && !item.procedure_revision)
        return formatUi(t('Choose an approved procedure revision for {skill}.'), {
          skill: item.skill,
        });
      if (
        item.renew_days !== null &&
        (!Number.isInteger(item.renew_days) || item.renew_days < 1 || item.renew_days > 3650)
      )
        return formatUi(t('Enter 1 to 3,650 days or leave renewal blank for {skill}.'), {
          skill: item.skill,
        });
      if (item.check === 'quiz') {
        if (!item.questions.length)
          return formatUi(t('Add a quiz question for {skill}.'), { skill: item.skill });
        for (const [n, q] of item.questions.entries()) {
          const options = new Set(
            q.choices.map((entry) => entry.trim().replace(/\s+/g, ' ').toLowerCase()),
          );
          if (
            !q.prompt.trim() ||
            !q.choices.every((value) => leanLabel(value)) ||
            options.size !== q.choices.length ||
            q.correct === undefined ||
            !q.choices[q.correct]
          )
            return formatUi(
              t('{skill} · Question {number} needs different choices and one correct answer.'),
              { skill: item.skill, number: n + 1 },
            );
        }
      }
    }
  }
  return seen.size < 1 || seen.size > 20 ? t('Use 1 to 20 items per course.') : '';
}

// Draft only questions whose answer and alternatives can be taken literally
// from this approved revision. A supervisor checks and edits these before saving.
export function stepQuestions(content: ProcedureContent): SkillsQuestion[] {
  const questions: SkillsQuestion[] = [];
  for (const key of ['expected', 'title'] as const) {
    const labels = content.steps.map((step) => step[key]?.trim()).filter((s) => leanLabel(s));
    for (const [n, step] of content.steps.entries()) {
      const answer = step[key]?.trim();
      if (!leanLabel(answer)) continue;
      const unique = new Map(labels.map((value) => [value.toLowerCase(), value]));
      unique.delete(answer.toLowerCase());
      const choices = [...unique.values()].slice(0, 3);
      if (!choices.length) continue;
      const correct = (questions.length + 1) % (choices.length + 1);
      choices.splice(correct, 0, answer);
      questions.push({
        prompt:
          key === 'title'
            ? 'Which step comes at position ' + (n + 1) + '?'
            : 'What should you see after “' + step.title + '”?',
        choices,
        correct,
      });
      if (questions.length === 5) return questions;
    }
  }
  return questions;
}

export const personHeader = 'Employee ID,Name,Station,Shift';
export const peopleHeader = personHeader + ',Clock number,Department,Tags';
export function employeeDetailsProblem(value: SkillsPersonChange['details']) {
  if (!value) return null;
  const { clock_number, department, tags = [] } = value;
  if (
    (clock_number && (!leanLabel(clock_number) || clock_number.length > 32)) ||
    (department && !leanLabel(department))
  )
    return 'Check the clock number and department.';
  if (
    tags.length > 12 ||
    tags.some((tag) => !leanLabel(tag)) ||
    new Set(tags.map((t) => t.trim().replace(/\s+/g, ' ').toLowerCase())).size !== tags.length
  )
    return 'Use up to 12 different tags. Separate them with a vertical bar.';
  return null;
}

// Only ASCII letters may be folded in an employee identifier. Invalid
// characters must reach leanId unchanged, even when uppercase looks valid.
export function employeeCode(value: string) {
  return value.trim().replace(/[a-z]/g, (letter) => letter.toUpperCase());
}

export function parsePeople(text: string, existing: Set<string>): SkillsPersonChange[] {
  const rows = parseTable(text);
  // Even ID and EMPLOYEE_ID can be valid employee codes. Require an
  // entire template row with each label in its own column.
  const first = rows[0]?.map((cell) => cell.trim().toLowerCase()) ?? [];
  const labels = peopleHeader.toLowerCase().split(',');
  const heading =
    ['employee id', 'employee_id', 'id'].includes(first[0]) &&
    first.every((cell, index) => index === 0 || cell === labels[index]);
  const extended = heading && first.length === labels.length;
  if (extended || (heading && first.length === 4)) rows.shift();
  if (rows.length < 1 || rows.length > 100) throw new UiFailure('Paste 1 to 100 people at a time.');
  const used = new Set(existing);
  return rows.map((row, index) => {
    const [id, employee, station, shift, clock, department, tags] = row.map((cell) => cell.trim());
    const employee_id = employeeCode(id);
    if (
      row.length !== (extended ? 7 : 4) ||
      !leanId.test(employee_id) ||
      ![employee, station, shift].every((v) => leanLabel(v))
    )
      throw new UiFailure(
        'Check row {row}. Use the template with its header or enter ID, name, station and shift in four columns.',
        { row: index + 1 },
      );
    if (used.has(employee_id))
      throw new UiFailure('{id} already exists. Edit that person or remove the duplicate row.', {
        id: employee_id,
      });
    used.add(employee_id);
    const details = extended
      ? {
          clock_number: clock || null,
          department: department || null,
          tags: tags ? tags.split('|').map((t) => t.trim()) : [],
        }
      : undefined;
    const problem = employeeDetailsProblem(details);
    if (problem)
      throw new UiFailure(
        problem === 'Check the clock number and department.'
          ? 'Check row {row}. Check the clock number and department.'
          : 'Check row {row}. Use up to 12 different tags. Separate them with a vertical bar.',
        { row: index + 1 },
      );
    return {
      employee_id,
      ...(details ? { details } : {}),
      employee,
      station,
      shift,
      expected_version: '0',
      archived: false,
      account_sid: null,
    };
  });
}

export function addDays(today: string, count: number) {
  const d = new Date(today + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + count);
  return d.toISOString().slice(0, 10);
}

export function plannedOn(row: SkillCoverage) {
  return (row as SkillCoverage & { planned_on?: string | null }).planned_on ?? null;
}

export function overdueTarget(row: SkillCoverage, today: string) {
  return (
    !row.target.archived && !!row.gaps.length && !!row.target.due_on && row.target.due_on < today
  );
}

type TeamKey = Pick<SkillsGoal, 'station' | 'shift' | 'skill_id' | 'skill'>;
export type SkillsTeam = TeamKey & {
  required: number;
  met: number;
  expiring: number;
  overdue: number;
  scheduled: number;
  qualified: number;
  goal?: SkillsGoal;
  shortage: number;
};
/** A team expectation can be lower than an individual's next development goal. */
export function meetsSkillLevel(row: SkillCoverage, level: number) {
  return (row.level ?? 0) >= level && row.gaps.every((gap) => gap === 'below_target');
}

export function teams(
  targets: SkillCoverage[],
  today: string,
  goals: SkillsGoal[] = [],
): SkillsTeam[] {
  const groups = new Map<string, SkillsTeam>();
  function getGroup({ station, shift, skill_id, skill }: TeamKey) {
    const key = JSON.stringify([station, shift, skill_id]);
    let group = groups.get(key);
    if (!group) {
      group = {
        station,
        shift,
        skill_id,
        skill,
        required: 0,
        met: 0,
        expiring: 0,
        overdue: 0,
        scheduled: 0,
        qualified: 0,
        shortage: 0,
      };
      groups.set(key, group);
    }
    return group;
  }
  for (const goal of goals) getGroup(goal).goal = goal;
  for (const row of targets) {
    if (row.target.archived) continue;
    const group = getGroup(row.target);
    if (!group.required) group.skill = row.target.skill;
    group.required++;
    if (!row.gaps.length) group.met++;
    if (row.gaps.includes('name_conflict')) group.skill = 'Check skill name';
    if (expiring(row, today)) group.expiring++;
    if (overdueTarget(row, today)) group.overdue++;
    if (plannedOn(row)) group.scheduled++;
    if (group.goal?.minimum && meetsSkillLevel(row, group.goal.level)) group.qualified++;
  }
  const result = [...groups.values()].filter((g) => g.required || g.goal?.minimum);
  for (const g of result) g.shortage = Math.max(0, (g.goal?.minimum ?? 0) - g.qualified);
  return result.sort(
    (a, b) =>
      b.shortage - a.shortage ||
      a.met / Math.max(1, a.required) - b.met / Math.max(1, b.required) ||
      a.station.localeCompare(b.station),
  );
}

export function expiring(row: SkillCoverage, today: string, within = 30) {
  return (
    !!row.expires_on &&
    !row.target.archived &&
    row.expires_on >= today &&
    row.expires_on <= addDays(today, within)
  );
}

export function trainingCode(raw: string) {
  return /^(?:TR\/)?([A-F0-9]{12})$/.exec(leanCode(raw))?.[1] ?? null;
}

export function pending(row: SkillsAssignment) {
  return !row.archived && !row.cancelled && row.done < row.total;
}

export function taskStatus(row: SkillsAssignment, today: string, t: UiText = (key) => key) {
  if (row.cancelled) return t('Cancelled');
  if (row.archived) return t('Archived');
  if (row.done === row.total) return t('Complete');
  const states: UiKey[] = [];
  if (row.due_on && row.due_on < today) states.push('Overdue');
  if (row.waiting) states.push('Trainer check');
  if (row.locked) states.push('Needs coaching');
  if (!states.length) states.push(row.version === '1' ? 'Assigned' : 'In progress');
  return states.map(t).join(' · ');
}

export function byUrgency(left: SkillsAssignment, right: SkillsAssignment) {
  return (
    Number(pending(right)) - Number(pending(left)) ||
    (pending(left) ? (left.due_on ?? '9999').localeCompare(right.due_on ?? '9999') : 0) ||
    right.updated_at.localeCompare(left.updated_at)
  );
}

export function courseProgress(rows: SkillsAssignment[]) {
  const active = rows.filter((row) => !row.cancelled && !row.archived);
  return {
    items: active.reduce((n, a) => n + a.total, 0),
    done: active.reduce((n, a) => n + a.done, 0),
    complete: active.filter((a) => a.done === a.total).length,
    assigned: active.length,
  };
}
