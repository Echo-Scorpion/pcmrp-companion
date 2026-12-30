import { expect, test } from '@playwright/test';
import type {
  ProcedureResponse,
  SaveProcedure,
  SopAccessChange,
  SopReadPolicy,
} from '../../src/service/generated/types.gen';
import { button, home, nav } from './guideMovie';
import { attachPracticeDiagram, leanGuideHandler, practiceSop } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';

const reviewers = [
  { sid: 'S-1-5-21-1-2-3-2097', name: 'Sky Carter' },
  { sid: 'S-1-5-21-1-2-3-2098', name: 'Robin West' },
];
const pool = { name: 'Gauge inspection', members: reviewers.map((person) => person.sid) };
const route = {
  independent: true,
  required: [],
  unavailable: [],
  hold_unassigned: true,
  rules: [pool.name],
  pools: [pool],
  candidates: pool.members,
};
const digest = 'a'.repeat(64);

test('Procedure options · configure alternate reviewers, require a tag and save the checked group @unattended', async ({
  page,
}, info) => {
  const base = leanGuideHandler();
  let policy: SopReadPolicy = {};
  const changes: SopAccessChange[] = [];
  const drafts: SaveProcedure[] = [];
  const writes: string[] = [];
  await pilotFor(page, ['procedures']);
  await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
    const body = JSON.parse(raw);
    const reply = (value: object) => ({
      status: 200,
      data: { contract: 'companion-v1', context: body.expected_context, ...value },
    });
    if (command) writes.push(path);
    if (path === '/lean/procedures')
      return reply({ ...(base(path, raw).data as object), manage_access: true });
    if (path === '/lean/sop-access')
      return reply({
        people: [],
        reviewers,
        policy,
        tags: ['Calibration'],
        folders: [],
        revision: String(changes.length),
        reason: null,
        changed_at: null,
        changed_by: null,
        preview: body.proposed
          ? {
              restricted: 0,
              linked: 0,
              outstanding: 0,
              digest: 'b'.repeat(64),
              approval_changed: true,
              pending_review: 1,
              examples: [],
              unmatched: [],
            }
          : null,
      });
    if (path === '/lean/sop-set-access') {
      changes.push(body);
      policy = body.proposed;
      return reply({ outcome: 'sop_configured', reference: 'Procedures', revision: '1' });
    }
    if (path === '/lean/sop-reviewers')
      return reply({
        people: reviewers,
        route: !body.scope
          ? null
          : body.scope.tags.includes('Calibration')
            ? { ...route, pool_preview: digest }
            : {
                rules: [],
                required: [],
                independent: false,
                unavailable: [],
                hold_unassigned: true,
                missing_tag: !body.scope.tags.length,
              },
      });
    if (path === '/lean/save-procedure') drafts.push(body);
    if (
      path === '/lean/procedure' &&
      body.procedure_id === practiceSop.procedure_id &&
      drafts.length
    )
      return reply({
        ...(base(path, raw).data as object),
        approvers: reviewers,
        review_pool: true,
        approval_plan: route,
      });
    return base(path, raw, command);
  });
  await home(page);
  await nav(page, 'Procedures').click();
  const area = page.locator('.lean-area');
  await button(area, 'Access and approval').click();
  await button(area, 'Approval rules').click();
  await area.getByLabel('Require at least one tag on every draft').check();
  await area.getByLabel('Hold drafts without named reviewers').check();
  await button(area, 'Add rule').click();
  await area.getByLabel('Rule name').fill(pool.name);
  await area.getByLabel('Who must sign this rule?').selectOption('any');
  await area.getByRole('checkbox', { name: 'Calibration' }).check();
  for (const person of reviewers) await area.getByRole('checkbox', { name: person.name }).check();
  await button(area, 'Review changes').click();
  await expect(area.getByText('Any one · Sky Carter, Robin West')).toBeVisible();
  await area
    .getByLabel('Reason for this change')
    .fill('Give the second shift a qualified cover reviewer.');
  await expect(button(area, 'Save rules')).toBeDisabled();
  await area.getByLabel(/I checked who can approve/).check();
  await button(area, 'Save rules').click();
  await expect(area.getByText('Procedure rules saved.')).toBeVisible();
  expect(changes[0]).toMatchObject({
    reviewed_approval: true,
    proposed: {
      require_tags: true,
      hold_unassigned: true,
      routes: [{ mode: 'any', required: pool.members, independent: true }],
    },
  });
  await button(area, 'Back').click();
  await button(area, 'New procedure').click();
  await area.getByLabel('Procedure ID', { exact: true }).fill(practiceSop.procedure_id);
  await area.getByLabel('Title', { exact: true }).fill(practiceSop.title);
  await area.getByLabel('Station', { exact: true }).fill(practiceSop.station);
  await expect(area.getByText(/Add at least one tag before saving/)).toBeVisible();
  await expect(button(area, 'Save draft')).toBeDisabled();
  await area.getByLabel('Tags (required)').fill('Other');
  await expect(area.getByText(/Saving without reviewers puts this draft on hold/)).toBeVisible();
  await area.getByLabel('Tags (separate with commas)').fill('Calibration');
  const step = area.getByRole('region', { name: 'Step 1', exact: true });
  await step.getByLabel('Step title').fill(practiceSop.step.title);
  await step.getByLabel('Warning (optional)').fill(practiceSop.step.warning);
  await step.getByLabel('Instruction', { exact: true }).fill(practiceSop.step.instruction);
  await step.getByLabel('Expected result').fill(practiceSop.step.expected);
  await attachPracticeDiagram(step.getByLabel('Photo', { exact: true }));
  await step.getByLabel('Image description').fill(practiceSop.alt);
  await step.getByLabel('Required check').selectOption('pass');
  await area.getByLabel('What changed?').fill(practiceSop.revision_note);
  await expect(
    area.getByText(/Saving sends this draft for review to Sky Carter, Robin West/),
  ).toBeVisible();
  await button(area, 'Save draft').click();
  await expect(area.getByText(/^Private draft revision/)).toBeVisible();
  await expect(area.getByText('Sky Carter · Can sign now')).toBeVisible();
  await expect(area.getByText('Robin West · Can sign now')).toBeVisible();
  await expect(button(area, 'Approve revision')).toHaveCount(0);
  expect(drafts[0].pool_preview).toBe(digest);
  expect(drafts[0].approvers).toBeUndefined();
  expect(writes).toEqual(['/lean/sop-set-access', '/lean/save-procedure']);
  await area.getByText('Alternate reviewers', { exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('alternate-reviewers.png') });
});

test('Procedure options · find my returned note and send another draft back with a reason @unattended', async ({
  page,
}) => {
  const base = leanGuideHandler();
  const mine = 'Show the correct gap with the clamp open.';
  const note = 'Identify the two inspection points on the sketch.';
  const writes: string[] = [];
  const reports: string[] = [];
  let returned = false;
  await pilotFor(page, ['procedures']);
  await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
    const body = JSON.parse(raw);
    const reply = (value: object) => ({
      status: 200,
      data: { contract: 'companion-v1', context: body.expected_context, ...value },
    });
    if (command) writes.push(path);
    const actor = { sid: body.expected_context.actor_sid, name: 'Alex Reid' };
    if (path === '/lean/procedures') {
      reports.push(body.show);
      const current = (base(path, raw).data as { items: ProcedureResponse['selected'][] }).items[0];
      const item =
        body.show === 'mine'
          ? { ...current, status: 'draft', revision: '4', approvals: 0 }
          : {
              ...current,
              procedure_id: 'INS-55',
              title: 'Adjust the fixture',
              status: 'returned',
              return_note: mine,
              approvals: 0,
            };
      return reply({ items: [item], returned_to_me: 1, awaiting_me: 1, next_offset: null });
    }
    if (path === '/lean/procedure') {
      const detail = base(path, raw).data as ProcedureResponse;
      const selected = {
        ...detail.selected,
        revision: '4',
        status: returned ? 'returned' : 'draft',
        approvals: 0,
      };
      const members = [actor.sid, reviewers[0].sid];
      return reply({
        ...detail,
        selected,
        latest: selected,
        history: [selected, detail.current],
        review_pool: true,
        approvers: [actor, reviewers[0]],
        approval_plan: returned
          ? null
          : { ...route, pools: [{ ...pool, members }], candidates: members },
        reviews: returned
          ? [
              {
                decision: 'returned',
                reviewer: actor.sid,
                reviewer_name: actor.name,
                reviewed_at: '2026-12-24T16:00:00Z',
                note,
              },
            ]
          : [],
      });
    }
    if (
      path === '/lean/review-procedure' &&
      body.decision === 'return' &&
      body.note === note &&
      body.revision === '4'
    ) {
      returned = true;
      return reply({ outcome: 'returned', reference: 'INS-10', revision: '4' });
    }
    return base(path, raw, command);
  });
  await home(page);
  await nav(page, 'Procedures').click();
  const area = page.locator('.lean-area');
  await button(area, 'Returned to me (1)').click();
  await expect(area.getByRole('combobox', { name: 'Show', exact: true })).toHaveValue(
    'returned_to_me',
  );
  await expect(area.getByText('Requested changes · ' + mine)).toBeVisible();
  await expect(button(area, 'Approvals')).toHaveText('Approvals (1)');
  await button(area, 'Approvals').click();
  await button(area, 'Verify clip spacing').click();
  await expect(button(area, 'Return for changes')).toBeDisabled();
  await area.getByLabel('Review note', { exact: true }).fill(note);
  await expect(button(area, 'Approve revision')).toBeDisabled();
  await button(area, 'Return for changes').click();
  await expect(area.getByText(/Returned for revision/)).toBeVisible();
  await expect(area.getByText(note, { exact: true })).toBeVisible();
  expect(reports).toEqual(expect.arrayContaining(['mine', 'returned_to_me']));
  expect(writes).toEqual(['/lean/review-procedure']);
});
