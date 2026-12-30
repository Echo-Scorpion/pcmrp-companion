import type { UiText, UiKey } from '../interfaceLanguage';
import type { ImpactTask, SkillCoverage, SopImpact, SopImpactQuery } from '../generated/types.gen';

export type Area = SopImpact['more'][number];
export const areas: Record<Area, UiKey> = {
  parents: 'Instructions',
  copies: 'Paper copies',
  tasks: 'Checks',
  training: 'Skills',
  courses: 'Courses',
};
export const offsetFields = {
  parents: 'parent_offset',
  copies: 'copy_offset',
  tasks: 'task_offset',
  training: 'training_offset',
  courses: 'course_offset',
} as const;
export type Offsets = Pick<SopImpactQuery, (typeof offsetFields)[Area]>;

export function areaOrder(data: SopImpact) {
  const keys = (Object.keys(areas) as Area[]).filter((area) => data[area] !== null);
  return keys.sort((a, b) => Number(!!data[b]?.length) - Number(!!data[a]?.length));
}

export function currentPage(area: Area, offsets: Offsets, count: number, t: UiText = (key) => key) {
  const start = offsets[offsetFields[area]] ?? 0;
  if (!count) return start ? t('List changed') : '0';
  return start + 1 + '–' + (start + count);
}

export function followup(data: SopImpact, row: SkillCoverage): UiKey {
  if (row.gaps.includes('reverify')) return 'Recheck due now';
  if (!row.assessed_revision) return 'No linked assessment';
  if (data.status !== 'approved' && data.requires_reverification) return 'Recheck after approval';
  if (row.gaps.length) return 'Review skill gap';
  if (data.status === 'approved' && row.assessed_revision === data.revision)
    return 'Current check recorded';
  return 'Linked skill';
}

export function taskState(item: ImpactTask, t: UiText = (key) => key) {
  const prefix = item.missed ? t('Overdue') + ' · ' : '';
  if (item.held) return prefix + t('On hold');
  if (item.recheck) return prefix + t('Check again');
  if (item.was_started) return prefix + t('Unfinished');
  return item.missed ? t('Missed · Not started') : t('Not started');
}
