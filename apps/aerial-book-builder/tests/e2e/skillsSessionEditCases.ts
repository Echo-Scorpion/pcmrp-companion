import { expect, test, type Page } from '@playwright/test';
import type {
  SkillsObservation,
  SkillsSession,
  SkillsSessionSave,
  SkillsSessionChange,
  SkillsObservedResult,
} from '../../src/service/generated/types.gen';
import { button, home, nav } from './guideMovie';
import { pilotFor } from './pilotFixture';

const today = '2026-12-25';
const id = 'S' + '2'.repeat(24);
const group = {
  group_id: 'DAY',
  name: 'Day shift',
  version: '1',
  members: ['E-18', 'E-19'],
  archived: false,
};
const people = ['Alex Example', 'Blake Example', 'Casey Example'].map((employee, index) => ({
  employee_id: 'E-' + (index + 18),
  employee,
  details: {
    clock_number: '00' + (index + 18),
    department: index === 2 ? 'Final inspection' : 'Assembly',
    tags: ['Day crew'],
  },
  has_photo: index === 2,
  station: 'Bay 4',
  shift: 'Day',
  account_sid: null,
  active_access: false,
  archived: false,
  version: '1',
}));
const gauge = { skill_id: 'GAUGE', skill: 'Measure clip' };
const card = { skill_id: 'CARD', skill: 'Find the job card' };

async function fixture(page: Page) {
  await pilotFor(page, ['skills']);
  const writes: SkillsSessionSave[] = [];
  const results: SkillsObservation[] = [];
  let change: SkillsSessionChange | undefined;
  const state = { writes, results, conflict: false };
  await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
    const { expected_context: context, ...query } = JSON.parse(raw);
    const ok = (fields: object) => ({
      status: 200,
      data: { contract: 'companion-v1', context, today, ...fields },
    });
    const stale = { status: 409, data: { error: 'stale_lean' } };
    const author = {
      recorded_at: today + 'T08:30:00Z',
      recorded_by: context.actor_sid,
      recorded_by_name: 'River',
    };
    if (path === '/lean/skills') return ok({ items: [], next_offset: null });
    if (path === '/lean/skills-roster') return ok({ people, accounts: [] });
    if (path === '/lean/skill-history') {
      expect(query).toEqual({ employee_id: 'E-18', skill_id: 'GAUGE', version: '2' });
      return ok({
        events: [
          {
            ...author,
            version: '2',
            target: { employee_id: 'E-18', employee: 'Alex Example', ...gauge },
            has_signatures: true,
            assessment: {
              evidence: 'Measured 13.2 mm between the faces.',
              kind: 'observed',
              trainer: 'River',
              level: 3,
              assessed_on: today,
              signatures: { trainer: { name: 'River' }, operator: { name: 'Alex Example' } },
            },
          },
        ],
        next_offset: null,
      });
    }
    if (path === '/lean/skills-file') {
      expect(query).toEqual({ employee_id: 'E-20', version: '1' });
      return ok({
        ...query,
        skill_id: null,
        photo: {
          mime: 'image/png',
          alt: 'Training portrait',
          data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        },
      });
    }
    if (path === '/lean/skills-sessions') {
      const detail = query.session_id === id;
      const selected: string[] = detail
        ? (query.members ?? change?.members ?? group.members)
        : group.members;
      const entries: SkillsObservedResult[] = [
        {
          employee_id: 'E-18',
          employee: 'Alex Example',
          skill_id: 'GAUGE',
          subject: gauge,
          level: 3,
          evidence: 'Measured 13.2 mm between the faces.',
          trainer: 'River',
          has_photo: false,
          version: '2',
          expires_on: null,
          ...author,
        },
      ];
      for (const row of results)
        entries.unshift({
          employee_id: row.employee_id,
          employee: 'Casey Example',
          skill_id: row.skill_id,
          subject: card,
          version: '2',
          trainer: 'River',
          level: row.assessment.level,
          evidence: row.assessment.evidence,
          expires_on: null,
          has_photo: false,
          ...author,
        });
      const session: SkillsSession = {
        session_id: id,
        group,
        planned_on: today,
        skill_id: 'GAUGE',
        assignments: [],
        change,
        observations: detail || !change ? entries : [],
        ...(detail
          ? {
              observation_count: entries.length,
              checked: entries
                .filter((r) => (change?.members ?? group.members).includes(r.employee_id))
                .map((r) => ({
                  employee_id: r.employee_id,
                  skill_id: r.skill_id!,
                  version: r.version,
                })),
            }
          : {}),
      };
      const targets = people
        .filter((p) => selected.includes(p.employee_id))
        .flatMap((p) =>
          [gauge, card].map((item) => {
            const prior = entries.find(
              (r) => r.employee_id === p.employee_id && r.skill_id === item.skill_id,
            );
            return {
              target: {
                ...item,
                employee_id: p.employee_id,
                employee: p.employee,
                station: p.station,
                shift: p.shift,
                level: 3,
              },
              version: prior?.version ?? '1',
              level: prior?.level ?? null,
              gaps: prior ? [] : ['unassessed'],
              assessed_on: prior ? today : null,
              current_revision: null,
              assessed_revision: null,
              reverify_since: null,
              expires_on: null,
            };
          }),
        );
      return ok({
        groups: [group],
        targets: query.group_id ? targets : [],
        sessions: query.group_id ? [session] : [],
        can_edit_sessions: true,
        history: detail && change ? [change] : [],
        next_offset: null,
      });
    }
    if (path === '/lean/skills-session' && command) {
      if (state.conflict || change || query.expected_version !== '0' || query.expected_count !== 1)
        return stale;
      writes.push(JSON.parse(raw));
      change = {
        group: query.group,
        members: query.members,
        subjects: query.subjects,
        reason: query.reason,
        version: '1',
        ...author,
      };
      return ok({ outcome: 'saved', reference: id, revision: '1' });
    }
    if (path === '/lean/skills-observation' && command) {
      if (
        !change ||
        query.session_id !== id ||
        query.session_version !== '1' ||
        query.employee_id !== 'E-20' ||
        query.skill_id !== 'CARD' ||
        results.length
      )
        return stale;
      results.push(JSON.parse(raw));
      return ok({ outcome: 'assessed', reference: 'E-20/CARD', revision: '2' });
    }
    throw Error('Unexpected session call ' + path);
  });
  await home(page);
  await nav(page, 'Skills').click();
  const area = page.locator('.lean-area');
  await button(area, 'Groups & sessions').click();
  await area.getByLabel('Training group').selectOption('DAY');
  await area.locator('summary').filter({ hasText: '1 of 2 recorded' }).click();
  await button(area, 'Review session').click();
  await expect(area.getByText('Measured 13.2 mm between the faces.')).toBeVisible();
  await button(area, 'Edit session').click();
  return { area, state };
}

test('Skills sessions · correct attendance and activities before a separate observation @skills-walkthrough', async ({
  page,
}) => {
  const { area, state } = await fixture(page);
  await area.getByRole('checkbox', { name: /Alex Example/ }).uncheck();
  await area.getByLabel('Search for an attendee').fill('0020 Inspection');
  await expect(area.getByRole('checkbox', { name: /Blake Example/ })).toHaveCount(0);
  await expect(area.getByRole('checkbox', { name: /Casey Example/ })).toHaveAccessibleName(
    /Clock 0020/,
  );
  await area.getByRole('checkbox', { name: /Casey Example/ }).check();
  await button(area, 'Review training items').click();
  await area.getByRole('checkbox', { name: /Find the job card/ }).check();
  const save = button(area, 'Save session changes');
  await expect(save).toBeDisabled();
  await expect(area.getByText('Removed attendees')).toBeVisible();
  await expect(area.getByText('Added activities')).toBeVisible();
  await area
    .getByLabel('Reason for editing the session')
    .fill('Correct the bench roster and include job card practice.');
  state.conflict = true;
  await save.click();
  await expect(area.getByText(/Someone changed this record/)).toBeVisible();
  expect(state.writes).toHaveLength(0);
  state.conflict = false;
  await save.click();
  await expect(area.getByText('Session updated')).toBeVisible();
  await expect(area.getByText('Earlier evidence')).toBeVisible();
  await expect(area.getByText('Measured 13.2 mm between the faces.')).toBeVisible();
  await button(area, 'Check signatures').click();
  await expect(area.getByText('Signed · Alex Example', { exact: true })).toBeVisible();
  await button(area, 'Hide evidence').click();
  await expect(area.getByText('Signed · Alex Example', { exact: true })).toHaveCount(0);
  expect(state.writes).toHaveLength(1);
  expect(state.writes[0]).toMatchObject({
    session_id: id,
    expected_count: 1,
    expected_version: '0',
    members: ['E-19', 'E-20'],
    subjects: [gauge, card],
  });
  expect(state.writes[0]).not.toHaveProperty('assessment');
  expect(state.results).toHaveLength(0);
  await button(area, 'Observe CARD').click();
  await expect(area.getByRole('button', { name: /Alex Example/ })).toHaveCount(0);
  await area.getByLabel('Search for an attendee').fill('0020');
  await expect(area.getByRole('button', { name: /Blake Example/ })).toHaveCount(0);
  await button(area, 'Casey Example · E-20 · Record observation').click();
  await expect(area).toContainText('Clock 0020 · Final inspection');
  await button(area, 'View photo of Casey Example · E-20').click();
  await expect(area.getByRole('img', { name: 'Training portrait' })).toBeVisible();
  await area.getByLabel('Observed level').selectOption('3');
  await area.getByLabel('Assessor name').fill('River');
  await area
    .getByLabel('What did Casey Example demonstrate?')
    .fill('Matched instructions to the blue card.');
  await area.getByRole('checkbox', { name: /I observed/ }).check();
  await button(area, 'Record result for Casey Example').click();
  await expect(button(area, 'Casey Example · E-20 · Recorded')).toBeDisabled();
  await expect(area.getByRole('img', { name: 'Training portrait' })).toHaveCount(0);
  await button(area, 'Close session view').click();
  await expect(area.getByText('Matched instructions to the blue card.')).toBeVisible();
  await expect(area.getByText('Measured 13.2 mm between the faces.')).toBeVisible();
  expect(state.results[0]).toMatchObject({
    session_id: id,
    session_version: '1',
    employee_id: 'E-20',
    skill_id: 'CARD',
    assessment: { level: 3 },
  });
  await button(area, 'Back to group').click();
  await expect(
    area.getByText('Correct the bench roster and include job card practice.'),
  ).toBeVisible();
  await expect(area.getByText('Alex Example · E-18, Blake Example · E-19')).toBeVisible();
});
