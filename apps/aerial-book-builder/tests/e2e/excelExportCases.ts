import { expect, test, type Page } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import type { BomAnalysisQuery, StructuralLine } from '../../src/service/generated/types.gen';
import type { ExcelWorkbook } from '../../src/service/excelWorkbook';
import { fixture, openEditor, catalog } from './engineeringBomCases';
import { openPlan, planningRows } from './purchasingMrpCases';
import { recordedOrder } from '../fixtures/receiverEvidence';
import { mockPurchaseOrders } from './purchaseOrderCases';
import { openServiceWorkflow } from './serviceNavigation';

async function workbook(page: Page) {
  const requests = () =>
    page.evaluate(() =>
      window.__inventoryRequests
        .filter((req) => req.method === 'service.export-excel')
        .map((req) => req.params as unknown as ExcelWorkbook),
    );
  const prior = (await requests()).length;
  await page.getByRole('button', { name: 'Export Excel', exact: true }).click();
  await expect.poll(async () => (await requests()).length).toBe(prior + 1);
  await expect(page.getByRole('status').filter({ hasText: 'Excel workbook saved.' })).toBeVisible();
  return (await requests())[prior].sheets;
}

const choicesButton = (page: Page) => page.getByRole('button', { name: /Preview Excel totals/ });
const saves = (page: Page) =>
  page.evaluate(() =>
    window.__inventoryRequests
      .filter((req) => req.method === 'service.export-excel')
      .map((req) => req.params as unknown as ExcelWorkbook),
  );

async function savePreview(page: Page) {
  const before = (await saves(page)).length;
  const dialog = page.getByRole('dialog', { name: /^Preview / });
  await dialog.getByRole('button', { name: 'Save workbook' }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(async () => (await saves(page)).length).toBe(before + 1);
  const data = (await saves(page))[before];
  // A local QA run can pass this exact public request through ExcelBook::parse and encode.
  await writeFile(test.info().outputPath('workbook-' + before + '.json'), JSON.stringify(data));
  return data;
}

test('Excel choices keep checked Inventory across searches, all rows and a narrow keyboard preview @unattended', async ({
  page,
}) => {
  await page.setViewportSize({ width: 820, height: 590 });
  await page.goto('/');
  await expect(page.getByRole('status')).toHaveText('Connected');
  const search = page.getByRole('textbox', { name: 'Search inventory' });
  await page.getByRole('checkbox', { name: 'Select FAB-002', exact: true }).check();
  await search.fill('FAB-205');
  await page.getByRole('checkbox', { name: 'Select FAB-205', exact: true }).check();
  const open = choicesButton(page);
  await open.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Preview Inventory' });
  await expect(dialog.getByText('1 row', { exact: true })).toBeVisible();
  const scope = dialog.getByLabel('Start with');
  await scope.selectOption({ label: 'All inventory' });
  await expect(dialog.getByText('205 rows', { exact: true })).toBeVisible();
  await dialog.getByLabel('Page').fill('21');
  await expect(dialog.getByRole('cell', { name: 'FAB-205', exact: true })).toBeVisible();
  await dialog.getByRole('combobox', { name: 'Rows', exact: true }).selectOption('pick');
  await dialog.getByRole('checkbox', { name: /Pick row 1 · FAB-001/ }).check();
  await scope.selectOption({ label: 'Checked parts (2)' });
  await expect(dialog.getByRole('alert')).toContainText('Pick at least one row');
  await expect(dialog.getByRole('button', { name: 'Save workbook' })).toBeDisabled();
  await dialog.getByRole('combobox', { name: 'Rows', exact: true }).selectOption('matches');
  await expect(dialog.getByText('2 rows', { exact: true })).toBeVisible();
  await dialog.getByText('Choose columns', { exact: false }).click();
  await dialog.getByRole('button', { name: 'Clear columns' }).click();
  const save = dialog.getByRole('button', { name: 'Save workbook' });
  await expect(save).toBeDisabled();
  for (const label of ['Part Number', 'Stores', 'On Order']) {
    await dialog.getByRole('checkbox', { name: label, exact: true }).check();
  }
  await expect(save).toBeInViewport();
  await page.screenshot({ path: test.info().outputPath('narrow-preview.png') });
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  const { sheets } = await savePreview(page);
  expect(sheets[0].columns).toEqual(['Part Number', 'Stores', 'On Order']);
  expect(sheets[0].rows.map((r) => r[0])).toEqual(['FAB-002', 'FAB-205']);
  expect(sheets[1].rows).toContainEqual(['Parts', 2]);
  await expect(search).toHaveValue('FAB-205');
  await expect(page.getByRole('checkbox', { name: 'Select FAB-205', exact: true })).toBeChecked();
  await open.click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(open).toBeFocused();
  expect(await saves(page)).toHaveLength(1);
});

test('Excel choices pick rows on different pages without losing prior picks or exporting filtered-out data @unattended', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/');
  await openServiceWorkflow(page, 'Settings');
  await page.getByRole('button', { name: 'Navigation', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Use Top Menus' }).check();
  await openServiceWorkflow(page, 'Inventory');
  await choicesButton(page).click();
  const dialog = page.getByRole('dialog', { name: 'Preview Inventory' });
  await dialog.getByRole('combobox', { name: 'Rows', exact: true }).selectOption('pick');
  await dialog.getByRole('checkbox', { name: /Pick row 2 · FAB-002/ }).check();
  await dialog.getByRole('searchbox', { name: 'Find rows to pick' }).fill('205');
  await dialog.getByRole('checkbox', { name: /Pick row 205 · FAB-205/ }).check();
  await dialog.getByRole('button', { name: 'Preview picked rows (2)' }).click();
  await expect(dialog.getByRole('row')).toHaveCount(3);
  await expect(dialog.getByRole('cell', { name: 'FAB-002' })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('top-menus.png') });
  const book = await savePreview(page);
  expect(book.sheets[0].rows.map((r) => r[0])).toEqual(['FAB-002', 'FAB-205']);
});

test('Excel choices keep picks and omitted columns through keyboard paging and search @unattended', async ({
  page,
}) => {
  await page.setViewportSize({ width: 820, height: 590 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/');
  await choicesButton(page).click();
  const dialog = page.getByRole('dialog', { name: 'Preview Inventory' });
  await dialog.getByRole('combobox', { name: 'Rows', exact: true }).selectOption('pick');
  const pageInput = dialog.getByRole('spinbutton', { name: /Page/ });
  await pageInput.focus();
  await pageInput.press('Control+a');
  await pageInput.press('Backspace');
  await expect(pageInput).toHaveValue('');
  await pageInput.pressSequentially('21');
  await pageInput.press('Enter');
  const grid = dialog.getByRole('region', { name: 'Inventory preview rows' });
  await expect(grid).toBeFocused();
  await expect(grid.getByRole('checkbox', { name: /Pick row 205 · FAB-205/ })).toBeVisible();
  await grid.press('PageUp');
  await expect(pageInput).toHaveValue('20');
  await grid.press('Home');
  await expect(pageInput).toHaveValue('1');
  await grid.press('End');
  await grid.getByRole('checkbox', { name: /Pick row 205 · FAB-205/ }).check();
  await page.keyboard.press('Control+f');
  const search = dialog.getByRole('searchbox', { name: 'Find rows to pick' });
  await expect(search).toBeFocused();
  await search.fill('FAB-002');
  await grid.getByRole('checkbox', { name: /Pick row 2 · FAB-002/ }).check();
  await dialog.getByRole('button', { name: 'Clear filters' }).click();
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('');
  await dialog.getByText('Choose columns', { exact: false }).click();
  const columns = dialog.getByRole('searchbox', { name: 'Search · Choose columns' });
  await columns.fill('pAiNt');
  await dialog.getByRole('checkbox', { name: 'Paint', exact: true }).uncheck();
  await columns.fill('no such field');
  await expect(dialog.getByText('No matches', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Clear', exact: true }).click();
  await expect(columns).toBeFocused();
  await expect(dialog.getByRole('checkbox', { name: 'Paint', exact: true })).not.toBeChecked();
  await expect(dialog.getByRole('checkbox', { name: 'Stores', exact: true })).toBeChecked();
  await dialog.getByRole('button', { name: 'Preview picked rows (2)' }).click();
  const output = await savePreview(page);
  expect(output.sheets[0].columns).not.toContain('Paint');
  expect(output.sheets[0].columns).toContain('Stores');
  expect(output.sheets[0].rows.map((row) => row[0])).toEqual(['FAB-002', 'FAB-205']);
});

test('Excel choices check current access and prevent a save on a changed snapshot or denial @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await choicesButton(page).click();
  const dialog = page.getByRole('dialog', { name: 'Preview Inventory' });
  await expect(dialog.getByText('205 rows', { exact: true })).toBeVisible();
  await page.evaluate(() => {
    window.__inventoryScenario.generation = 'b'.repeat(64);
  });
  await dialog.getByRole('button', { name: 'Save workbook' }).click();
  await expect(dialog.getByRole('alert')).toContainText(/changed/);
  expect(await saves(page)).toHaveLength(0);
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    window.__inventoryScenario.generation = 'a'.repeat(64);
  });
  await choicesButton(page).click();
  await expect(dialog.getByText('205 rows', { exact: true })).toBeVisible();
  await page.evaluate(() => {
    window.__inventoryScenario.forbidden = true;
  });
  await dialog.getByRole('button', { name: 'Save workbook' }).click();
  await expect(page.getByRole('table', { name: 'Inventory preview' })).toBeHidden();
  expect(await saves(page)).toHaveLength(0);
});

test('Excel choices keep board filters while the workbook uses checked shortages and their unit totals @unattended', async ({
  page,
}) => {
  const table = await openPlan(page, planningRows(64), undefined, true);
  const filter = page
    .getByRole('group', { name: 'Part types' })
    .getByRole('button', { name: 'WELD', exact: true });
  await filter.click();
  const selected = table.getByRole('checkbox', { name: 'Select MRP-0003 for part type change' });
  await selected.check();
  await choicesButton(page).click();
  const dialog = page.getByRole('dialog', { name: 'Preview Purchasing MRP' });
  await expect(dialog.getByText('16 rows', { exact: true })).toBeVisible();
  await dialog.getByLabel('Start with').selectOption({ label: 'All shortages on this board' });
  await expect(dialog.getByText('64 rows', { exact: true })).toBeVisible();
  await dialog.getByLabel('Start with').selectOption({ label: 'Checked parts (1)' });
  await dialog.getByRole('checkbox', { name: 'Add quantity totals by type and unit' }).check();
  const { sheets } = await savePreview(page);
  expect(sheets[0].rows.map((r) => r[0])).toEqual(['MRP-0003']);
  expect(sheets.at(-1)?.rows).toContainEqual(['Purchasing MRP', 'WELD', 'Replenish', 'EA', 1, 5]);
  await expect(selected).toBeChecked();
  await expect(filter).toHaveAttribute('aria-pressed', 'true');
});

type ExcelRequest = BomAnalysisQuery & { structure_levels?: number | 'all' | null };

test(
  'Excel choices export both receivers with only the chosen sheets and columns @unattended',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 680 });
    await mockPurchaseOrders(page, { initialOrder: recordedOrder() });
    await page.goto('/');
    await openServiceWorkflow(page, 'Purchase orders');
    await page.getByRole('button', { name: /PO 002071.*North Supply/ }).click();
    const section = page.getByRole('region', { name: 'Receiver documents' });
    const choice = section.getByRole('combobox', { name: 'Receiver for print or export' });
    await choice.selectOption('000117');
    await section.getByRole('button', { name: /Choose rows and columns/ }).click();
    const dialog = page.getByRole('dialog', { name: /^Preview Receiver/ });
    await expect(dialog.getByRole('button', { name: 'Receivers (1)' })).toBeVisible();
    await dialog.getByLabel('Start with').selectOption({ label: 'All receivers for this PO' });
    await expect(dialog.getByRole('button', { name: 'Receivers (2)' })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('receivers.png') });
    await dialog.getByRole('checkbox', { name: 'Include Movements' }).uncheck();
    await dialog.getByRole('checkbox', { name: 'Include PO balances' }).uncheck();
    await dialog.getByText('Choose columns', { exact: false }).click();
    await dialog.getByRole('button', { name: 'Clear columns' }).click();
    await expect(dialog.getByRole('button', { name: 'Save workbook' })).toBeDisabled();
    for (const name of ['PO', 'Receiver', 'Part', 'Received qty', 'Stock unit'])
      await dialog.getByRole('checkbox', { name, exact: true }).check();
    await dialog.getByLabel('Add quantity totals by type and unit').check();
    const result = await savePreview(page);
    expect(result.sheets.map((sheet) => sheet.name)).toEqual([
      'Receivers',
      'PO at receipt',
      'Selection',
      'Quantity totals',
    ]);
    expect(result.sheets.at(-1)?.rows).toEqual([
      ['Receivers', 'All parts', 'Received qty', 'EA', 2, 15],
    ]);
    expect(result.sheets[0].columns).toEqual([
      'PO',
      'Receiver',
      'Part',
      'Received qty',
      'Stock unit',
    ]);
    expect(result.sheets[0].rows.map((row) => row[1])).toEqual(['000117', '000119']);
    await expect(choice).toHaveValue('000117');
  },
);

test(
  'Excel choices keep RFQ comparison and totals limited to one supplier @unattended',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }) => {
    const service = await mockPurchaseOrders(page);
    await page.goto('/');
    await openServiceWorkflow(page, 'Quotes');
    await page.getByRole('button', { name: /RFQ 103/ }).click();
    await expect(page.getByRole('heading', { name: 'RFQ 103' })).toBeVisible();
    const print = page.getByLabel('Supplier to print');
    await print.selectOption('V1');
    await choicesButton(page).click();
    const dialog = page.getByRole('dialog', { name: 'Preview RFQ 103' });
    const scope = dialog.getByLabel('Start with');
    const supplier = await scope.getByRole('option', { name: /Central Tool/ }).innerText();
    await scope.selectOption({ label: supplier });
    await expect(dialog.getByRole('button', { name: 'Supplier comparison (2)' })).toBeVisible();
    const result = await savePreview(page);
    expect(result.sheets[0].rows.map((row) => [row[1], row[5], row[9]])).toEqual([
      ['COMP', 'V2', 7],
      ['TUBE', 'V2', null],
    ]);
    expect(result.sheets[1].rows.map((row) => [row[1], row[6]])).toEqual([['V2', 49]]);
    expect(JSON.stringify(result)).not.toContain('North Supply');
    expect(JSON.stringify(result)).not.toContain('N-422');
    await expect(print).toHaveValue('V1');
    expect(service.writes).toHaveLength(0);
  },
);

async function openWorkingTree(page: Page, canRead = () => true) {
  const queries: ExcelRequest[] = [];
  const source = await fixture(
    page,
    3,
    (body: ExcelRequest) => {
      queries.push(body);
      const levels = body.structure_levels ?? 'all';
      const rows: StructuralLine[] = [];
      function walk(
        parent: string,
        path: string[],
        ids: string[],
        positions: number[],
        amount: number,
      ) {
        const lines =
          parent === 'FAB-001'
            ? (body.lines ?? root.source_lines)
            : source.doc(parent).source_lines;
        for (const [index, line] of lines.entries()) {
          const part = line.part_number;
          const cyclic = path.includes(part);
          const extended = line.quantity * amount;
          const entry = {
            ...line,
            position: index + 1,
            path: [...path, part],
            position_path: [...positions, index + 1],
            occurrence_path: [...ids, line.line_id],
            extended,
            extended_text: String(extended),
            description: part === '0006' ? '=literal' : part,
            category: part === 'FAB-005' ? 'Wire' : 'FAB',
            revision: ids.length ? 'A' : 'Working copy',
            unit: part === 'MISSING' ? '' : part === 'FAB-005' ? 'FT' : 'EA',
            review: cyclic
              ? 'Cycle · Expansion stopped at this part'
              : part === 'MISSING'
                ? 'Missing part record'
                : '',
          };
          rows.push(entry);
          if (!cyclic && (levels === 'all' || entry.position_path.length < levels))
            walk(part, entry.path, entry.occurrence_path, entry.position_path, extended);
        }
      }
      walk('FAB-001', ['FAB-001'], [], [], body.build_quantity ?? 1);
      return {
        mode: 'structure',
        parent_part_number: body.parent_part_number,
        build_quantity: body.build_quantity!,
        as_of: body.as_of!,
        structure_levels: levels,
        structure_count: rows.length,
        rows,
        warnings: rows.some((r) => r.path.at(-1) === 'FAB-001')
          ? ['Structural expansion stops at this repeated part.']
          : [],
      };
    },
    (path) =>
      path.endsWith('/analysis') && !canRead()
        ? { status: 403, data: { error: 'forbidden' } }
        : undefined,
  );
  const root = source.doc('FAB-001');
  root.source_lines.push({ ...root.source_lines[0], line_id: '7', quantity: -1 });
  const child = source.doc('FAB-002').source_lines[0];
  child.has_children = true;
  child.unit = 'FT';
  source
    .doc('FAB-005')
    .source_lines.push(
      { ...child, line_id: '5', part_number: '0006', quantity: 3, has_children: false },
      { ...child, line_id: '6', part_number: 'FAB-001', quantity: 1 },
      { ...child, line_id: '8', part_number: 'MISSING', quantity: 1, has_children: false },
    );
  await page.setViewportSize({ width: 1024, height: 680 });
  await openEditor(page);
  await catalog(page, 'FAB-001');
  await page.getByRole('button', { name: 'Expand FAB-002', exact: true }).first().click();
  await expect(page.getByRole('row', { name: 'Line 1, FAB-005', exact: true })).toBeVisible();
  const usage = page.getByRole('textbox', { name: 'Quantity for FAB-002 (line 1)', exact: true });
  await usage.fill('2');
  const dialog = page.getByRole('dialog', { name: 'Preview BOM FAB-001' });
  return { source, queries, usage, dialog };
}

test('Excel BOM levels keep a working tree, signed usage, paths and warnings without saving the edit @unattended', async ({
  page,
}) => {
  const { source, queries, usage, dialog } = await openWorkingTree(page);
  await choicesButton(page).click();
  await expect(dialog.getByText('4 rows', { exact: true })).toBeVisible();
  await expect(dialog.getByText(/Includes your unsaved edits/)).toBeVisible();
  await dialog.getByLabel('Build quantity').fill('2');
  await dialog.getByLabel('Through level').check();
  await dialog.getByLabel('Active on').fill('2026-12-25');
  await expect(dialog.getByText('6 rows', { exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('bom-preview.png') });
  await expect(
    dialog.getByRole('cell', { name: '1.1 · FAB-001 › FAB-002 › FAB-005', exact: true }),
  ).toBeAttached();
  await dialog.getByLabel('Last level').fill('0');
  await expect(dialog.getByRole('button', { name: 'Save workbook' })).toBeDisabled();
  await dialog.getByLabel('Last level').fill('2');
  await expect(dialog.getByText('6 rows', { exact: true })).toBeVisible();
  await dialog.getByLabel('Add totals by part and unit').check();
  const short = await savePreview(page);
  expect(short.sheets[0].rows).toHaveLength(6);
  expect(short.sheets.at(-1)?.rows).toContainEqual(['FAB-005', 'FT', 2, 1]);
  expect(queries.at(-1)).toMatchObject({
    mode: 'structure',
    build_quantity: 2,
    as_of: '2026-12-25',
    structure_levels: 2,
    branch_choices: [{ occurrence_path: ['1'], part_number: 'FAB-002', revision: 0 }],
  });
  expect(queries.at(-1)?.lines?.[0].quantity).toBe(2);
  await writeFile(test.info().outputPath('structure-2.json'), JSON.stringify(queries.at(-1)));
  await choicesButton(page).click();
  await dialog.getByLabel('Build quantity').fill('2');
  await dialog.getByLabel('All levels').check();
  await dialog.getByLabel('Active on').fill('2026-12-25');
  await expect(dialog.getByText('12 rows', { exact: true })).toBeVisible();
  await expect(dialog.getByText(/Check 4 rows in Review/)).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('bom-warnings.png') });
  await dialog.getByText(/Check 4 rows in Review/).click();
  await expect(dialog.getByText('2 rows · Missing part record', { exact: true })).toBeVisible();
  await dialog.getByLabel('Add totals by part and unit').check();
  await dialog.getByRole('combobox', { name: 'Show', exact: true }).selectOption('review');
  await expect(dialog.getByText('4 rows', { exact: true })).toBeVisible();
  await dialog.getByRole('combobox', { name: 'Show', exact: true }).selectOption('branch');
  await dialog.getByLabel('Path number').fill('4.1');
  await expect(dialog.getByText('4 rows', { exact: true })).toBeVisible();
  await expect(
    dialog.getByRole('cell', { name: '4.1 · FAB-001 › FAB-002 › FAB-005', exact: true }),
  ).toBeAttached();
  await expect(
    dialog.getByRole('cell', { name: '1.1 · FAB-001 › FAB-002 › FAB-005', exact: true }),
  ).toHaveCount(0);
  await dialog.getByRole('combobox', { name: 'Show', exact: true }).selectOption('negative');
  await expect(dialog.getByText('6 rows', { exact: true })).toBeVisible();
  await dialog.getByRole('combobox', { name: 'Show', exact: true }).selectOption('all');
  await dialog.getByText('Choose columns', { exact: false }).click();
  await dialog.getByRole('checkbox', { name: 'Reference', exact: true }).uncheck();
  const full = await savePreview(page);
  expect(full.sheets[0].columns).not.toContain('Reference');
  expect(full.sheets[0].rows.map((row) => row[0])).toContain('      0006');
  expect(full.sheets[1].rows).toContainEqual(['Version', 'Unsaved changes']);
  expect(full.sheets.at(-1)?.rows).toEqual([
    ['FAB-002', 'EA', 2, 2],
    ['FAB-005', 'FT', 2, 1],
    ['0006', 'EA', 2, 3],
    ['FAB-003', 'EA', 2, 6],
  ]);
  expect(queries.at(-1)?.structure_levels).toBe('all');
  await writeFile(test.info().outputPath('structure-all.json'), JSON.stringify(queries.at(-1)));
  await expect(usage).toHaveValue('2');
  expect(source.saves).toHaveLength(0);
});

test('Excel BOM rechecks the child data and removes its preview on access loss @unattended', async ({
  page,
}) => {
  let allowed = true;
  const { source, dialog, usage } = await openWorkingTree(page, () => allowed);
  const preview = async () => {
    await choicesButton(page).click();
    await dialog.getByLabel('Through level').check();
    await expect(dialog.getByText('6 rows', { exact: true })).toBeVisible();
  };
  await preview();
  source.doc('FAB-002').source_lines[0].quantity = 1;
  await dialog.getByRole('button', { name: 'Save workbook' }).click();
  await expect(dialog.getByRole('alert')).toContainText('changed');
  await expect(dialog.getByRole('table')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(usage).toHaveValue('2');
  await preview();
  allowed = false;
  await dialog.getByRole('button', { name: 'Save workbook' }).click();
  await expect(dialog).toBeHidden();
  expect(await saves(page)).toHaveLength(0);
  expect(source.saves).toHaveLength(0);
});

test('Excel BOM report previews retain the displayed date, build quantity and depth @unattended', async ({
  page,
}) => {
  const { source, dialog, usage } = await openWorkingTree(page);
  await page.getByRole('button', { name: 'Quantities & reports', exact: true }).click();
  const analysis = page.getByRole('region', { name: 'BOM analysis' });
  await analysis.getByLabel('Build quantity').fill('3');
  await analysis.getByLabel('As of').fill('2026-12-25');
  const form = analysis.getByRole('combobox', { name: 'Report', exact: true });
  await form.selectOption('exploded');
  await choicesButton(page).click();
  await expect(dialog.getByLabel('All levels')).toBeChecked();
  await expect(dialog.getByLabel('Build quantity')).toHaveValue('3');
  await expect(dialog.getByLabel('Active on')).toHaveValue('2026-12-25');
  await expect(dialog.getByText('12 rows', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await form.selectOption('single');
  await choicesButton(page).click();
  await expect(dialog.getByLabel('First level', { exact: true })).toBeChecked();
  await expect(dialog.getByLabel('Only include lines active on a date')).toBeChecked();
  await expect(dialog.getByText('4 rows', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Components', exact: true }).click();
  await expect(usage).toHaveValue('2');
  expect(source.saves).toHaveLength(0);
});

test('Excel choices keep the BOM catalog search when exporting from all pages @unattended', async ({
  page,
}) => {
  await fixture(page);
  await openEditor(page);
  await page.getByRole('combobox', { name: 'Show', exact: true }).selectOption('inventory');
  const search = page.getByRole('searchbox', { name: 'Find a BOM' });
  await search.fill('FAB-001');
  await choicesButton(page).click();
  const dialog = page.getByRole('dialog', { name: 'Preview BOM catalog' });
  await expect(dialog.getByText('1 row', { exact: true })).toBeVisible();
  await dialog.getByLabel('Start with').selectOption({ label: 'All in this catalog' });
  await expect(dialog.getByText('350 rows', { exact: true })).toBeVisible();
  await dialog.getByRole('combobox', { name: 'Look in' }).selectOption({ label: 'Part number' });
  await dialog.getByRole('searchbox').fill('FAB-35');
  await expect(dialog.getByText('1 row', { exact: true })).toBeVisible();
  const { sheets } = await savePreview(page);
  expect(sheets[0].rows.map((row) => row[0])).toEqual(['FAB-350']);
  expect(sheets[1].rows).toContainEqual(['Results', 1]);
  await expect(search).toHaveValue('FAB-001');
});

test('Excel export includes all filtered Inventory and Engineering Parts regardless of scroll position @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByText('Connected', { exact: true }).first()).toBeVisible();
  const [all] = await workbook(page);
  expect(all.rows).toHaveLength(205);
  expect(all.rows.at(-1)?.[0]).toBe('FAB-205');
  expect(all.rows[0][all.columns.indexOf('Stores')]).toBe(-2);
  const search = page.getByRole('textbox', { name: 'Search inventory' });
  await search.fill('FAB-205');
  await expect(page.getByText('Test bracket 205', { exact: true }).first()).toBeVisible();
  const [one] = await workbook(page);
  expect(one.rows).toEqual([all.rows.at(-1)]);
  await expect(search).toHaveValue('FAB-205');
  await openServiceWorkflow(page, 'Parts');
  const [parts] = await workbook(page);
  expect(parts.rows).toHaveLength(205);
  expect(parts.rows.at(-1)?.[0]).toBe('FAB-205');
});

test('Excel export covers all BOM catalog pages and unsaved direct components without creating a revision @unattended', async ({
  page,
}) => {
  const { saves } = await fixture(page);
  await openEditor(page);
  await page.getByRole('combobox', { name: 'Show', exact: true }).selectOption('inventory');
  const [assemblies] = await workbook(page);
  expect(assemblies.rows).toHaveLength(350);
  expect(assemblies.rows.at(-1)?.[0]).toBe('FAB-350');
  await catalog(page, 'FAB-001');
  const quantity = page.getByRole('textbox', {
    name: 'Quantity for FAB-002 (line 1)',
    exact: true,
  });
  await quantity.fill('0.095');
  await page.getByRole('button', { name: 'BOM comments', exact: true }).click();
  await page.getByRole('textbox', { name: 'Companion revision note' }).fill('=Part + notes');
  await page.getByRole('button', { name: 'Components', exact: true }).click();
  const [level, detail] = await workbook(page);
  expect(level.rows[0].slice(0, 2)).toEqual(['1', 'FAB-002']);
  expect(level.rows[0][level.columns.indexOf('Usage per parent')]).toBe(0.095);
  expect(detail.rows).toContainEqual(['Companion revision note', '=Part + notes']);
  expect(detail.rows).toContainEqual(['Version', 'Unsaved changes']);
  await expect(quantity).toHaveValue('0.095');
  expect(saves).toHaveLength(0);
});

test('Excel export follows the MRP and Shortages board filters without recalculating the plan @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByText('Connected', { exact: true }).first()).toBeVisible();
  await page.evaluate((rows) => {
    window.__purchasingFixture = { rows };
  }, planningRows(640));
  for (const board of ['MRP', 'Shortages'] as const) {
    await openServiceWorkflow(page, board);
    const filter = page
      .getByRole('group', { name: 'Part types' })
      .getByRole('button', { name: 'WELD', exact: true });
    await filter.click();
    await expect(filter).toHaveAttribute('aria-pressed', 'true');
    const reads = () =>
      page.evaluate(
        () =>
          window.__inventoryRequests.filter((req) => req.params.path === '/inventory/query').length,
      );
    const before = await reads();
    const [selected] = await workbook(page);
    expect(selected.rows).toHaveLength(160);
    expect(selected.rows.every((row) => row[2] === 'WELD')).toBe(true);
    expect(selected.rows.at(-1)?.[0]).toBe('MRP-0639');
    expect(await reads()).toBe(before);
  }
});

test('Excel column positions control both preview and saved values after filtering @unattended', async ({
  page,
}) => {
  await page.setViewportSize({ width: 820, height: 590 });
  await page.goto('/');
  await choicesButton(page).click();
  const dialog = page.getByRole('dialog', { name: 'Preview Inventory' });
  await dialog.getByText('Choose columns', { exact: false }).click();
  await dialog.getByRole('button', { name: 'Clear columns' }).click();
  for (const label of ['Part Number', 'Stores', 'On Order'])
    await dialog.getByRole('checkbox', { name: label, exact: true }).check();
  const table = dialog.getByRole('table', { name: 'Inventory preview' });
  const original = await table.getByRole('row').nth(1).getByRole('cell').allTextContents();
  const search = dialog.getByRole('searchbox', { name: 'Search · Choose columns' });
  await search.fill('Order');
  await dialog.getByRole('combobox', { name: 'Position of On Order' }).selectOption('1');
  await search.clear();
  await dialog.getByRole('checkbox', { name: 'Stores', exact: true }).uncheck();
  await dialog.getByRole('checkbox', { name: 'Stores', exact: true }).check();
  await expect(table.getByRole('columnheader')).toHaveText(['On Order', 'Part Number', 'Stores']);
  await expect(table.getByRole('row').nth(1).getByRole('cell')).toHaveText([
    original[2],
    original[0],
    original[1],
  ]);
  await page.screenshot({ path: test.info().outputPath('positions.png') });
  const { sheets } = await savePreview(page);
  expect(sheets[0].columns).toEqual(['On Order', 'Part Number', 'Stores']);
  expect(sheets[0].rows[0][1]).toEqual('FAB-001');
});
