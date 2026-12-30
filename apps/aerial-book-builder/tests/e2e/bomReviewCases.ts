import { expect, test } from '@playwright/test';
import { leanGuideHandler } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';
import { catalog, openEditor } from './engineeringBomCases';
import {
  checkedNumberExample,
  designReviewExample,
  manualNumberExample,
  occurrenceReviewExample,
  supplyReviewExample,
  productionReviewExample,
} from './bomReviewExamples';

test('BOM review compares paths, search hits and independent structures at one quantity @unattended', async ({
  page,
}) => {
  const { calls } = await designReviewExample(page);
  await openEditor(page);
  await catalog(page, 'FAB-001');
  await page.getByRole('button', { name: 'Find in entire BOM' }).click();
  await page
    .getByRole('searchbox', { name: 'Find component, description or instructions' })
    .fill('seal & check');
  await page.getByRole('button', { name: 'Compare designs' }).click();
  await page.getByRole('button', { name: 'Run comparison' }).click();
  const table = page.getByRole('table', { name: 'Design comparison' });
  await expect(table.getByText('Moved', { exact: true })).toHaveCount(1);
  await expect(table.getByText('Removed', { exact: true })).toHaveCount(2);
  await table.getByRole('button', { name: 'Show path to SEAL at 1.3' }).first().click();
  await expect(
    page
      .getByRole('region', { name: 'Selected occurrence path' })
      .getByText('Check lip', { exact: true }),
  ).toBeVisible();
  expect(calls[0].as_of).toBeNull();
  expect(calls[0].after.working_lines).toHaveLength(3);
  await page.getByRole('button', { name: 'Quantities & reports' }).click();
  await page.getByRole('spinbutton', { name: 'Build quantity' }).fill('3');
  await page.getByRole('button', { name: 'Compare designs' }).click();
  const right = page.getByRole('group', { name: 'Right design' });
  await right.getByRole('textbox', { name: 'Assembly number' }).fill('FAB-002');
  await expect(page.getByRole('button', { name: 'Run comparison' })).toBeDisabled();
  await right.getByRole('button', { name: 'Load revisions' }).click();
  await expect(right.getByText(/no confirmed source revision/)).toBeVisible();
  await expect(right.getByRole('option', { name: /Revision 2/ })).toHaveCount(0);
  await right
    .getByRole('combobox', { name: 'Revision', exact: true })
    .selectOption({ label: 'Revision 1 · B · 2026-12-03' });
  await page.getByRole('button', { name: 'Run comparison' }).click();
  await expect(page.getByText(/Missing CHILD/)).toBeVisible();
  await expect(table.getByText('Moved', { exact: true })).toHaveCount(0);
  await table.getByRole('button', { name: 'Expand FRAME' }).click();
  await expect(table.getByText('Moved', { exact: true })).toHaveCount(1);
  expect(calls[1]).toMatchObject({
    before: { parent_part_number: 'FAB-001' },
    after: { parent_part_number: 'FAB-002', source_revision: 'B', revision: 1 },
    build_quantity: 3,
    match: 'part',
  });
  await page.getByRole('button', { name: 'Prepare full comparison report' }).click();
  await expect(page.locator('article.ea-print')).toContainText('FAB-002 · Selected');
  await expect(page.locator('article.ea-print')).toContainText('Check right');
  await page.getByLabel('Match by').selectOption('item');
  await expect(table).toHaveCount(0);
  await expect(page.locator('article.ea-print')).toHaveCount(0);
});

test('BOM review checks a manual number without reserving or suggesting it @unattended', async ({
  page,
}) => {
  const requests = await manualNumberExample(page);
  await openEditor(page);
  await page.getByRole('button', { name: 'Track an external part request' }).click();
  const parent = page.getByRole('region', { name: 'New parent part request' });
  await parent.getByLabel('New parent part number').fill('taken');
  await parent.getByRole('button', { name: 'Check number' }).click();
  await expect(parent.getByText(/TAKEN is already in use/)).toBeVisible();
  await catalog(page, 'FAB-001');
  await page.getByRole('button', { name: 'Manage part numbers' }).click();
  const form = page
    .locator('section.bom-workflow-panel')
    .filter({ hasText: 'Part identity requests' });
  const number = form.getByLabel('Part number', { exact: true });
  await expect(number).toHaveValue('');
  await number.fill('new-01');
  await form.getByRole('button', { name: 'Check number' }).click();
  await expect(form.getByText(/NEW-01 is available/)).toBeVisible();
  expect(requests).toEqual(['TAKEN', 'NEW-01']);
  await number.fill('other');
  await expect(form.getByText(/NEW-01 is available/)).toHaveCount(0);
  await number.fill('new-01');
  await form.getByLabel('Description').fill('Assembly');
  await form.getByLabel('Reason').fill('First article');
  await form.getByRole('button', { name: 'Submit part request' }).click();
  await expect(form.getByText(/Requested · NEW-01/)).toBeVisible();
  expect(requests).toEqual(['TAKEN', 'NEW-01', 'request_part']);
});

test('BOM review keeps numbering opt-in and accepts or replaces a scoped reservation @unattended', async ({
  page,
}) => {
  const { commands, selected } = await checkedNumberExample(page);
  await openEditor(page);
  await page.getByRole('button', { name: 'Track an external part request' }).click();
  const parent = page.getByRole('region', { name: 'New parent part request' });
  const number = parent.getByLabel('New parent part number');
  await number.fill('KEEP');
  await parent.getByRole('button', { name: 'View numbering policy' }).click();
  await expect(parent.getByText(/Synthetic policy 1/)).toBeVisible();
  expect(commands).toEqual([]);
  await parent.getByRole('button', { name: 'Reserve a suggestion' }).click();
  await expect(parent.getByText(/reservation expires/)).toBeVisible();
  await expect(number).toHaveValue('KEEP');
  await parent.getByRole('button', { name: 'Use SUGGESTED-1' }).click();
  await expect(number).toHaveValue('SUGGESTED-1');
  await parent.getByLabel('Description').fill('First parent');
  await parent.getByLabel('Reason').fill('External');
  await parent.getByRole('button', { name: 'Track part number' }).click();
  await expect(
    parent.getByRole('button', { name: 'Open requested parent SUGGESTED-1' }),
  ).toBeVisible();
  await expect(parent.getByText(/reservation expires/)).toHaveCount(0);
  expect(commands[1]).toMatchObject({
    action: 'request_part',
    part_number: 'SUGGESTED-1',
    number_offer_id: selected,
  });
  await catalog(page, 'FAB-001');
  await page.getByRole('button', { name: 'Manage part numbers' }).click();
  const form = page
    .locator('section.bom-workflow-panel')
    .filter({ hasText: 'Part identity requests' });
  await form.getByRole('button', { name: 'View numbering policy' }).click();
  await expect(form.getByText(/Manual entry only/)).toBeVisible();
  await expect(form.getByRole('button', { name: 'Reserve a suggestion' })).toHaveCount(0);
  await form.getByRole('combobox', { name: 'Requested identity' }).selectOption('parent');
  await form.getByRole('button', { name: 'View numbering policy' }).click();
  await form.getByRole('button', { name: 'Reserve a suggestion' }).click();
  await form.getByRole('button', { name: 'Use SUGGESTED-2' }).click();
  await form.getByLabel('Part number', { exact: true }).fill('manual-2');
  await form.getByLabel('Description').fill('Second parent');
  await form.getByLabel('Reason').fill('External request');
  await form.getByRole('button', { name: 'Submit part request' }).click();
  await expect(form.getByText(/Requested · MANUAL-2/)).toBeVisible();
  expect(commands[2]).toMatchObject({
    action: 'offer_number',
    origin_parent: 'FAB-001',
    origin_role: 'parent',
  });
  expect(commands[3]).toMatchObject({ action: 'request_part', part_number: 'MANUAL-2' });
  expect(commands[3]).not.toHaveProperty('number_offer_id');
});

test('BOM review links a controlled operation and reviews one substitute without editing duplicate lines @unattended', async ({
  page,
}) => {
  const { commands, doc, saves, scopeHash } = await occurrenceReviewExample(page);
  await openEditor(page);
  await catalog(page, 'FAB-001');
  const detail = page.getByRole('complementary', { name: 'BOM line details' });
  for (const line of [2, 3]) {
    await page
      .getByRole('row', { name: 'Line ' + line + ', FAB-003', exact: true })
      .getByRole('cell', { name: 'EA', exact: true })
      .click();
    await detail.getByRole('button', { name: 'Production', exact: true }).click();
    await expect(detail.getByText('No operation links for this occurrence.')).toBeVisible();
    await expect(detail.getByText('No approved substitute applies on this date.')).toBeVisible();
    if (line === 3) break;
    await detail.getByRole('button', { name: 'Link instruction' }).click();
    await expect(detail.getByLabel('Readable fallback')).toHaveValue('Keep this cut instruction');
    await detail.getByLabel('Operation name').fill('Inspection');
    await detail.getByLabel('Controlled instruction ID').fill('QA-402');
    await detail.getByLabel('Instruction version').fill('B');
    await detail.getByLabel('Readable fallback').fill('Verify left-hole spacing');
    await detail.getByLabel('Link reason').fill('First operation check');
    await detail.getByRole('button', { name: 'Save link' }).click();
    await expect(detail.getByText('Inspection · QA-402 · version B')).toBeVisible();
    await detail.getByText('Propose a substitute').click();
    const substitute = detail.getByRole('textbox', { name: 'Substitute part' });
    await substitute.fill('FAB-007');
    await substitute.press('Enter');
    await detail.getByLabel('Substitute stock unit').fill('EA');
    await detail.getByLabel('Reviewed quantity per parent').fill('5');
    await detail.getByLabel('Proposal reason').fill('Same size');
    await detail.getByRole('button', { name: 'Submit substitute for review' }).click();
    await detail.getByLabel('Decision reason').fill('Reviewed on left only');
    await detail.getByRole('button', { name: 'Approve for this occurrence' }).click();
    await expect(detail.getByText(/Applies on [0-9]/)).toBeVisible();
  }
  expect(commands.map((c) => c.action)).toEqual([
    'link_instruction',
    'propose_substitute',
    'approve_substitute',
  ]);
  for (const command of commands)
    expect(command).toMatchObject({
      scope: { occurrence_path: ['2'], component: 'FAB-003' },
      expected_scope: scopeHash,
    });
  await page.getByRole('button', { name: 'BOM comments', exact: true }).click();
  await page.getByText('Operation instructions · traveler preview').click();
  await page.getByLabel('Named operation').selectOption('inspection');
  const preview = page.locator('article.ea-print');
  await expect(preview).toContainText('QA-402');
  await expect(preview.getByText('Verify left-hole spacing')).toHaveCount(1);
  expect(doc('FAB-001').source_lines[1].reference).toBe('Keep this cut instruction');
  expect(saves).toHaveLength(0);
});

test('BOM review allows for competing demand and links supporting purchase lines @unattended', async ({
  page,
}) => {
  const { parents, previews, saves } = await supplyReviewExample(page);
  await openEditor(page);
  await catalog(page, 'FAB-001');
  await page.getByRole('button', { name: 'Where used', exact: true }).click();
  await page.getByText('Open purchase balance at risk').click();
  const review = page.getByRole('region', { name: 'Purchase balance review' });
  await review.getByRole('checkbox', { name: /LEFT/ }).check();
  await review.getByRole('checkbox', { name: /RIGHT/ }).check();
  await review.getByRole('button', { name: 'Calculate exposure' }).click();
  await expect(review.getByText('0 EA → 40 EA')).toBeVisible();
  await expect(review.getByText('PO B12 · line 17')).toBeVisible();
  const remaining = review.getByRole('table', { name: 'Remaining demand after omissions' });
  await expect(remaining).toContainText('OTHER');
  await expect(remaining).toContainText('15 EA');
  expect(previews[0].omit).toEqual(parents.slice(0, 2));
  await review.getByRole('checkbox', { name: /RIGHT/ }).uncheck();
  await expect(remaining).toHaveCount(0);
  expect(saves).toHaveLength(0);
});

test('BOM review uses the captured revision and prints one specific released station @unattended', async ({
  page,
}) => {
  const { commands, opened, sheets, routes, saves } = await occurrenceReviewExample(page, true);
  await openEditor(page);
  await catalog(page, 'FAB-001');
  const detail = page.getByRole('complementary', { name: 'BOM line details' });
  await page
    .getByRole('row', { name: 'Line 2, FAB-003', exact: true })
    .getByRole('cell', { name: 'EA', exact: true })
    .click();
  await detail.getByRole('button', { name: 'Production', exact: true }).click();
  await detail.getByRole('button', { name: 'Link instruction' }).click();
  const routed = detail.getByLabel('Released operation');
  await expect(routed.getByRole('option', { name: /Inspection/ })).toHaveCount(2);
  await routed.selectOption({ index: 2 });
  await detail.getByLabel('Controlled instruction ID').fill('QA-402');
  await detail.getByLabel('Instruction version').fill('B');
  await detail.getByLabel('Link reason').fill('Bench B only');
  await detail.getByRole('button', { name: 'Save link' }).click();
  await expect(
    detail.getByRole('button', { name: /Edit link for Inspection · #3 · Bench B/ }),
  ).toBeVisible();
  expect(commands[0]).toMatchObject({
    action: 'link_instruction',
    scope: { revision: 0 },
    routing: routes[1],
  });
  await page.getByRole('button', { name: 'BOM comments', exact: true }).click();
  await page.getByText('Operation instructions · traveler preview').click();
  await page.getByLabel('Named operation').selectOption({ index: 1 });
  const printed = page.locator('article.ea-print');
  await expect(printed.getByText('QA-402', { exact: true })).toHaveCount(1);
  await expect(printed).toContainText('Bench B');
  await expect(printed).not.toContainText('Bench A');
  await expect(printed).toContainText(routes[1].job_id);
  expect(new Set(opened)).toEqual(new Set([0]));
  expect(new Set(sheets)).toEqual(new Set([0]));
  expect(saves).toHaveLength(0);
});

test('BOM review explains a late quoted pack and withholds mixed-currency totals @unattended', async ({
  page,
}) => {
  const { materials, requests, saves } = await supplyReviewExample(page);
  await openEditor(page);
  await catalog(page, 'FAB-001');
  await page.getByRole('button', { name: 'Material impact', exact: true }).click();
  await page.getByLabel('As of', { exact: true }).fill('2026-12-17');
  await page.getByText('Supplier packs, cost and first affected need').click();
  const review = page.getByRole('region', { name: 'Supplier pack review' });
  await expect(review.getByText(/Choose a quote for each/)).toBeVisible();
  const quotes = review.getByLabel('Proposed quote for SPECIAL');
  await quotes.selectOption({ index: 1 });
  await expect(review.getByText('6 EA extra')).toBeVisible();
  await expect(review.getByText(/5 days after need/).first()).toBeVisible();
  await expect(review.getByText('USD 8.627')).toBeVisible();
  await quotes.selectOption({ index: 2 });
  await expect(review.getByText(/different currencies/)).toBeVisible();
  await expect(review.getByText('USD 8.627')).toHaveCount(0);
  expect(requests[0].analysis).toMatchObject({
    mode: 'planning',
    parent_part_number: 'FAB-001',
    as_of: '2026-12-17',
  });
  expect(requests[0].expected).toEqual(materials);
  expect(saves).toHaveLength(0);
});

test('BOM review checks retained production evidence before submission and alongside selected revision history @unattended', async ({
  page,
}) => {
  const { requests, preparation, writes } = await productionReviewExample(page);
  await openEditor(page);
  await catalog(page, 'FAB-001');
  await page.getByRole('button', { name: 'Review', exact: true }).click();
  await page.getByText(/Effective date and serial scope/).click();
  await page.getByLabel('Effective date', { exact: true }).fill('2026-10-14');
  await page.getByLabel('Serial scope (optional)').fill('FAB-001');
  await page.getByText('Check Production Books and Work Orders').click();
  await expect(page.getByText(/Work Order Release records are unavailable/)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Possible overlap (1)' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Needs confirmation (1)' })).toBeVisible();
  await expect(page.getByText(/Revision unconfirmed/)).toBeVisible();
  expect(requests.at(-1)).toMatchObject({
    revision: 1,
    effective_date: '2026-10-14',
    serial_scope: 'FAB-001',
  });
  await page.getByText('Production Book', { exact: true }).click();
  const table = page.getByRole('table', { name: 'Retained instruction comparison' });
  await expect(table).toContainText('Check left edge');
  await expect(table).toContainText('Verify left-hole spacing');
  await expect(page.getByRole('button', { name: 'Submit for review' })).toBeEnabled();
  await page.getByRole('button', { name: 'Revision history' }).click();
  await page
    .getByRole('combobox', { name: 'Compare to', exact: true })
    .selectOption('0', { timeout: 15000 });
  await page.getByText('Compare retained jobs with the selected revision').click();
  await page.getByLabel('Correction effective date').fill('2026-10-14');
  await expect(page.getByText('pc/MRP C', { exact: true })).toBeVisible();
  await page.getByLabel('Preparation or Work Order ID (optional)').fill(preparation);
  await page.getByRole('button', { name: 'Find preparation' }).click();
  await expect(page.getByText(/Revision unconfirmed/)).toHaveCount(0);
  await expect.poll(() => requests.at(-1)?.preparation_id).toBe(preparation);
  expect(requests.at(-1)).toMatchObject({ revision: 0, effective_date: '2026-10-14' });
  expect(writes).toHaveLength(0);
});

test('BOM review finds one released job independently of document preparation @unattended', async ({
  page,
}) => {
  const { requests, sampleJob, writes } = await productionReviewExample(page, true);
  await openEditor(page);
  await catalog(page, 'FAB-001');
  await page.getByRole('button', { name: 'Review', exact: true }).click();
  await page.getByText(/Effective date and serial scope/).click();
  await page.getByLabel('Effective date', { exact: true }).fill('2026-10-14');
  await page.getByText('Check Production Books and Work Orders').click();
  await expect(page.getByRole('heading', { name: 'Possible overlap (3)' })).toBeVisible();
  await page.getByLabel('Preparation or Work Order ID (optional)').fill(sampleJob.toLowerCase());
  await page.getByRole('button', { name: 'Find released job' }).click();
  await expect(page.getByRole('heading', { name: 'Possible overlap (1)' })).toBeVisible();
  await page.getByText('Released job ' + sampleJob, { exact: true }).click();
  const evidence = page.getByRole('table', { name: 'Retained instruction comparison' });
  await expect(evidence).toContainText('At release');
  await expect(evidence).toContainText('Check left edge');
  await expect(evidence).toContainText('Verify left-hole spacing');
  const links = page.getByRole('region', { name: 'Linked job instructions' });
  await expect(links).toContainText('Inspection · #3 · Bench B');
  await expect(links).toContainText('QA-402 · version B');
  await expect(links.getByRole('listitem')).toHaveCount(1);
  expect(requests.at(-1)?.release_id).toBe(sampleJob);
  expect(requests.at(-1)?.preparation_id).toBeUndefined();
  expect(writes).toHaveLength(0);
});

test('BOM review · assign a current SOP to just one duplicate component @unattended', async ({
  page,
}) => {
  await pilotFor(page, ['procedures']);
  const { commands, saves } = await occurrenceReviewExample(page);
  const guide = leanGuideHandler();
  const viewed: { procedure_id: string; revision: string }[] = [];
  await page.exposeFunction('__leanService', (path: string, raw: string) => {
    const query = JSON.parse(raw);
    const row = {
      procedure_id: 'SOP-000007',
      title: 'Inspect the inside edge',
      revision: '3',
      station: 'Bench A',
      status: 'approved',
      operation: 'Inspection',
      part_number: 'FAB-003',
      languages: ['en'],
      approvals: 1,
      signoffs: 1,
      revision_note: 'Fixture',
      requires_reverification: false,
      changed_at: '2026-12-24T10:00:00Z',
    };
    if (path === '/lean/procedure') {
      viewed.push(query);
      const reply = guide(path, JSON.stringify({ ...query, procedure_id: 'INS-10' }));
      const detail = reply.data as { content: object };
      const newer = { ...row, revision: '4', revision_note: 'Changed measurement' };
      return {
        ...reply,
        data: {
          ...detail,
          content: { ...detail.content, ...row },
          selected: row,
          current: newer,
          latest: newer,
          history: [newer, row],
        },
      };
    }
    if (path !== '/lean/procedures' || query.show !== 'approved')
      throw Error('Unexpected approval lookup');
    return {
      status: 200,
      data: {
        contract: 'companion-v1',
        context: query.expected_context,
        next_offset: null,
        items: [
          row,
          { ...row, procedure_id: 'NO-1', status: 'draft' },
          { ...row, procedure_id: 'NO-2', part_number: 'OTHER' },
        ],
      },
    };
  });
  await openEditor(page);
  await catalog(page, 'FAB-001');
  const detail = page.getByRole('complementary', { name: 'BOM line details' });
  async function line(n: number) {
    await page
      .getByRole('row', { name: 'Line ' + n + ', FAB-003', exact: true })
      .getByRole('cell', { name: 'EA', exact: true })
      .click();
    await detail.getByRole('button', { name: 'Production', exact: true }).click();
  }
  await line(2);
  await detail.getByRole('button', { name: 'Assign SOP', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Choose an approved SOP' });
  await dialog.getByRole('searchbox').fill('inside');
  await dialog.getByRole('searchbox').press('Enter');
  await expect(dialog.getByText(/NO-[12]/)).toHaveCount(0);
  const choice = dialog.getByRole('button', { name: /SOP-000007/ });
  await expect(choice).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('bom-sop.png') });
  await choice.click();
  await expect(detail.getByLabel('Operation name')).toHaveValue('Inspection');
  await expect(detail.getByLabel('Instruction version')).toHaveValue('3');
  await expect(detail.getByLabel('Controlled instruction ID')).toHaveValue('SOP-000007');
  await expect(detail.getByLabel('Readable fallback')).toHaveValue('Keep this cut instruction');
  await detail.getByLabel('Link reason').fill('Inspection instruction');
  await detail.getByRole('button', { name: 'Save link' }).click();
  await expect(detail.getByText('Inspection · SOP-000007 · version 3')).toBeVisible();
  expect(commands).toHaveLength(1);
  expect(commands[0]).toMatchObject({
    action: 'link_instruction',
    procedure: true,
    instruction_id: 'SOP-000007',
    instruction_version: '3',
    operation: 'Inspection',
    fallback: 'Keep this cut instruction',
  });
  await line(3);
  await expect(detail.getByText('No operation links for this occurrence.')).toBeVisible();
  await line(2);
  await detail.getByRole('button', { name: 'Open SOP-000007 · Rev 3' }).click();
  await expect
    .poll(() => viewed.at(-1))
    .toMatchObject({ procedure_id: 'SOP-000007', revision: '3' });
  await expect(page.locator('.lean-area:visible')).toContainText(
    'Earlier revision. Revision 4 is current at the station.',
  );
  expect(saves).toHaveLength(0);
});
