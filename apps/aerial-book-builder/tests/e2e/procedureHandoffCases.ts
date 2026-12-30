import { expect, test } from '@playwright/test';
import { button, home, nav } from './guideMovie';
import { leanGuideHandler, attachPracticeDiagram, practiceSop } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';
import type { ProcedureResponse, SaveProcedure } from '../../src/service/generated/types.gen';

const colleague = { name: 'Sky Carter', sid: 'S-1-5-21-1-2-3-2098' };
const inspector = { name: 'Jordan Lane', sid: 'S-1-5-21-1-2-3-2099' };
const note = 'Check the Spanish warning against the new photo.';
test('Share a draft · choose colleagues and a review order, then locate the saved handover @unattended', async ({
  page,
}, info) => {
  const base = leanGuideHandler();
  const writes: SaveProcedure[] = [];
  await pilotFor(page, ['procedures']);
  await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
    const body = JSON.parse(raw);
    const reply = (data: object) => ({
      status: 200,
      data: { contract: 'companion-v1', context: body.expected_context, ...data },
    });
    if (path === '/lean/sop-reviewers') return reply({ people: [inspector, colleague] });
    if (path === '/lean/save-procedure') writes.push(body);
    if (
      path === '/lean/procedure' &&
      body.procedure_id === practiceSop.procedure_id &&
      writes.length
    ) {
      const detail = base(path, raw).data as ProcedureResponse;
      return reply({
        ...detail,
        history: [{ ...detail.selected, writer: 'Robin Lane' }],
        approvers: [inspector, colleague],
        handoff: { contributors: [colleague], ordered: true, note, unavailable: [] },
      });
    }
    return base(path, raw, command);
  });
  await home(page);
  await nav(page, 'Procedures').click();
  const area = page.locator('.lean-area');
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
  await area.getByLabel('What changed?').fill('Added the photo of the clamp.');
  await area.getByLabel('Required supervisor reviews').selectOption('2');
  await area.getByLabel('Choose who must sign').check();
  await area.getByLabel('Reviewer 1').selectOption(inspector.sid);
  await area.getByLabel('Reviewer 2').selectOption(colleague.sid);
  await area.getByLabel('Review in order').check();
  await area.getByLabel('Share a draft').check();
  await button(area, 'Save draft').click();
  await expect(area.getByText(/Choose an available Procedures/)).toBeVisible();
  expect(writes).toHaveLength(0);
  await area
    .getByRole('combobox', { name: 'Colleague 1', exact: true })
    .selectOption(colleague.sid);
  await button(area, 'Add another colleague').click();
  await expect(
    area
      .getByRole('combobox', { name: 'Colleague 2', exact: true })
      .locator('option')
      .filter({ hasText: colleague.name }),
  ).toHaveCount(0);
  await button(area, 'Remove colleague 2').click();
  await area.getByLabel('Handover note').fill(note);
  await page.screenshot({ path: info.outputPath('sharing-controls.png') });
  await button(area, 'Save draft').click();
  await expect(area.getByText(note, { exact: true })).toBeVisible();
  await expect(area.getByText('Waiting for Jordan Lane to review this revision.')).toBeVisible();
  await expect(button(area, 'Sign first review')).toHaveCount(0);
  await area.getByText('Revision history and comparison', { exact: true }).click();
  await expect(area.getByText(/Saved by Robin Lane/)).toBeVisible();
  expect(writes).toHaveLength(1);
  expect(writes[0].handoff).toEqual({ contributors: [colleague.sid], note, ordered: true });
  expect(writes[0].approvers).toEqual([inspector.sid, colleague.sid]);
  expect(writes[0].content).not.toHaveProperty('handoff');
  await button(area, 'Create revision').click();
  await button(area, 'Go to approval').click();
  await expect(area.getByLabel('Handover note')).toHaveValue(note);
  await expect(area.getByLabel('Review in order')).toBeChecked();
});

test('Share a draft · a colleague opens the latest draft from Shared with me and waits their turn @unattended', async ({
  page,
}, info) => {
  const base = leanGuideHandler();
  const requests: string[] = [];
  const writes: string[] = [];
  await pilotFor(page, ['procedures']);
  await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
    if (command) writes.push(path);
    const body = JSON.parse(raw);
    const reply = (data: object) => ({
      status: 200,
      data: { contract: 'companion-v1', context: body.expected_context, ...data },
    });
    const actor = { sid: body.expected_context.actor_sid, name: 'Robin Lane' };
    if (path === '/lean/procedures') {
      requests.push(body.show);
      const result = base(path, raw).data as { items: ProcedureResponse['selected'][] };
      return reply({
        items:
          body.show === 'contributing'
            ? [{ ...result.items[0], status: 'draft', approvals: 0, signoffs: 2, revision: '4' }]
            : [],
        next_offset: null,
      });
    }
    if (path === '/lean/procedure') {
      const detail = base(path, raw).data as ProcedureResponse;
      const selected = {
        ...detail.selected,
        revision: '4',
        status: 'draft',
        approvals: 0,
        signoffs: 2,
      };
      return reply({
        ...detail,
        selected,
        latest: selected,
        history: [selected, detail.current],
        approvers: [inspector, actor],
        handoff: { contributors: [actor], ordered: true, note, unavailable: [] },
      });
    }
    return base(path, raw, command);
  });
  await home(page);
  await nav(page, 'Procedures').click();
  const area = page.locator('.lean-area');
  await area
    .getByRole('combobox', { name: 'Show', exact: true })
    .selectOption({ label: 'Shared with me' });
  await button(area, 'Verify clip spacing').click();
  await expect(area.getByText('Shared with you', { exact: true })).toBeVisible();
  await expect(area.getByText(note, { exact: true })).toBeVisible();
  const wait = area.getByText('Waiting for Jordan Lane to review this revision.');
  await expect(wait).toBeVisible();
  await wait.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('review-order.png') });
  await expect(button(area, 'Sign first review')).toHaveCount(0);
  await expect(button(area, 'Return for changes')).toHaveCount(0);
  expect(writes).toEqual([]);
  expect(requests).toContain('contributing');
});
