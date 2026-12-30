import { expect, it } from 'vitest';
import type { UserAccessResponse } from '../generated/types.gen';
import { systemIds, type SystemId } from '../companySystems';
import { guideAccessFor } from './guideAccess';
import { catalogFor } from './guideCatalog';
import { visibleGuides, visiblePaths } from './guideVisibility';
import { guides } from './library';
import { recording, recordingIds } from './recordings';

const full: UserAccessResponse = {
  contract: 'companion-v1',
  context: { actor_sid: 'planner', instance_id: 'training' },
  role: 'Operator',
  permissions: {
    assign_part_types: true,
    manage_part_types: true,
    manage_users: true,
    submit_suggestions: true,
    purchasing: true,
    prepare_purchases: true,
    approve_purchases: true,
    receive_purchases: true,
    edit_bom_drafts: true,
    release_boms: true,
  },
  systems: { revision: '1', enabled: systemIds, supervised: systemIds },
};
const catalog = (access?: UserAccessResponse) => visibleGuides(guideAccessFor(access));
const ids = (access?: UserAccessResponse) =>
  catalog(access)
    .filter((g) => g.course)
    .map((g) => g.id);
const except = (id: SystemId) => systemIds.filter((item) => item !== id);

it('retains 194 quick clips and 156 core lessons including the expanded handbook tour', () => {
  const quick = guides.filter((g) => !g.course);
  expect(quick).toHaveLength(194);
  expect(catalog().filter((g) => !g.course)).toHaveLength(156);
  expect(quick.reduce((n, g) => n + recording(g.id)!.chapters.length, 0)).toBe(1759);
});

it('pairs complete jobs with long recordings, written steps, chapter starts and an answer', () => {
  const courses = guides.filter((g) => g.course);
  expect(courses.map((g) => g.id)).toEqual(
    expect.arrayContaining([
      'course-planning',
      'course-buying',
      'course-book',
      'course-bom-excel',
      'course-kanban',
      'course-documents',
      'course-linked-library',
      'course-procedure-training',
      'course-station-author',
      'course-revision-followup',
      'course-checks',
      'course-training',
      'course-training-records',
      'course-learner',
    ]),
  );
  expect(recordingIds.filter((id) => id.startsWith('course-')).sort()).toEqual(
    courses.map((g) => g.id).sort(),
  );
  expect(catalog(full)).toEqual(guides);
  for (const { id, course, steps } of courses) {
    const clip = recording(id)!;
    expect(clip.duration, id).toBeGreaterThanOrEqual(300);
    expect(course!.chapters[0].cue, id).toBe(0);
    expect(course!.practice.length, id).toBeGreaterThan(40);
    expect(course!.check.length, id).toBeGreaterThan(40);
    expect(
      course!.chapters.map((c) => c.title),
      id,
    ).toEqual(steps.map(([title]) => title));
    expect(new Set(clip.chapters.map((c) => c.text)).size, id).toBe(clip.chapters.length);
    for (const [i, chapter] of course!.chapters.entries()) {
      expect(Number.isInteger(chapter.cue), id).toBe(true);
      expect(clip.chapters[chapter.cue]?.text.trim(), id).toBeTruthy();
      expect(chapter.cue, id).toBeGreaterThan(course!.chapters[i - 1]?.cue ?? -1);
    }
  }
});

it('checks every required page and supervisor designation before offering the planning job', () => {
  for (const page of ['planning', 'sales'] as const) {
    for (const field of ['enabled', 'supervised'] as const) {
      const access = { ...full, systems: { ...full.systems!, [field]: except(page) } };
      expect(ids(access), field + ' ' + page).not.toContain('course-planning');
      const available = catalog(access);
      const paths = visiblePaths(new Map(available.map((g) => [g.id, g])));
      expect(paths.flatMap((p) => p.lessons.map((g) => g.id))).not.toContain('course-planning');
    }
  }
  expect(visibleGuides(systemIds).some((g) => g.id === 'course-planning')).toBe(false);
});

it('restricts the illustrated work, card and document courses to the people who can do each job', () => {
  for (const [page, id] of [
    ['procedures', 'course-procedure-training'],
    ['procedures', 'course-station-author'],
    ['procedures', 'course-revision-followup'],
    ['skills', 'course-revision-followup'],
    ['skills', 'course-procedure-training'],
    ['procedures', 'course-checks'],
    ['skills', 'course-training'],
    ['skills', 'course-training-records'],
    ['kanban', 'course-kanban'],
    ['documents', 'course-documents'],
  ] as const) {
    expect(ids(full)).toContain(id);
    for (const field of ['supervised', 'enabled'] as const) {
      const access = { ...full, systems: { ...full.systems!, [field]: except(page) } };
      expect(ids(access), page + ' ' + field).not.toContain(id);
      expect(ids(access)).toContain('course-book');
    }
  }
  const reader = { ...full, permissions: { ...full.permissions, edit_bom_drafts: false } };
  expect(ids(full)).toContain('course-bom-excel');
  expect(ids(reader)).not.toContain('course-bom-excel');
  expect(ids()).not.toContain('course-bom-excel');
});

it('offers the revision film from the impact chapter only with both supervisor grants', () => {
  const chapter = 'handbook-instruction-impact';
  const film = 'course-revision-followup';
  const both = catalogFor(guideAccessFor(full), full);
  expect(both.chapters.get(chapter)?.related).toContain(film);
  const single = { ...full, systems: { ...full.systems!, supervised: except('skills') } };
  const limited = catalogFor(guideAccessFor(single), single);
  expect(limited.chapters.has(chapter)).toBe(true);
  expect(limited.chapters.get(chapter)?.related).not.toContain(film);
  expect(limited.index.some(({ guide }) => guide.id === film)).toBe(false);
});

it('keeps a recognizable course path without naming unavailable jobs', () => {
  const available = catalog();
  const path = visiblePaths(new Map(available.map((g) => [g.id, g]))).find(
    (p) => p.title === 'Complete jobs',
  );
  const names = path!.lessons.map((g) => g.id);
  expect(names).toContain('course-book');
  expect(names).not.toContain('course-planning');
  expect(names).not.toContain('course-buying');
});

it('teaches safe reuse and both language reviews even when Skills is not deployed', () => {
  const guide = catalog({
    ...full,
    systems: { ...full.systems!, enabled: ['procedures'], supervised: ['procedures'] },
  }).find((item) => item.id === 'course-station-author');
  const content = guide?.steps.flat().join(' ');
  expect(content).toMatch(/exact match/i);
  expect(content).toMatch(/Spanish/);
  expect(content).toMatch(/Still to review/);
  expect(content).toMatch(/cover/i);
  expect(content).toMatch(/All approved languages/);
  expect(guide?.course?.check).toContain('CLIP-24');
});

it('does not infer any new course permissions from missing legacy flags', () => {
  const permissions = {
    assign_part_types: false,
    manage_part_types: false,
    manage_users: false,
    submit_suggestions: false,
  };
  expect(ids({ ...full, permissions })).not.toContain('course-buying');
  expect(ids({ ...full, permissions: { ...permissions, purchasing: true } })).not.toContain(
    'course-buying',
  );
  const stillEnabled = guideAccessFor(full);
  expect(visibleGuides([...stillEnabled]).some((g) => g.id === 'course-buying')).toBe(false);
});

it('requires purchase access wherever the example uses it, plus each separate order duty', () => {
  for (const key of [
    'purchasing',
    'prepare_purchases',
    'approve_purchases',
    'receive_purchases',
  ] as const) {
    const reduced = { ...full, permissions: { ...full.permissions, [key]: false } };
    expect(ids(reduced), key).not.toContain('course-buying');
    expect(ids(reduced).includes('course-planning')).toBe(key !== 'purchasing');
    expect(ids(reduced)).toContain('course-book');
    expect(ids({ ...reduced, role: 'Administrator' })).toContain('course-buying');
  }
  expect(ids()).toContain('course-book');
  expect(ids()).not.toContain('course-buying');
  expect(ids()).not.toContain('course-planning');
});
