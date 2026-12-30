import { expect, test, type Locator } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import type { ExcelWorkbook } from '../../src/service/excelWorkbook';
import { practiceCart } from '../fixtures/bomExcelCourse';
import { fixture } from './engineeringBomCases';
import { button, home, nav, type GuideStory } from './guideMovie';

export const filmBomExcelCourse: GuideStory = async (film, page) => {
  const cart = practiceCart();
  const { doc, saves } = await fixture(page, 3, cart.analysis);
  cart.load(doc);
  await home(page);
  const results = page.getByRole('table', { name: 'BOM search results' });
  const component = (name: string) => page.getByRole('row', { name, exact: true });
  const axle = page.getByRole('textbox', { name: 'Quantity for AXLE (line 1)', exact: true });
  const dirty = page.getByRole('status').filter({ hasText: /^Unsaved changes$/ });
  const choose = page.getByRole('button', { name: /Choose BOM levels, rows and columns/ });
  const preview = page.getByRole('dialog', { name: 'Preview BOM FAB-101' });
  const build = preview.getByLabel('Build quantity', { exact: true });
  const date = preview.getByLabel('Active on', { exact: true });
  const tree = preview.getByRole('table', { name: 'BOM tree preview' });
  const totals = preview.getByRole('table', { name: 'Part totals preview' });
  const cell = (table: Locator, name: string) => table.getByRole('cell', { name, exact: true });
  const path = (value: string) => cell(tree, value);
  const count = (n: number) => preview.getByText(n + ' rows', { exact: true });
  const level = (name: string) => preview.getByRole('radio', { name, exact: true }).locator('..');
  const check = (name: string) => preview.getByRole('checkbox', { name, exact: true });
  const field = (name: string) => preview.getByRole('combobox', { name, exact: true });
  const save = button(preview, 'Save workbook');
  const cancel = button(preview, 'Cancel');
  const description = 'Two axle kits and one spare wheel per cart. Estimate only.';
  const excelRequests = () =>
    page.evaluate(() =>
      window.__inventoryRequests
        .filter(({ method }) => method === 'service.export-excel')
        .map(({ params }) => params as unknown as ExcelWorkbook),
    );

  film.chapter('Find the cart and its spare wheel');
  await film.click(nav(page, 'BOM Editor'));
  await film.fill(page.getByRole('searchbox', { name: 'Find a BOM' }), 'FAB-101');
  await film.show(cell(results, 'Practice cart'));
  await film.click(button(results, 'FAB-101'));
  await film.show(page.getByText('pc/MRP revision A', { exact: true }));
  await film.show(page.getByText('4 direct components', { exact: true }));
  await film.show(cell(component('Line 2, WHEEL'), 'Spare on rack'));
  await film.click(button(page, 'Expand AXLE'));
  const mounted = component('Line 1, WHEEL');
  await film.show(cell(mounted, '2'));
  await film.click(button(mounted, 'Expand WHEEL'));
  await film.show(cell(component('Line 1, BOLT'), '3'));

  film.chapter('Catch a quantity counted twice');
  await expect(axle).toHaveValue('1');
  await film.show(axle);
  await film.fill(axle, '8');
  await film.show(button(page, 'Export Excel'));
  await film.click(choose);
  await film.show(preview.getByText(/^Includes your unsaved edits/));
  await film.fill(build, '4');
  await film.show(cell(tree, '32'));
  await film.click(cancel);
  await expect(preview).toBeHidden();
  expect(await excelRequests()).toEqual([]);
  await film.show(page.getByRole('columnheader', { name: 'Qty per parent', exact: true }));
  await film.fill(axle, '2');
  await film.fill(page.getByLabel(/Save description/), description);
  await film.show(dirty);

  film.chapter('Compare the first two levels');
  await film.click(choose);
  await expect(count(4)).toBeVisible();
  await film.show(level('First level'));
  await expect(build).toHaveValue('1');
  await film.fill(build, '4');
  await film.show(cell(tree, '8'));
  await film.show(cell(tree, '2027-02-01'));
  await film.click(check('Only include lines active on a date').locator('..'));
  await film.fill(date, '2027-01-08');
  await film.show(count(3));
  await expect(cell(tree, 'DECAL')).toHaveCount(0);
  await film.click(level('Through level'));
  const depth = preview.getByLabel('Last level');
  await expect(depth).toHaveValue('2');
  await film.show(depth);
  const drafts = check('Use available Preliminary BOMs for unopened branches');
  await expect(drafts).not.toBeChecked();
  await film.show(drafts.locator('..'));
  await film.show(count(5));
  await expect(tree.getByRole('row').filter({ hasText: 'BOLT' })).toHaveCount(1);
  expect(cart.requests.at(-1)).toMatchObject({
    structure_levels: 2,
    as_of: '2027-01-08',
    build_quantity: 4,
  });
  await film.show(cell(tree, '12'));

  film.chapter('Follow both paths to the bolts');
  await film.click(level('All levels'));
  await expect(count(6)).toBeVisible();
  await film.show(tree.getByRole('columnheader', { name: 'Tree', exact: true }));
  await film.show(cell(tree, '16'));
  const mountedBolts = path('1.1.1 · FAB-101 › AXLE › WHEEL › BOLT');
  await film.show(mountedBolts);
  await film.show(cell(mountedBolts.locator('..'), '48'));
  const spareBolts = path('2.1 · FAB-101 › WHEEL › BOLT');
  await film.show(spareBolts);
  await film.show(cell(spareBolts.locator('..'), '12'));
  const addTotals = check('Add totals by part and unit');
  await film.click(addTotals.locator('..'));
  const summary = preview.locator('summary').filter({ hasText: 'Preview part totals' });
  await film.click(summary);
  const totalFor = (part: string) => cell(totals, part).locator('..');
  await expect(totalFor('WHEEL').getByRole('cell')).toHaveText(['WHEEL', 'EA', '2', '20']);
  await film.show(totalFor('WHEEL'));
  await expect(totalFor('BOLT').getByRole('cell')).toHaveText(['BOLT', 'EA', '2', '60']);
  await film.show(totalFor('BOLT'));

  film.chapter('Pick the five rows that explain the count');
  await film.click(summary);
  const rows = field('Rows');
  await rows.selectOption({ label: 'Pick rows' });
  await film.show(rows);
  await expect(save).toBeDisabled();
  await film.show(preview.getByRole('alert').filter({ hasText: 'at least one row' }));
  const show = field('Show');
  await show.selectOption({ label: 'One branch' });
  await film.show(show);
  const branch = preview.getByLabel('Path number');
  await expect(branch).toHaveValue('1');
  await film.show(branch);
  await film.click(button(preview, 'Pick all 3 matches'));
  await expect(check('Pick row 2 · WHEEL')).toBeChecked();
  await expect(check('Pick row 3 · BOLT')).toBeChecked();
  await film.fill(branch, '2');
  await expect(count(3)).toBeVisible();
  await expect(tree.getByRole('row')).toHaveCount(3);
  await film.click(check('Pick row 4 · WHEEL'));
  await expect(check('Pick row 5 · BOLT')).not.toBeChecked();
  await film.click(check('Pick row 5 · BOLT'));
  await film.click(button(preview, 'Preview picked rows (5)'));
  await expect(tree.getByRole('row')).toHaveCount(6);
  await expect(cell(tree, 'DECK')).toHaveCount(0);
  await film.show(path('1 · FAB-101 › AXLE'));

  film.chapter('Keep the fields that let someone check your work');
  const columns = preview.locator('summary').filter({ hasText: 'Choose columns' });
  await film.click(columns);
  await film.click(button(preview, 'Clear columns'));
  await expect(save).toBeDisabled();
  await expect(count(5)).toBeVisible();
  await film.click(check('Tree').locator('..'));
  await film.click(check('Level').locator('..'));
  await film.click(check('Part number').locator('..'));
  await film.click(check('Usage per parent').locator('..'));
  await film.click(check('Extended').locator('..'));
  await expect(save).toBeDisabled();
  await film.show(
    preview.getByRole('alert').filter({ hasText: 'Keep Part number, Unit and Extended' }),
  );
  await film.click(check('Unit').locator('..'));
  await expect(save).toBeEnabled();
  await film.click(check('Path').locator('..'));
  await film.click(check('Reference').locator('..'));
  await expect(columns).toContainText('8 of 16');
  await film.click(columns);

  film.chapter('Save and check the three sheets');
  await expect(summary).toContainText('(3)');
  await film.click(summary);
  await expect(totals.getByRole('row')).toHaveCount(4);
  await film.show(totals);
  await film.click(
    preview.locator('summary').filter({ hasText: 'Assembly · Included with this workbook' }),
  );
  const context = (label: string) =>
    preview
      .locator('dt')
      .filter({ hasText: new RegExp('^' + label + '$') })
      .locator('..');
  await film.show(context('Version').filter({ hasText: 'Unsaved changes' }));
  await film.show(context('Save description').filter({ hasText: description }));
  await expect(context('Levels')).toContainText('All levels');
  await expect(context('Build quantity').filter({ hasText: '4' })).toBeVisible();
  await film.show(context('As of').filter({ hasText: '2027-01-08' }));
  await film.show(preview.getByRole('status').filter({ hasText: '5 rows · 3 sheets' }));
  await film.click(save);
  await film.show(page.getByRole('status').filter({ hasText: 'Excel workbook saved.' }));
  await film.show(dirty);

  // In the guide browser the bridge acknowledges the save without opening a
  // native dialog. Keep its exact input for the native Excel writer check.
  const exported = await excelRequests();
  expect(exported).toHaveLength(1);
  const [book] = exported;
  expect(book.name).toBe('BOM FAB-101');
  expect(book.sheets.map(({ name }) => name)).toEqual(['BOM tree', 'Assembly', 'Part totals']);
  const [lines, assembly, parts] = book.sheets;
  expect(lines.columns).toEqual([
    'Tree',
    'Level',
    'Part number',
    'Usage per parent',
    'Unit',
    'Extended',
    'Path',
    'Reference',
  ]);
  expect(lines.rows).toEqual([
    ['AXLE', 1, 'AXLE', 2, 'EA', 8, '1 · FAB-101 › AXLE', 'Mounted under deck'],
    ['   WHEEL', 2, 'WHEEL', 2, 'EA', 16, '1.1 · FAB-101 › AXLE › WHEEL', 'One on each end'],
    ['      BOLT', 3, 'BOLT', 3, 'EA', 48, '1.1.1 · FAB-101 › AXLE › WHEEL › BOLT', 'Fasten hub'],
    ['WHEEL', 1, 'WHEEL', 1, 'EA', 4, '2 · FAB-101 › WHEEL', 'Spare on rack'],
    ['   BOLT', 2, 'BOLT', 3, 'EA', 12, '2.1 · FAB-101 › WHEEL › BOLT', 'Fasten hub'],
  ]);
  expect(assembly.rows).toEqual(
    expect.arrayContaining([
      ['Part number', 'FAB-101'],
      ['Version', 'Unsaved changes'],
      ['Source revision', 'A'],
      ['Save description', description],
      ['Levels', 'All levels'],
      ['Build quantity', 4],
      ['As of', '2027-01-08'],
      ['BOM tree filter', 'Picked rows only'],
      ['BOM tree rows exported', 5],
    ]),
  );
  expect(parts.columns).toEqual(['Part number', 'Unit', 'Occurrences', 'Extended total']);
  expect(parts.rows).toEqual([
    ['AXLE', 'EA', 1, 8],
    ['WHEEL', 'EA', 2, 20],
    ['BOLT', 'EA', 2, 60],
  ]);
  expect(cart.requests.at(-1)).toMatchObject({
    structure_levels: 'all',
    build_quantity: 4,
    as_of: '2027-01-08',
    use_child_drafts: false,
    branch_choices: [
      { occurrence_path: ['1'], part_number: 'AXLE', revision: 0 },
      { occurrence_path: ['1', '1'], part_number: 'WHEEL', revision: 0 },
    ],
  });
  expect(cart.requests.at(-1)?.lines?.[0]).toMatchObject({ part_number: 'AXLE', quantity: 2 });
  await writeFile(test.info().outputPath('bom-excel-course.json'), JSON.stringify(book));

  film.chapter('Try two carts without saving another file');
  await film.click(choose);
  await film.fill(build, '2');
  await film.click(level('All levels'));
  await film.fill(date, '2027-01-08');
  await expect(count(6)).toBeVisible();
  await expect(rows).toHaveValue('matches');
  const lookIn = field('Look in');
  await lookIn.selectOption({ label: 'Part number' });
  await film.show(lookIn);
  await film.fill(preview.getByRole('searchbox', { name: 'Keep rows containing' }), 'BOLT');
  await expect(count(2)).toBeVisible();
  await expect(cell(tree, '24')).toBeVisible();
  await expect(cell(tree, '6')).toBeVisible();
  await expect(summary).toContainText('(1)');
  await film.click(summary);
  await expect(totalFor('BOLT').getByRole('cell')).toHaveText(['BOLT', 'EA', '2', '30']);
  await film.show(totalFor('BOLT'));
  await film.click(cancel);
  await expect(preview).toBeHidden();
  await expect(axle).toHaveValue('2');
  await expect(dirty).toBeVisible();
  expect(await excelRequests()).toHaveLength(1);
  expect(saves).toEqual([]);
  expect(doc('FAB-101').source_lines[0].quantity).toBe(1);
};
