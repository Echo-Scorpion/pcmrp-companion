import { expect, test } from '@playwright/test';
import { button, home, nav } from './guideMovie';
import { leanGuideHandler, attachPracticeDiagram, practiceSop } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';
import type {
  ProcedureResponse,
  SaveProcedure,
  SopReadPolicy,
} from '../../src/service/generated/types.gen';

test('Approval rules · preview the impact and apply the named signer before saving a new draft', async ({
  page,
}, info) => {
  const base = leanGuideHandler();
  const reviewer = { sid: 'S-1-5-21-1-2-3-2098', name: 'Sky Carter' };
  const route = {
    required: [reviewer.sid],
    rules: ['Gauge approval'],
    independent: true,
    unavailable: [],
  };
  let policy: SopReadPolicy = { groups: [], reader_print: true };
  let enabled = false;
  let withdrawn = false;
  const writes: string[] = [];
  const authors: SaveProcedure[] = [];
  const reviewNotes: string[] = [];
  await pilotFor(page, ['procedures']);
  await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
    const { expected_context, ...body } = JSON.parse(raw);
    const reply = (value: object) => ({
      status: 200,
      data: { contract: 'companion-v1', context: expected_context, ...value },
    });
    if (command) writes.push(path);
    if (path === '/lean/procedures')
      return reply({ ...(base(path, raw).data as object), manage_access: true });
    if (path === '/lean/sop-access')
      return reply({
        people: [],
        tags: ['Calibration'],
        folders: ['Inspection'],
        reviewers: [reviewer, { name: 'Robin Lane', sid: expected_context.actor_sid }],
        policy,
        revision: enabled ? '1' : '0',
        reason: null,
        changed_at: null,
        changed_by: null,
        preview: !body.proposed
          ? null
          : {
              digest: 'c'.repeat(64),
              examples: [],
              linked: 0,
              restricted: 0,
              pending_review: 2,
              outstanding: 0,
              unmatched: [],
            },
      });
    if (path === '/lean/sop-set-access') {
      policy = body.proposed;
      enabled = true;
      return reply({ outcome: 'sop_configured', revision: '1', reference: 'Procedures' });
    }
    if (path === '/lean/sop-reviewers')
      return reply({
        people: [reviewer],
        route: enabled && body.scope?.tags?.includes('Calibration') ? route : undefined,
      });
    if (path === '/lean/save-procedure') authors.push(body as SaveProcedure);
    if (path === '/lean/procedure' && body.procedure_id === practiceSop.procedure_id) {
      const detail = base(path, raw).data as ProcedureResponse;
      if (!detail.selected) return { status: 409, data: { error: 'lean_missing' } };
      if (withdrawn) {
        detail.latest.status = 'returned';
        detail.selected.status = 'returned';
      }
      return reply({ ...detail, approvers: [reviewer], approval_plan: route });
    }
    if (path === '/lean/review-procedure' && body.decision === 'withdraw') {
      withdrawn = true;
      reviewNotes.push(body.note);
      return reply({ outcome: 'returned', reference: body.procedure_id, revision: body.revision });
    }
    return base(path, raw, command);
  });
  await home(page);
  await nav(page, 'Procedures').click();
  const area = page.locator('.lean-area');
  await button(area, 'Access and approval').click();
  await button(area, 'Approval rules').click();
  await button(area, 'Add rule').click();
  await area.getByLabel('Rule name').fill('Gauge approval');
  await area.getByRole('checkbox', { name: 'Calibration' }).check();
  await area.getByRole('checkbox', { name: 'Sky Carter' }).check();
  await button(area, 'Review changes').click();
  await expect(area.getByText(/Drafts awaiting review.*2/)).toBeVisible();
  await expect(area.getByText('Required · Sky Carter')).toBeVisible();
  await area.getByLabel('Reason for this change').fill('Use the gauge owner.');
  await button(area, 'Save rules').click();
  await expect(area.getByText('Procedure rules saved.')).toBeVisible();
  expect(policy.routes?.[0]).toMatchObject({
    name: 'Gauge approval',
    required: [reviewer.sid],
    tags: ['Calibration'],
    independent: true,
  });
  await button(area, 'Back').click();
  await button(area, 'New procedure').click();
  await area.getByLabel('Procedure ID', { exact: true }).fill(practiceSop.procedure_id);
  await area.getByLabel('Title', { exact: true }).fill(practiceSop.title);
  await area.getByLabel('Station', { exact: true }).fill(practiceSop.station);
  await area.getByLabel('Tags (optional)').fill('Calibration');
  const step = area.getByRole('region', { name: 'Step 1', exact: true });
  await step.getByLabel('Step title').fill(practiceSop.step.title);
  await step.getByLabel('Warning (optional)').fill(practiceSop.step.warning);
  await step.getByLabel('Instruction', { exact: true }).fill('Read the gauge.');
  await step.getByLabel('Expected result').fill('12 mm');
  await attachPracticeDiagram(step.getByLabel('Photo', { exact: true }));
  await step.getByLabel('Image description').fill(practiceSop.alt);
  await step.getByLabel('Required check').selectOption('pass');
  await area.getByLabel('What changed?').fill('Gauge position on the fixture.');
  await expect(button(area, 'Save draft')).toBeDisabled();
  await button(area, 'Use required reviewers').click();
  await expect(area.getByText('Required reviewers · Sky Carter')).toBeVisible();
  await page.screenshot({ path: info.outputPath('named-reviewer.png') });
  await button(area, 'Save draft').click();
  await expect(area.getByText(/^Private draft revision\./)).toBeVisible();
  expect(authors[0].approvers).toEqual([reviewer.sid]);
  await expect(button(area, 'Approve revision')).toHaveCount(0);
  await area.getByText('Withdraw this draft', { exact: true }).click();
  await expect(button(area, 'Withdraw draft')).toBeDisabled();
  await area.getByLabel('Why are you withdrawing this draft?').fill('Replace the picture.');
  await button(area, 'Withdraw draft').click();
  await expect(area.getByText(/Draft withdrawn/)).toBeVisible();
  expect(reviewNotes).toEqual(['Replace the picture.']);
  expect(writes).toEqual([
    '/lean/sop-set-access',
    '/lean/save-procedure',
    '/lean/review-procedure',
  ]);
});
