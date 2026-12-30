import { expect, test, type Page } from '@playwright/test';
import type { ProcedureResponse, TaskAlertChange } from '../../src/service/generated/types.gen';
import { button, home, nav } from './guideMovie';
import { operator, supervisor, taskEmployee, taskFixture } from './taskGuideFixture';

const topicMessage =
  'You have reminders in Companion. Sign in and check Private alerts in Procedures or Training reminders in Skills. Check holds before starting work.';
async function preview(page: Page, team: boolean, mode?: 'approvals' | 'training' | 'feedback') {
  const base = taskFixture();
  const writes: unknown[] = [];
  const reads: unknown[] = [];
  let scope: TaskAlertChange['scope'] = 'off';
  let topics: TaskAlertChange['topics'] = [];
  let trainingLink = 'a'.repeat(64);
  let revision = 0;
  let resolved = false;
  let otherReports = 20;
  const feedbackCount = () => otherReports + (resolved ? 0 : 1);
  let authorFeedback = false;
  const training = mode === 'training';
  if (training) {
    await page.addInitScript(
      ({ worker, lead }) => {
        window.__serviceContext = { actor_sid: worker };
        window.__pilotSettings = {
          revision: '1',
          settings: [
            {
              system: 'skills',
              mode: 'pilot',
              revision: '1',
              members: [worker, lead],
              supervisors: [lead],
              changed_by: lead,
              changed_at: '2026-12-20T11:00:00Z',
            },
          ],
        };
      },
      { worker: operator.sid, lead: supervisor.sid },
    );
  } else await taskEmployee(page, team ? supervisor : operator);
  if (!team)
    await page.addInitScript(() => {
      document.addEventListener(
        'readystatechange',
        () => {
          window.__inventoryScenario.role = 'Operator';
          window.__inventoryScenario.permissions = {
            assign_part_types: false,
            manage_part_types: false,
            manage_users: false,
            submit_suggestions: false,
            purchasing: false,
          };
        },
        { once: true },
      );
    });
  await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
    const { expected_context, ...body } = JSON.parse(raw);
    const reply = (data: object) => ({
      status: 200,
      data: { contract: 'companion-v1', context: expected_context, ...data },
    });
    if (command) writes.push({ path, body });
    if (mode === 'feedback') {
      if (path === '/lean/procedures')
        return reply({
          items: [],
          next_offset: null,
          ...(body.show === 'issues' ? {} : { feedback_for_me: feedbackCount() }),
        });
      if (path === '/lean/procedure-log') {
        reads.push(body);
        const entry = {
          procedure_id: 'INS-10',
          procedure_title: 'Check the inside edge',
          revision: '1',
          record_id: 'R-21',
          actor: operator.sid,
          actor_name: operator.name,
          action: 'feedback',
          recorded_at: '2026-12-24T16:10:00Z',
          language: 'en',
          step: 1,
          note: 'Mark the edge in the photo.',
          answers: [],
          failed: [],
          resolution: null,
          resolved_by: null,
          resolved_at: null,
        };
        const entries = Array.from({ length: otherReports }, (_, i) => ({
          ...entry,
          record_id: 'R-' + (i + 1),
          note: 'Check the label on fixture ' + (i + 1) + '.',
        }));
        if (!resolved) entries.push(entry);
        const end = body.offset + 20;
        return reply({
          entries: entries.slice(body.offset, end),
          next_offset: entries.length > end ? end : null,
        });
      }
      if (path === '/lean/procedure') {
        reads.push(body);
        const original = base.handle(path, raw, command);
        if (original?.status !== 200) throw new Error('Expected the approved instruction fixture');
        const detail = original.data as unknown as ProcedureResponse;
        if (body.revision !== '1') return original;
        const title = 'Check the inside edge';
        return reply({
          ...detail,
          selected: { ...detail.selected, revision: '1', title },
          content: { ...detail.content, title },
          author: supervisor.sid,
          author_name: supervisor.name,
        });
      }
      if (path === '/lean/resolve-record' && command) {
        resolved = true;
        return reply({ outcome: 'resolved', reference: 'R-21', revision: '1' });
      }
    }
    if (training && path === '/lean/skills-mine')
      return reply({ linked: true, today: '2026-12-25', assignments: [], targets: [] });
    if (path === '/lean/task-alerts') {
      reads.push(body);
      if (training && (body.training_only !== true || body.preview !== undefined))
        return { status: 403, data: { error: 'forbidden' } };
      const selected = body.preview ?? (scope === 'off' ? 'mine' : scope);
      if (selected === 'team' && !team) return { status: 403, data: { error: 'forbidden' } };
      return reply({
        revision: String(revision),
        scope,
        preview: selected,
        relay_bound: false,
        missed: training ? 0 : 2,
        held: selected === 'team' ? 1 : 0,
        first_on: training ? null : '2026-12-24',
        last_on: training ? null : '2026-12-24',
        checked_at: '2026-12-25T00:10:00Z',
        last_accepted_at: null,
        message:
          'Procedure checks need review. Sign in to Companion and open Track tasks. Check holds before starting work.',
        ...(mode
          ? {
              topics,
              topic_message: topicMessage,
              ...(training ? { training_only: true, training_link: trainingLink } : {}),
              ...(mode === 'feedback'
                ? { author_feedback: { count: feedbackCount(), enabled: authorFeedback } }
                : {}),
              available_topics: training
                ? [
                    { topic: 'training_due', count: 2 },
                    { topic: 'training_expired', count: 1 },
                  ]
                : [
                    { topic: 'approvals', count: 1 },
                    { topic: 'returns', count: 0 },
                    { topic: 'reviews', count: 3 },
                  ],
            }
          : {}),
      });
    }
    if (path === '/lean/task-set-alerts' && command) {
      if (body.expected_revision !== String(revision))
        return { status: 409, data: { error: 'stale_lean' } };
      scope = body.scope;
      topics = body.topics ?? [];
      authorFeedback = body.author_feedback ?? authorFeedback;
      revision++;
      return reply({
        outcome: 'sop_configured',
        reference: 'Task alerts',
        revision: String(revision),
      });
    }
    return base.handle(path, raw, command);
  });
  await home(page);
  await nav(page, training ? 'Skills' : 'Procedures').click();
  const area = page.locator('.lean-area');
  if (!training) await button(area, 'Track tasks').click();
  const title = training ? 'Training reminders' : 'Private alerts';
  await button(area, title).click();
  const panel = area.getByRole('region', { name: title, exact: true });
  const select = panel.getByLabel('Alert me about');
  if (!training) await expect(select).toHaveValue('off');
  return {
    area,
    panel,
    select,
    writes,
    reads,
    closeOtherReports: () => {
      otherReports = 0;
    },
    relink: () => {
      trainingLink = 'b'.repeat(64);
      topics = [];
    },
    change: () => {
      revision++;
    },
  };
}

test('Track tasks · private alerts preview team holds and opt in or out without sending @unattended', async ({
  page,
}) => {
  const { area, panel, select, writes } = await preview(page, true);
  await expect(panel).toContainText('an approved relay and a verified work address');
  await expect(panel).toContainText('Station dates Dec 24, 2026');
  await select.focus();
  await select.selectOption('team');
  await expect(panel).toContainText('2 missed · 1 on hold');
  await expect(select).toBeFocused();
  await expect(panel).not.toContainText('INS-10');
  await expect(panel).not.toContainText('Jules');
  await expect(panel.getByRole('textbox')).toHaveCount(0);
  await button(panel, 'Refresh preview').click();
  const save = button(panel, 'Save alert preference');
  await expect(save).toBeDisabled();
  expect(writes).toEqual([]);
  await panel.getByRole('checkbox', { name: /I want private alerts/ }).check();
  await save.click();
  await expect(panel).toContainText('Saved choice · Team missed checks and holds');
  await select.selectOption('off');
  await expect(panel).not.toContainText('2 missed · 1 on hold');
  await button(panel, 'Turn alerts off').click();
  await expect(panel).toContainText('Private alerts turned off.');
  await expect(select).toHaveValue('off');
  await button(area, 'Back').click();
  await expect(area.getByRole('region', { name: 'Task board' })).toBeVisible();
  expect(writes).toEqual([
    { path: '/lean/task-set-alerts', body: { scope: 'team', expected_revision: '0' } },
    { path: '/lean/task-set-alerts', body: { scope: 'off', expected_revision: '1' } },
  ]);
});

test('Track tasks · private alerts prevent stale opt-in and hide team choices from a reader @unattended', async ({
  page,
}) => {
  const { panel, select, writes, reads, change } = await preview(page, false);
  await expect(select.locator('option[value="team"]')).toHaveCount(0);
  await select.selectOption('mine');
  await panel.getByRole('checkbox', { name: /I want private alerts/ }).check();
  change();
  await button(panel, 'Save alert preference').click();
  await expect(panel).toContainText('Alert settings changed.');
  await button(panel, 'Refresh preview').click();
  await expect(button(panel, 'Save alert preference')).toBeDisabled();
  expect(writes).toEqual([]);
  expect(reads).not.toContainEqual({ preview: 'team' });
});

test('Private reminders · approve, return and review choices stay separate from team task alerts @unattended', async ({
  page,
}) => {
  const { panel, select, writes } = await preview(page, true, 'approvals');
  const check = (name: RegExp) => panel.getByRole('checkbox', { name });
  await check(/Approvals waiting for me · 1/).check();
  await check(/Drafts returned to me · 0/).check();
  await check(/My procedures due for review · 3/).check();
  await expect(panel).toContainText(topicMessage);
  await expect(panel).not.toContainText('Station dates');
  await expect(select).toHaveValue('off');
  const save = button(panel, 'Save alert preference');
  await expect(save).toBeDisabled();
  await check(/I want private alerts/).check();
  await select.selectOption('team');
  await expect(check(/Approvals waiting for me/)).toBeChecked();
  await expect(check(/I want private alerts/)).not.toBeChecked();
  await check(/I want private alerts/).check();
  await save.click();
  await expect(panel).toContainText('Private alert preference saved.');
  await expect(check(/My procedures due for review/)).toBeChecked();
  await expect(select).toHaveValue('team');
  expect(writes).toEqual([
    {
      path: '/lean/task-set-alerts',
      body: { scope: 'team', topics: ['approvals', 'returns', 'reviews'], expected_revision: '0' },
    },
  ]);
});

test('Private reminders · author follows open feedback to the printed revision and resolves it @unattended', async ({
  page,
}) => {
  const { panel, area, reads, writes, closeOtherReports } = await preview(page, true, 'feedback');
  const choice = panel.getByRole('checkbox', { name: /Feedback on approved revisions I wrote/ });
  await expect(choice).not.toBeChecked();
  await expect(panel).not.toContainText('Mark the edge');
  await choice.check();
  await expect(button(panel, 'Review feedback')).toHaveCount(0);
  await panel.getByRole('checkbox', { name: /I want private alerts/ }).check();
  await button(panel, 'Save alert preference').click();
  await expect(panel).toContainText('Private alert preference saved.');
  await button(panel, 'Review feedback').click();
  await expect(area).toContainText('Check the label on fixture 1.');
  await button(area, 'Next').click();
  await expect(area).toContainText('Mark the edge in the photo.');
  expect(reads).toContainEqual({ show: 'feedback_for_me', open_only: true, offset: 0 });
  expect(reads).toContainEqual({ show: 'feedback_for_me', open_only: true, offset: 20 });
  await button(area, 'Open original instruction').click();
  await expect(area).toContainText('INS-10 · Revision 1 · approved');
  await expect(area).toContainText('Revision 3 is current at the station.');
  expect(reads).toContainEqual(expect.objectContaining({ procedure_id: 'INS-10', revision: '1' }));
  await button(area, 'View current revision').click();
  await expect(area).toContainText('INS-10 · Revision 3 · approved');
  await button(area, 'Back').click();
  await expect(area).toContainText('Mark the edge in the photo.');
  await expect(area).toContainText('Page 2');
  expect(reads.at(-1)).toEqual({ show: 'feedback_for_me', open_only: true, offset: 20 });
  await expect(button(area, 'Resolve feedback')).toBeVisible();
  await button(area, 'Back').click();
  await expect(choice).toBeChecked();
  await button(area, 'Back').click();
  await expect(area.getByRole('region', { name: 'Task board' })).toBeVisible();
  await button(area, 'Back').click();
  await expect(button(area, 'Review feedback (21)')).toBeVisible();
  const show = area.getByRole('combobox', { name: 'Show', exact: true });
  await show.selectOption('issues');
  await expect(area).toContainText('No matching procedures.');
  await button(area, 'Review feedback').click();
  await expect(area).toContainText('Check the label on fixture 1.');
  await button(area, 'Next').click();
  await expect(area).toContainText('Mark the edge in the photo.');
  await area.getByLabel('Resolution', { exact: true }).fill('Added a photo.');
  await button(area, 'Resolve feedback').click();
  await expect(area).toContainText('Check the label on fixture 1.');
  await expect(area).not.toContainText('Mark the edge in the photo.');
  expect(reads.at(-1)).toEqual({ show: 'feedback_for_me', open_only: true, offset: 0 });
  await button(area, 'Back').click();
  await expect(show).toHaveValue('issues');
  await expect(area).toContainText('No matching procedures.');
  await expect(button(area, 'Review feedback')).toBeVisible();
  await show.selectOption('all');
  await expect(button(area, 'Review feedback (20)')).toBeVisible();
  closeOtherReports();
  await button(area, 'Review feedback (20)').click();
  await expect(area).toContainText('No feedback is awaiting review here.');
  await button(area, 'Back').click();
  await expect(button(area, 'Track tasks')).toBeVisible();
  await expect(button(area, 'Review feedback (0)')).toBeVisible();
  expect(writes).toEqual([
    {
      path: '/lean/task-set-alerts',
      body: { scope: 'off', topics: [], author_feedback: true, expected_revision: '0' },
    },
    {
      path: '/lean/resolve-record',
      body: {
        procedure_id: 'INS-10',
        revision: '1',
        record_id: 'R-21',
        resolution: 'Added a photo.',
      },
    },
  ]);
});

test('Private reminders · Skills learner checks the current link, signs up and stops without Procedures access @unattended', async ({
  page,
}) => {
  const { panel, area, reads, writes, relink } = await preview(page, false, 'training');
  const due = panel.getByRole('checkbox', { name: /Training due or expiring within 7 days · 2/ });
  const expired = panel.getByRole('checkbox', { name: /Expired qualifications · 1/ });
  const agree = panel.getByRole('checkbox', { name: /I want private alerts/ });
  await expect(due).not.toBeChecked();
  await expect(panel.getByRole('combobox')).toHaveCount(0);
  await expect(panel).not.toContainText('Approvals waiting for me');
  await expect(panel).not.toContainText('a'.repeat(64));
  await due.check();
  await agree.check();
  relink();
  await button(panel, 'Save alert preference').click();
  await expect(panel).toContainText('Alert settings changed.');
  expect(writes).toEqual([]);
  await button(panel, 'Refresh preview').click();
  await expect(due).not.toBeChecked();
  await expired.check();
  await agree.check();
  await button(panel, 'Save alert preference').click();
  await expect(panel).toContainText('Private alert preference saved.');
  await expect(expired).toBeChecked();
  await expired.uncheck();
  await button(panel, 'Turn training reminders off').click();
  await expect(panel).toContainText('Training reminders turned off.');
  await expect(expired).not.toBeChecked();
  await button(area, 'Back').click();
  await expect(area.getByRole('heading', { name: 'My training', exact: true })).toBeVisible();
  expect(writes).toEqual([
    {
      path: '/lean/task-set-alerts',
      body: {
        scope: 'off',
        training_only: true,
        training_link: 'b'.repeat(64),
        topics: ['training_expired'],
        expected_revision: '0',
      },
    },
    {
      path: '/lean/task-set-alerts',
      body: { scope: 'off', training_only: true, topics: [], expected_revision: '1' },
    },
  ]);
  for (const query of reads) expect(query).toEqual({ training_only: true });
});
