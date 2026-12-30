import { expect, test, type Page } from '@playwright/test';
import type {
  BookEditSelection,
  BookInspectionQuery,
  BookPreparationView,
  BookUnitCheck,
} from '../../src/service/generated/types.gen';
import { openServiceWorkflow } from './serviceNavigation';
import { openRetainedBook } from './bookChecklistCases';

declare global {
  interface Window {
    __bookChecks?: (scope: string, numbers: string[]) => BookUnitCheck[];
    __bookInspection?: (
      request: BookInspectionQuery,
      selection: BookEditSelection,
    ) => BookPreparationView['inspection'];
  }
}

test('Book readiness identifies the affected units and stays advisory through print choices @unattended', async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.__bookChecks = (scope, numbers) => {
      if (scope !== 'sales' || numbers.join() !== 'SO1') return [];
      const row = { sales_order: 'SO1', missing_parts: [], missing_count: 0 };
      return [
        {
          ...row,
          part_number: 'UTLN-TEST',
          need_by: '2026-10-20',
          status: 'assembly',
          short_parts: ['COMP'],
          shortage_count: 1,
        },
        {
          ...row,
          part_number: 'UTLN-HELD',
          need_by: null,
          status: 'part',
          short_parts: [],
          shortage_count: null,
        },
      ];
    };
  });
  await page.goto('/');
  await openServiceWorkflow(page, 'Book Builder');
  await page.getByLabel('Select Sales Order SO1', { exact: true }).check();
  const ready = page.getByRole('region', { name: 'Unit readiness' });
  await expect(ready).toContainText('2 need attention');
  await ready.getByRole('button', { name: /Unit readiness/ }).click();
  await expect(ready).toContainText('UTLN-HELD');
  await expect(ready).toContainText('Engineering');
  await expect(ready).toContainText('Availability unknown');
  await expect(ready).toContainText('Date unknown');
  await expect(ready).toContainText('COMP');
  await expect(page.getByRole('button', { name: 'Print', exact: true })).toBeDisabled();
  await page.getByLabel('I accept these warnings').check();
  await page.getByRole('button', { name: 'Print', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Print Book', exact: true })).toBeDisabled();
  expect(
    await page.evaluate(
      () =>
        window.__inventoryRequests.filter(({ params }) => params.path === '/books/prepare').length,
    ),
  ).toBe(1);
});

test('Book readiness exposes a missing component beyond the first page without changing the selection @unattended', async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.__bookChecks = () =>
      Array.from({ length: 51 }, (_, index) => ({
        sales_order: 'SO1',
        part_number: 'UTLN-' + index,
        need_by: '2026-10-20',
        status: 'assembly',
        missing_parts: index === 50 ? ['NO-RECORD'] : [],
        missing_count: index === 50 ? 1 : 0,
        short_parts: index === 50 ? ['COMP'] : [],
        shortage_count: index === 50 ? null : 0,
      }));
  });
  await page.goto('/');
  await openServiceWorkflow(page, 'Book Builder');
  await page.getByLabel('Select Sales Order SO1', { exact: true }).check();
  const ready = page.getByRole('region', { name: 'Unit readiness' });
  await expect(ready).toContainText('1 needs attention');
  await ready.getByRole('button', { name: /Unit readiness/ }).click();
  await expect(ready).toContainText('Assembly');
  await ready.getByLabel('Needs attention only').check();
  await expect(ready).toContainText('UTLN-50');
  await expect(ready).toContainText('NO-RECORD');
  await expect(ready).toContainText('Short in plan · COMP');
  await expect(ready).toContainText('Availability unknown');
  await expect(page.getByLabel('Select Sales Order SO1', { exact: true })).toBeChecked();
  await expect(page.getByLabel('I accept these warnings')).not.toBeChecked();
});

export async function withBookEvidence(page: Page) {
  await page.addInitScript(() => {
    window.__bookInspection = ({ kind, compare_to }, selection) => {
      if (kind === 'changes' && compare_to) {
        const base = { packet: 1, unit: 'UTLN-TEST' };
        return {
          kind,
          compare_to,
          total: 2,
          changed_packets: 1,
          unchanged_packets: 3,
          unknown_packets: 0,
          drawings: 1,
          quantities: 1,
          rows: [
            {
              ...base,
              route: ['ASSY-FRAME [010]'],
              aspect: 'drawing',
              label: 'Drawing 1 · SHA-256',
              previous: 'd'.repeat(64),
              current: 'e'.repeat(64),
            },
            {
              ...base,
              route: ['ASSY-FRAME [010]', 'BUY-BOLT [020]'],
              aspect: 'quantity',
              label: 'Quantity',
              previous: '2 required',
              current: '6 required',
            },
          ],
        };
      }
      if (kind === 'units') {
        const defaults = ['cover', 'shipout', 'checklist'];
        const families = ['UTLN', selection.sales_order.includes('SO2') ? 'UTLN' : 'UVI'];
        return {
          kind,
          total: 2,
          default_shipout_types: ['KIT'],
          shipout_types: ['KIT'],
          default_work_orders: ['FAB'],
          work_orders: ['FAB'],
          units: families.map((family, index) => ({
            family,
            packet: index + 1,
            unit_type: 'aerial',
            sales_order: selection.sales_order[index] ?? 'SO1',
            part_number: family + '-TEST',
            defaults,
            sections:
              index === 0 && !selection.sections.shipout ? ['cover', 'checklist'] : defaults,
            checklist: {
              name: family + ' Checklist',
              sha256: (family === 'UVI' ? 'b' : 'a').repeat(64),
              audit_sha256: family === 'UVI' ? null : 'c'.repeat(64),
            },
          })),
        };
      }
      if (kind === 'forces') {
        const row = { packet: 1, part_number: 'ASSY-FRAME' };
        return {
          kind,
          total: 2,
          added: 1,
          needed: 1,
          rows: [
            {
              ...row,
              work_order: 1,
              effect: 'needed',
              route: ['UTLN-TEST', 'LEFT [020]', 'ASSY-FRAME'],
              net_needed: 2,
            },
            {
              ...row,
              work_order: 2,
              effect: 'added',
              route: ['UTLN-TEST', 'RIGHT [030]', 'ASSY-FRAME'],
              net_needed: 0,
            },
          ],
        };
      }
    };
  });
}

async function openReview(page: Page) {
  await withBookEvidence(page);
  await page.goto('/');
  await openServiceWorkflow(page, 'Book Builder');
  await page.getByLabel('Select Sales Order SO1', { exact: true }).check();
  await expect(page.getByLabel('I accept these warnings')).toBeVisible();
}

function requests(page: Page) {
  return page.evaluate(() =>
    window.__inventoryRequests
      .filter(({ params }) => params.path === '/books/prepare' || params.path === '/books/generate')
      .map(({ params }) => ({
        path: params.path,
        command: params.commandId,
        body: JSON.parse(params.body),
      })),
  );
}

for (const mode of ['pdf', 'print'] as const) {
  test(
    'Book checklist follows the second order for a repeated serial in ' + mode + ' @unattended',
    async ({ page }) => {
      await withBookEvidence(page);
      const list = await openRetainedBook(
        page,
        mode,
        'Production checklist UTLN-TEST SO2',
        mode === 'pdf' ? [1, 2, 1, 1] : undefined,
        true,
      );
      await expect(list).toContainText('UTLN-TEST · 2 of 2');
      const before = await requests(page);
      await page.getByRole('button', { name: 'Checklist preview', exact: true }).click();
      const panel = page.getByRole('region', { name: 'Checklist revisions' });
      await panel
        .getByLabel('Sample unit')
        .selectOption({ label: 'UTLN-TEST · UTLN · Order SO2 · Packet 2' });
      await panel
        .getByRole('button', { name: /Open retained pages for UTLN-TEST.*Order SO2/ })
        .click();
      const dialog = page.getByRole('dialog', { name: 'Production checklist preview' });
      const sheet = dialog.getByRole('img');
      await expect(sheet).toHaveAccessibleName(
        mode === 'pdf' ? 'Book, page 5 of 5' : 'Group 4, page 1 of 1',
      );
      const serial = dialog.getByLabel('Checklist serial');
      await expect(serial).toHaveValue('1');
      await serial.selectOption({
        label: 'UTLN-TEST · 1 of 2' + (mode === 'print' ? ' · Group 2' : ''),
      });
      await expect(sheet).toHaveAccessibleName(
        mode === 'pdf' ? 'Book, page 2 of 5' : 'Group 2, page 1 of 2',
      );
      expect(await requests(page)).toEqual(before);
    },
  );
}

test('Book checklist leaves an unindexed repeated serial for manual verification @unattended', async ({
  page,
}) => {
  await withBookEvidence(page);
  const list = await openRetainedBook(
    page,
    'pdf',
    'Production checklist UTLN-TEST SO2',
    undefined,
    true,
  );
  await expect(list).toContainText('UTLN-TEST · 2 of 2');
  await page.getByRole('button', { name: 'Checklist preview', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Checklist revisions' });
  await expect(panel).toContainText('Check the order manually');
  await expect(panel.getByRole('button', { name: /Open retained pages/ })).toHaveCount(0);
  await list.getByRole('button', { name: /Preview checklist for UTLN-TEST · 2 of 2/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Production checklist preview' });
  await expect(dialog).toContainText('This serial repeats. Verify the order');
  await expect(dialog.getByRole('img')).toHaveAccessibleName('Book, page 1 of 5');
  await expect(dialog.getByRole('button', { name: 'Find checklist' })).toBeEnabled();
});

test('Book comparison creates only a separate review and leaves the saved PDF accessible @unattended', async ({
  page,
}) => {
  await openReview(page);
  await page.getByLabel('I accept these warnings').check();
  await page.getByRole('button', { name: 'Build PDF', exact: true }).click();
  const pdf = page.getByRole('region', { name: 'Generated Book PDF' });
  await expect(pdf).toBeVisible();
  const prior = await requests(page);
  expect(prior).toHaveLength(2);
  await page.getByRole('button', { name: 'Compare with current', exact: true }).click();
  const changes = page.getByRole('region', { name: 'Book comparison' });
  await expect(changes).toContainText('1 drawing change');
  await expect(changes).toContainText('1 quantity change');
  await expect(changes).toContainText('3 unchanged packets');
  await expect(changes).toContainText('BUY-BOLT');
  await expect(changes).toContainText('6 required');
  await expect(pdf.getByRole('button', { name: 'Open PDF' })).toBeEnabled();
  const all = await requests(page);
  expect(all).toHaveLength(3);
  expect(all[2].path).toBe('/books/prepare');
  expect(all[2].body.sales_order).toEqual(['SO1']);
  expect(all[2].body.sections).toEqual(prior[0].body.sections);
  expect(all[2].command).not.toBe(prior[0].command);
  await changes.getByRole('button', { name: 'Open new review' }).click();
  await expect(page.getByLabel('I accept these warnings')).not.toBeChecked();
  await expect(page.getByRole('button', { name: 'Print', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Book history' }).click();
  await page.getByLabel('Reopen a Book job').fill(prior[1].command.replaceAll('-', ''));
  await page.getByRole('button', { name: 'Open job', exact: true }).click();
  await expect(pdf).toBeVisible();
  expect(await requests(page)).toEqual(all);
});

test('Book comparison recovers the same admission after a lost reply @unattended', async ({
  page,
}) => {
  await openReview(page);
  await page.evaluate(() => {
    window.__loseBookPrepareReply = true;
  });
  await page.getByRole('button', { name: 'Compare with current', exact: true }).click();
  const changes = page.getByRole('region', { name: 'Book comparison' });
  await expect(changes).toContainText('Comparison unknown');
  await changes.getByRole('button', { name: 'Retry comparison' }).click();
  await expect(changes).toContainText('3 unchanged packets');
  const all = await requests(page);
  expect(all).toHaveLength(3);
  expect(all[1]).toEqual(all[2]);
  await expect(page.getByLabel('I accept these warnings')).not.toBeChecked();
});

test('Book comparison reports unknown with no second admission if the retained evidence is unavailable @unattended', async ({
  page,
}) => {
  await openReview(page);
  await page.getByLabel('I accept these warnings').check();
  await page.evaluate(() => {
    delete window.__bookInspection;
  });
  await page.getByRole('button', { name: 'Compare with current', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Book comparison' })).toContainText(
    'Comparison unknown',
  );
  expect(await requests(page)).toHaveLength(1);
  await expect(page.getByRole('button', { name: 'Print', exact: true })).toBeEnabled();
});

test('Book force review distinguishes packets already needed from additions on another path @unattended', async ({
  page,
}) => {
  await openReview(page);
  await page.getByRole('checkbox', { name: 'Force WO for ASSY-FRAME', exact: true }).check();
  await expect
    .poll(async () => (await requests(page)).at(-1)?.body.forced_work_order_part_numbers)
    .toEqual(['ASSY-FRAME']);
  await expect(page.getByRole('group', { name: 'Review tools' })).toHaveCount(1);
  await page.getByRole('button', { name: 'Force WO impact', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Forced Work Orders', exact: true });
  await expect(panel).toContainText('1 added');
  await expect(panel).toContainText('1 already needed');
  await expect(panel).toContainText('Additional planned demand stays at 0');
  await expect(panel).toContainText('LEFT [020]');
  await expect(panel).toContainText('RIGHT [030]');
  await expect(panel).toContainText('Work Order 2');
  await expect(page.getByLabel('I accept these warnings')).not.toBeChecked();
  expect(await requests(page)).toHaveLength(2);
});

test('Book section check remembers a personal usual set and an exception for just the retained unit @unattended', async ({
  page,
}) => {
  await openReview(page);
  const check = page.getByRole('button', { name: 'Check sections', exact: true });
  const panel = page.getByRole('region', { name: 'Section check' });
  await check.click();
  await expect(panel).toContainText('2 match');
  await panel.locator('summary').filter({ hasText: 'UTLN-TEST' }).click();
  await panel.getByRole('button', { name: 'Use as my usual set' }).click();
  await expect(panel).toContainText('My usual set for UTLN');
  await page.getByRole('button', { name: 'Book options', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Shipout', exact: true }).uncheck();
  await expect.poll(async () => (await requests(page)).at(-1)?.body.sections.shipout).toBe(false);
  await check.click();
  await expect(panel).toContainText('1 departure');
  const changed = panel.locator('summary').filter({ hasText: 'UTLN-TEST' });
  await expect(changed).toContainText('Missing Shipout');
  await expect(panel.locator('summary').filter({ hasText: 'UVI-TEST' })).toContainText('Matches');
  await changed.click();
  await panel
    .getByLabel('Exception for UTLN-TEST')
    .fill('Second packet uses the included kit list.');
  await panel.getByRole('button', { name: 'Save exception' }).click();
  await expect(changed).toContainText('Exception saved');
  const before = await requests(page);
  await page.reload();
  await openServiceWorkflow(page, 'Book Builder');
  await check.click();
  await changed.click();
  await expect(panel.getByLabel('Exception for UTLN-TEST')).toHaveValue(
    'Second packet uses the included kit list.',
  );
  expect(await requests(page)).toHaveLength(0);
  expect(before).toHaveLength(2);
});

test('Book checklist draft previews one family and preserves the other original and warning gates @unattended', async ({
  page,
}) => {
  await openReview(page);
  const before = await requests(page);
  const tool = page.getByRole('button', { name: 'Checklist preview', exact: true });
  await tool.click();
  const panel = page.getByRole('region', { name: 'Checklist revisions' });
  const sample = panel.getByRole('article', { name: 'Draft checklist sample' });
  await expect(panel.getByLabel('Assign draft to UTLN')).toBeChecked();
  await expect(panel.getByLabel('Assign draft to UVI')).not.toBeChecked();
  await panel.getByLabel('Draft revision', { exact: true }).fill('D1');
  await panel
    .getByLabel('Proposed checks')
    .fill('Verify the reference mark.\nRecord the test reading.');
  await expect(sample).toContainText('UTLN-TEST');
  await expect(sample).toContainText('Verify the reference mark.');
  await expect(sample).toContainText('D1');
  await expect(panel.getByRole('group', { name: 'UVI source' })).toContainText(
    'Retains UVI Checklist',
  );
  await panel.getByRole('button', { name: 'Save local revision' }).click();
  await expect(panel.getByLabel('Draft revision', { exact: true })).toHaveAttribute('readonly', '');
  await expect(page.getByRole('button', { name: 'Print', exact: true })).toBeDisabled();
  expect(await requests(page)).toEqual(before);
  await page.reload();
  await openServiceWorkflow(page, 'Book Builder');
  await tool.click();
  await panel.getByLabel('Local revisions').selectOption({ label: 'D1' });
  await expect(sample).toContainText('Record the test reading.');
  await panel.getByRole('button', { name: 'Copy to new draft' }).click();
  await panel.getByLabel('Assign draft to UVI').check();
  await panel.getByLabel('Sample unit').selectOption({ label: 'UVI-TEST · UVI' });
  await expect(sample).toContainText('UVI-TEST');
  await panel
    .getByLabel('Proposed checks')
    .fill(['First', 'Second', 'Third', 'Fourth', 'Fifth'].join('\n'));
  await panel.getByRole('button', { name: 'Next sample page' }).click();
  await expect(sample).toContainText('Fifth');
  await page.setViewportSize({ width: 1366, height: 768 });
  await panel.getByRole('button', { name: 'Full page' }).click();
  const full = page.getByRole('dialog', { name: 'Full draft sample' });
  await expect(full).toContainText('Fifth');
  await full.getByRole('button', { name: 'Previous sample page' }).click();
  await expect(full).toContainText('Fourth');
  await expect(full.locator('footer')).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  await expect(full).not.toBeVisible();
  await expect(sample).toContainText('First');
  await panel.getByLabel('Local revisions').selectOption({ label: 'D1' });
  await expect(panel.getByLabel('Assign draft to UVI')).not.toBeChecked();
  await expect(sample).toContainText('UTLN-TEST');
  expect(await requests(page)).toHaveLength(0);
});

test('Book checklist revision review opens the original measured page without generating another Book @unattended', async ({
  page,
}) => {
  await withBookEvidence(page);
  await openRetainedBook(page, 'pdf', 'Scanned page', [1, 2, 1, 1]);
  await expect(page.getByRole('region', { name: 'Generated Book PDF' })).toBeVisible();
  const before = await requests(page);
  expect(before.filter(({ path }) => path === '/books/generate')).toHaveLength(1);
  await page.getByRole('button', { name: 'Checklist preview', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Checklist revisions' });
  await expect(panel).toContainText('UTLN Checklist');
  await expect(panel).toContainText('Audit');
  await panel.getByRole('button', { name: 'Open retained pages for UTLN-TEST' }).click();
  const dialog = page.getByRole('dialog', { name: 'Production checklist preview' });
  await expect(dialog.getByRole('img')).toHaveAccessibleName('Book, page 2 of 5');
  await page.keyboard.press('Escape');
  await expect(panel).toBeVisible();
  expect(await requests(page)).toEqual(before);
});
