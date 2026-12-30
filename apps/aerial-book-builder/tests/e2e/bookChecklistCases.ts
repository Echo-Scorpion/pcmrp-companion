import { createHash } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { BookOriginalView } from '../../src/service/generated/types.gen';
import { finishBookFiles, holdOriginals } from './bookReadyCases';
import { openServiceWorkflow } from './serviceNavigation';

type Fixture = {
  originals: BookOriginalView[];
  content: Record<string, string>;
  sectionPages?: number[];
};

declare global {
  interface Window {
    __bookPreview?: Fixture;
    __bookLoss?: { sent: Record<string, unknown>[]; state: string };
    __bookPrinting?: (method: string, params: Record<string, unknown>) => unknown;
  }
}

export async function openRetainedBook(
  page: Page,
  mode: 'print' | 'pdf',
  lastPage = 'Production checklist TEST_002',
  sectionPages?: number[],
  repeatSerial = false,
) {
  const sections = [
    { name: 'cover', pages: ['Synthetic Book'] },
    { name: 'checklist_UTLN-TEST', pages: ['Production checklist UTLN-TEST', 'Audit sheet'] },
    { name: 'wo_FRAME', pages: ['Assembly'] },
    { name: repeatSerial ? 'checklist_UTLN-TEST' : 'checklist_TEST_002', pages: [lastPage] },
  ];
  const fixture: Fixture = { originals: [], content: {}, sectionPages };
  const groups = mode === 'print' ? sections.map((row) => [row]) : [sections];
  for (const [index, group] of groups.entries()) {
    const sheets = group.flatMap(({ pages }) => pages);
    await page.setContent(
      sheets.map((title) => `<h1 style="break-before:page">${title}</h1>`).join(''),
    );
    const pdf = await page.pdf({ format: 'Letter' });
    const id = String(index + 1).repeat(32);
    fixture.content[id] = pdf.toString('base64');
    fixture.originals.push({
      artifact: {
        version: 1,
        artifact_id: id,
        byte_length: pdf.length,
        sha256: createHash('sha256').update(pdf).digest('hex'),
        page_count: sheets.length,
        page_sizes: sheets.map(() => [612, 792]),
      },
      section_names: group.map(({ name }) => name),
      staple: mode === 'print' && index > 0,
    });
  }
  await page.addInitScript((data) => {
    window.__bookPreview = data;
  }, fixture);
  await page.goto('/');
  await openServiceWorkflow(page, 'Book Builder');
  await page.getByLabel('Select Sales Order SO1', { exact: true }).check();
  if (repeatSerial) await page.getByLabel('Select Sales Order SO2', { exact: true }).check();
  await page.getByLabel('I accept these warnings').check();
  await page
    .getByRole('button', { name: mode === 'print' ? 'Print' : 'Build PDF', exact: true })
    .click();
  return page.getByRole('region', { name: 'Production checklists' });
}

test('Book jumps to measured checklist pages even without searchable text @unattended', async ({
  page,
}) => {
  const list = await openRetainedBook(page, 'pdf', 'Scanned page', [1, 2, 1, 1]);
  await expect(list).toContainText('Pages 2–3');
  await list.getByRole('button', { name: /Preview.*TEST_002/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Production checklist preview' });
  await expect(dialog.getByRole('img')).toHaveAccessibleName('Book, page 5 of 5');
  await expect(dialog.getByText(/Text match|Find checklist/)).toHaveCount(0);
  await dialog.getByLabel('Checklist serial').selectOption({ label: 'UTLN-TEST' });
  await expect(dialog.getByRole('img')).toHaveAccessibleName('Book, page 2 of 5');
  await dialog.getByRole('button', { name: 'Next page' }).click();
  await expect(dialog.getByRole('img')).toHaveAccessibleName('Book, page 3 of 5');
  await dialog.getByRole('button', { name: 'Next page' }).click();
  await expect(dialog.getByText('Outside the selected checklist.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Return to checklist' }).click();
  await expect(dialog.getByRole('img')).toHaveAccessibleName('Book, page 2 of 5');
});

test('Book checklist preview opens the retained group and includes its audit page @unattended', async ({
  page,
}) => {
  const list = await openRetainedBook(page, 'print');
  const open = list.getByRole('button', { name: /Preview.*UTLN-TEST/ });
  await expect(list).toContainText('Group 2');
  await expect(list).toContainText('Group 4');
  await expect(list).toContainText('2 pages');
  await expect(list).not.toContainText('wo_FRAME');
  await open.press('Enter');
  const preview = page.getByRole('dialog', { name: 'Production checklist preview' });
  const sheet = preview.getByRole('img');
  await expect(sheet).toHaveAccessibleName('Group 2, page 1 of 2');
  await preview.getByRole('button', { name: 'Next page' }).click();
  await expect(sheet).toHaveAccessibleName('Group 2, page 2 of 2');
  await expect(preview.getByRole('button', { name: 'Next page' })).toBeDisabled();
  await preview.getByLabel('Zoom').selectOption('page');
  const paper = preview.getByRole('region', { name: 'PDF pages' });
  await expect(sheet).toBeVisible();
  await paper.press('PageUp');
  await expect(sheet).toHaveAccessibleName('Group 2, page 1 of 2');
  await paper.press('PageDown');
  await expect(sheet).toHaveAccessibleName('Group 2, page 2 of 2');
  await preview.getByLabel('Checklist serial').selectOption({ label: 'TEST_002 · Group 4' });
  await expect(sheet).toHaveAccessibleName('Group 4, page 1 of 1');
  await expect(preview.getByLabel('Zoom')).toHaveValue('page');
  await page.keyboard.press('Escape');
  await expect(open).toBeFocused();
  await expect(page.getByRole('button', { name: 'Print Book', exact: true })).toBeDisabled();
  const actions = await page.evaluate(() =>
    window.__inventoryRequests.flatMap(({ method, params }) => {
      if (params.path === '/books/pdf-content') return [JSON.parse(params.body).artifact_id];
      if (params.path === '/books/generate' || params.path === '/books/print-claim')
        return [params.path];
      return method === 'service.books.print.submit' ? [method] : [];
    }),
  );
  expect(actions).toEqual(['/books/generate', '2'.repeat(32), '4'.repeat(32)]);
});

test('Book checklist search uses matching text on retained Book pages and keeps manual navigation @unattended', async ({
  page,
}) => {
  await openRetainedBook(page, 'pdf');
  await expect(page.getByRole('region', { name: 'Generated Book PDF' })).toBeVisible();
  await page.reload();
  await openServiceWorkflow(page, 'Book Builder');
  const list = page.getByRole('region', { name: 'Production checklists' });
  await expect(list).not.toContainText('Group');
  await expect(page.getByText('Options apply to your next preview.')).toBeVisible();
  await list.getByRole('button', { name: /Preview.*TEST_002/ }).click();
  const preview = page.getByRole('dialog', { name: 'Production checklist preview' });
  const sheet = preview.getByRole('img');
  await expect(sheet).toHaveAccessibleName('Book, page 5 of 5');
  await expect(preview).toContainText('Text match');
  await preview.getByLabel('Zoom').selectOption({ label: 'Fit page' });
  await preview.getByLabel('Checklist serial').selectOption({ label: 'UTLN-TEST' });
  await expect(sheet).toHaveAccessibleName('Book, page 2 of 5');
  await expect(preview.getByLabel('Zoom')).toHaveValue('page');
  const number = preview.getByLabel('Page number');
  await number.fill('4');
  await number.press('Enter');
  await expect(sheet).toHaveAccessibleName('Book, page 4 of 5');
  await expect(preview).not.toContainText('Text match');
  await preview.getByRole('button', { name: 'Find checklist' }).click();
  await expect(sheet).toHaveAccessibleName('Book, page 2 of 5');
  await preview.getByRole('button', { name: 'Close' }).click();
  expect(
    await page.evaluate(() =>
      window.__inventoryRequests
        .filter(({ params }) =>
          [
            '/books/pdf-content',
            '/books/prepare',
            '/books/generate',
            '/books/print-claim',
          ].includes(params.path),
        )
        .map(({ params }) => params.path),
    ),
  ).toEqual(['/books/pdf-content']);
});

test('Book checklist and aerial selection stay legible at a small workstation size @unattended', async ({
  page,
}) => {
  await page.setViewportSize({ width: 733, height: 532 });
  await page.goto('/');
  await openServiceWorkflow(page, 'Book Builder');
  const scope = page.getByRole('combobox', { name: 'Select by', exact: true });
  await scope.selectOption('aerial');
  const selection = page.getByLabel('Order or part numbers');
  await selection.fill('UTLN-TEST');
  await selection.press('Enter');
  await expect(page.getByRole('region', { name: 'Reviewed units' })).toBeVisible();
  await page.getByRole('button', { name: /Production checklist/ }).click();
  await expect(page.getByRole('checkbox', { name: 'Production checklist' })).toBeFocused();
  // Give the full Aerial part number label the same width as the selected serials.
  const field = (await selection.boundingBox())!;
  const picker = (await scope.boundingBox())!;
  const search = page.getByRole('button', { name: 'Search aerials', exact: true });
  expect(picker.width).toBeCloseTo(field.width, 0);
  expect((await search.boundingBox())!.x).toBeCloseTo(field.x, 0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('Book checklist shortcut reveals the option without changing the review @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await openServiceWorkflow(page, 'Book Builder');
  await page.getByLabel('Select Sales Order SO1', { exact: true }).check();
  const acknowledgement = page.getByLabel('I accept these warnings');
  await acknowledgement.check();
  const shortcut = page.getByRole('button', { name: /Production checklist/ });
  const option = page.getByRole('checkbox', { name: 'Production checklist', exact: true });
  await expect(shortcut).toContainText('On for aerials');
  await shortcut.press('Enter');
  await expect(option).toBeFocused();
  await expect(option).toHaveAccessibleDescription(/matching template/);
  await expect(acknowledgement).toBeChecked();
  await option.uncheck();
  await expect(shortcut).toContainText('Off');
  await expect(acknowledgement).not.toBeChecked();
  await expect(page.getByRole('button', { name: 'Build PDF' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Print', exact: true })).toBeDisabled();
  expect(
    await page.evaluate(() =>
      window.__inventoryRequests
        .filter(({ params }) => params.path === '/books/prepare')
        .map(({ params }) => JSON.parse(params.body).sections.checklist),
    ),
  ).toEqual([true, false]);
  await acknowledgement.check();
  await page.getByRole('button', { name: 'Build PDF' }).click();
  await expect(page.getByText('No production checklist is listed in this Book.')).toBeVisible();
  await expect(shortcut).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Preview checklist/ })).toHaveCount(0);
});

test('Book checklist stays selected after a failed preparation until explicitly cleared @unattended', async ({
  page,
}) => {
  await page.goto('/');
  await openServiceWorkflow(page, 'Book Builder');
  await holdOriginals(page);
  await page.getByLabel('Select Sales Order SO1', { exact: true }).check();
  await expect(page.getByRole('region', { name: 'Planned units' })).toBeVisible();
  await finishBookFiles(page, 'failed');
  await expect(page.getByRole('alert')).toContainText('If a template is missing');
  await expect(page.getByRole('button', { name: 'Build PDF' })).toHaveCount(0);
  await page.getByRole('button', { name: /Production checklist/ }).click();
  const option = page.getByRole('checkbox', { name: 'Production checklist' });
  await expect(option).toBeChecked();
  await option.uncheck();
  await expect(page.getByRole('region', { name: 'Reviewed units' })).toBeVisible();
  await expect(page.getByLabel('I accept these warnings')).not.toBeChecked();
  await expect(page.getByRole('button', { name: 'Build PDF' })).toBeDisabled();
});

test('Book checklist preview leaves unindexed pages browsable when only a longer serial matches @unattended', async ({
  page,
}) => {
  const list = await openRetainedBook(page, 'pdf', 'Production checklist TEST_0029');
  await page.setViewportSize({ width: 733, height: 532 });
  await list.getByRole('button', { name: /Preview.*TEST_002/ }).click();
  const preview = page.getByRole('dialog', { name: 'Production checklist preview' });
  await expect(preview).toContainText('No matching text');
  await expect(preview.getByRole('img')).toHaveAccessibleName('Book, page 1 of 5');
  const number = preview.getByLabel('Page number');
  await number.fill('99');
  await number.press('Enter');
  await expect(number).toHaveValue('1');
  await preview.getByRole('button', { name: 'Next page' }).press('Enter');
  await preview.getByLabel('Zoom').selectOption('200');
  await expect(preview.getByRole('img')).toHaveAccessibleName('Book, page 2 of 5');
  expect(
    await preview.evaluate(
      (el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight,
    ),
  ).toBe(true);
  const paper = preview.getByRole('region', { name: 'PDF pages' });
  expect(await paper.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  await paper.press('PageDown');
  await expect.poll(() => paper.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await expect(preview.getByRole('img')).toHaveAccessibleName('Book, page 2 of 5');
  await preview.getByLabel('Zoom').selectOption('page');
  await expect(preview.getByRole('img')).toBeVisible();
  expect(
    await paper.evaluate(
      (el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight,
    ),
  ).toBe(true);
});

test('Book checklist search can move past a repeated reference in a combined PDF @unattended', async ({
  page,
}) => {
  const list = await openRetainedBook(page, 'pdf', 'Production checklist UTLN-TEST');
  await list.getByRole('button', { name: /Preview.*UTLN-TEST/ }).click();
  const preview = page.getByRole('dialog');
  await expect(preview.getByRole('img')).toHaveAccessibleName('Book, page 2 of 5');
  const next = preview.getByRole('button', { name: 'Next match' });
  await expect(next).toBeVisible();
  await next.click();
  await expect(preview.getByRole('img')).toHaveAccessibleName('Book, page 5 of 5');
  await expect(preview.getByRole('button', { name: 'Find checklist' })).toBeVisible();
  expect(
    await page.evaluate(() =>
      window.__inventoryRequests.filter(({ params }) => params.path === '/books/pdf-content'),
    ),
  ).toHaveLength(1);
});

test('Book checklist preview closes if the service reports a different operator @unattended', async ({
  page,
}) => {
  const list = await openRetainedBook(page, 'print');
  await list.getByRole('button', { name: /Preview.*UTLN-TEST/ }).click();
  const preview = page.getByRole('dialog');
  await expect(preview.getByRole('img')).toBeVisible();
  await page.evaluate(() => {
    window.__inventoryScenario.changedIdentityPath = '/books/pdf-content';
  });
  await preview.getByLabel('Checklist serial').selectOption({ label: 'TEST_002 · Group 4' });
  await expect(page.getByRole('complementary', { name: 'Shared data warning' })).toContainText(
    'is unavailable',
  );
  await expect(preview).toHaveCount(0);
  await expect(list).toHaveCount(0);
});

test('Book checklist preview clears the previous page on an unverifiable original @unattended', async ({
  page,
}) => {
  const list = await openRetainedBook(page, 'print');
  await list.getByRole('button', { name: /Preview.*UTLN-TEST/ }).click();
  const preview = page.getByRole('dialog', { name: 'Production checklist preview' });
  await expect(preview.getByRole('img')).toBeVisible();
  await page.evaluate(() => {
    const content = window.__bookPreview!.content;
    const id = '4'.repeat(32);
    content[id] = 'A' + content[id].slice(1);
  });
  await preview.getByLabel('Checklist serial').selectOption({ label: 'TEST_002 · Group 4' });
  await expect(preview.getByRole('alert')).toContainText('Could not verify');
  await expect(preview.locator('canvas')).toHaveCount(0);
  await preview.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('button', { name: 'Print Book', exact: true })).toBeDisabled();
});

test('Book requires a new PDF confirmation whenever the printer choice changes @unattended', async ({
  page,
}) => {
  await openRetainedBook(page, 'print');
  const panel = page.getByRole('region', { name: 'Print Production Book' });
  const queue = panel.getByRole('combobox', { name: 'Printer', exact: true });
  const confirm = panel.getByRole('checkbox', {
    name: 'This printer supports direct PDF printing',
  });
  const submit = panel.getByRole('button', { name: 'Print Book', exact: true });
  await expect(queue.getByRole('option', { name: 'Book test printer' })).toBeAttached();
  for (let visit = 0; visit < 2; visit++) {
    await expect(queue).toHaveValue('');
    await expect(confirm).toBeDisabled();
    await expect(confirm).not.toBeChecked();
    await expect(submit).toBeDisabled();
    await queue.selectOption('Book test printer');
    await expect(confirm).toBeEnabled();
    await expect(confirm).not.toBeChecked();
    await expect(submit).toBeDisabled();
    await confirm.check();
    await queue.selectOption('');
  }
  await expect(confirm).toBeDisabled();
  await expect(confirm).not.toBeChecked();
  await expect(submit).toBeDisabled();
  const sends = await page.evaluate(() =>
    window.__inventoryRequests.filter(
      ({ method, params }) =>
        method === 'service.books.print.submit' || params.path === '/books/print-claim',
    ),
  );
  expect(sends).toEqual([]);
});

async function droppedBookPrint(page: Page) {
  await page.addInitScript(() => {
    const device = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const next = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const printers = [{ name: 'Bindery' }, { name: 'Receiving' }];
    const example = (window.__bookLoss = { sent: [], state: 'empty' } as NonNullable<
      Window['__bookLoss']
    >);
    window.__bookPrinting = (method, params) => {
      const { sent, state } = example;
      const head = (group_id: string, ordinal: number) => ({
        group_id,
        ordinal,
        revision: 1,
        admitted: false,
        packet_count: 0,
        attempted: 0,
        submitted: 0,
        uncertain: 0,
      });
      const reading = (request: Record<string, unknown>) => ({
        version: 1,
        ordinal: 1,
        revision: 1,
        remaining_cancelled: false,
        request,
        admitted: false,
        packets: [],
      });
      if (method.endsWith('.printers')) return state === 'removed' ? printers.slice(1) : printers;
      if (method.endsWith('.history')) {
        const heads =
          sent.length && ['received', 'wrong', 'newer'].includes(state)
            ? [head(String(sent[0].group_id), 1)]
            : [];
        if (state === 'newer') heads.push(head(next, 2));
        return {
          version: 1,
          device_id: state === 'device' ? next : device,
          selection: params,
          groups: heads,
        };
      }
      if (method.endsWith('.status')) {
        if (state === 'newer' && params.group_id === next)
          return {
            ...reading({
              ...sent[0],
              group_id: next,
              printer_name: 'Receiving',
              copies: 1,
              staple: 'None',
            }),
            ordinal: 2,
          };
        if (!sent.length || params.group_id !== sent[0].group_id)
          throw Error('Status for the wrong group');
        return reading(
          state === 'wrong' ? { ...sent[0], printer_name: 'Receiving', copies: 1 } : sent[0],
        );
      }
      if (method.endsWith('.submit')) {
        sent.push(structuredClone(params));
        if (sent.length === 1) throw Error('No reply from the printer');
        if (state === 'wrong-submit') return reading({ ...sent[0], copies: 3 });
        return reading(params);
      }
      throw Error('Unexpected print command');
    };
  });
  await openRetainedBook(page, 'print');
  const area = page.getByRole('region', { name: 'Print Production Book' });
  const queue = area.getByRole('combobox', { name: 'Printer', exact: true });
  const copies = area.getByRole('spinbutton', { name: 'Copies' });
  const confirm = area.getByLabel('This printer supports direct PDF printing');
  const first = area.getByRole('button', { name: 'Print Book', exact: true });
  await queue.selectOption('Bindery');
  await copies.fill('2');
  await area.getByLabel('Staple grouped sections').check();
  await confirm.check();
  await first.press('Enter');
  await expect(area.getByText(/No reply from the printer/)).toBeVisible();
  const sent = () => page.evaluate(() => window.__bookLoss!.sent);
  const stored = () =>
    page.evaluate(() =>
      Object.keys(localStorage)
        .filter((k) => k.endsWith(':book-print'))
        .map((k) => JSON.parse(localStorage.getItem(k)!)),
    );
  expect(await sent()).toMatchObject([
    { printer_name: 'Bindery', copies: 2, staple: 'StapleTopLeft' },
  ]);
  expect(await stored()).toEqual(await sent());
  const status = area.getByRole('button', { name: 'Check print status', exact: true });
  const retry = area.getByRole('button', { name: 'Send original request', exact: true });
  const pending = area.getByRole('group', { name: 'Waiting for print confirmation' });
  const state = async (value: string) =>
    page.evaluate((v) => {
      window.__bookLoss!.state = v;
    }, value);
  return { area, confirm, first, queue, copies, stored, sent, status, retry, pending, state };
}

test('Book keeps the original printer, copies and staple visible and retries only the same group @unattended', async ({
  page,
}) => {
  const { first, queue, stored, sent, status, retry, pending } = await droppedBookPrint(page);
  await expect(first).toHaveCount(0);
  await expect(queue).toHaveCount(0);
  await expect(pending).toContainText('Bindery');
  await expect(pending).toContainText('2 copies');
  await expect(pending).toContainText('Staple grouped sections');
  await expect(pending).toContainText('may print');
  await pending.screenshot({ path: test.info().outputPath('pending-wide.png') });
  await page.setViewportSize({ width: 800, height: 640 });
  expect(await pending.evaluate((n) => n.scrollWidth - n.clientWidth)).toBeLessThanOrEqual(1);
  await status.press('Enter');
  await expect(pending.getByText(/No matching print group/)).toBeVisible();
  expect(await sent()).toHaveLength(1);
  await expect(retry).toBeDisabled();
  await pending.getByRole('checkbox', { name: /confirm.*Bindery/i }).check();
  await expect(retry).toBeEnabled();
  await pending.screenshot({ path: test.info().outputPath('pending-narrow.png') });
  await retry.press('Enter');
  await expect(pending).toHaveCount(0);
  const requests = await sent();
  expect(requests).toHaveLength(2);
  expect(requests[1]).toEqual(requests[0]);
  expect(await stored()).toEqual([]);
});

test('Book checks the saved group even if a newer group exists and ignores a mismatched status @unattended', async ({
  page,
}) => {
  const { area, pending, state, sent, status, stored } = await droppedBookPrint(page);
  await state('wrong');
  await status.click();
  await expect(area.getByText(/different.*request/i)).toBeVisible();
  expect(await stored()).toEqual(await sent());
  await state('newer');
  await status.click();
  await expect(pending).toHaveCount(0);
  await expect(area.getByText(/0 submitted/)).toBeVisible();
  const resume = area.getByRole('button', { name: 'Continue unstarted groups' });
  await expect(resume).toHaveCount(0);
  await status.click();
  await expect(resume).toBeEnabled();
  await expect(area).toContainText('Receiving · 1 copy · No staples');
  const message = page.waitForEvent('dialog').then(async (box) => {
    const prompt = box.message();
    await box.dismiss();
    return prompt;
  });
  await resume.press('Enter');
  expect(await message).toContain('Receiving · 1 copy · No staples');
  expect(
    await page.evaluate(() =>
      window.__inventoryRequests.filter((row) => row.method === 'service.books.print.resume'),
    ),
  ).toEqual([]);
  expect(await sent()).toHaveLength(1);
  expect(await stored()).toEqual([]);
});

test('Book cannot send an uncertain request through a different device, missing printer or changed output @unattended', async ({
  page,
}) => {
  const { area, pending, state, sent, retry, status, stored } = await droppedBookPrint(page);
  for (const mode of ['device', 'removed']) {
    await state(mode);
    await status.click();
    await expect(pending).toContainText(mode === 'device' ? 'original device' : 'unavailable');
    await expect(retry).toBeDisabled();
  }
  await state('empty');
  await status.click();
  await expect(pending.getByText(/No matching print group/)).toBeVisible();
  const confirm = pending.getByRole('checkbox', { name: /confirm.*Bindery/i });
  await confirm.check();
  await expect(retry).toBeEnabled();
  await page.evaluate(() => {
    window.__printerFeatures = 'no-staple';
  });
  await retry.click();
  await expect(retry).toBeDisabled();
  await expect(area.getByText(/Unavailable on this queue.*stapling/i)).toBeVisible();
  expect(await sent()).toHaveLength(1);
  expect(await stored()).toEqual(await sent());
  await state('received');
  await status.click();
  await expect(pending).toHaveCount(0);
  expect(await stored()).toEqual([]);
  expect(await sent()).toHaveLength(1);
});

test('Book reads a late receipt before sending and preserves a mismatched retry @unattended', async ({
  page,
}) => {
  const { area, pending, state, sent, retry, status, stored } = await droppedBookPrint(page);
  const confirm = pending.getByRole('checkbox', { name: /confirm.*Bindery/i });
  await status.click();
  await confirm.check();
  await expect(retry).toBeEnabled();
  await state('wrong-submit');
  await retry.press('Enter');
  await expect(area.getByText(/different.*request/i)).toBeVisible();
  await expect(retry).toBeDisabled();
  const attempts = await sent();
  expect(attempts).toHaveLength(2);
  expect(attempts[0]).toEqual(attempts[1]);
  expect(await stored()).toEqual([attempts[0]]);
  await state('empty');
  await status.click();
  await confirm.check();
  await expect(retry).toBeEnabled();
  await state('received');
  await retry.press('Enter');
  await expect(pending).toHaveCount(0);
  expect(await stored()).toEqual([]);
  expect(await sent()).toEqual(attempts);
});

test('Book never sends a different request swapped into storage after the operator checks it @unattended', async ({
  page,
}) => {
  const { area, pending, retry, status, sent, stored } = await droppedBookPrint(page);
  await status.click();
  await pending.getByRole('checkbox', { name: /confirm.*Bindery/i }).check();
  await expect(retry).toBeEnabled();
  const [original] = await sent();
  const moved = { ...original, printer_name: 'Receiving', copies: 1 };
  await page.evaluate((data) => {
    const k = Object.keys(localStorage).find((key) => key.endsWith(':book-print'))!;
    localStorage.setItem(k, JSON.stringify(data));
  }, moved);
  await retry.click();
  await expect(area.getByText(/saved print request changed/i)).toBeVisible();
  await expect(pending).toContainText('Bindery');
  expect(await stored()).toEqual([moved]);
  expect(await sent()).toEqual([original]);
});

test('Book keeps a pending print on its original settings when returning through history @unattended', async ({
  page,
}) => {
  const { area, pending, retry, sent, stored } = await droppedBookPrint(page);
  const [request] = await stored();
  await openServiceWorkflow(page, 'Inventory');
  await expect(area).toHaveCount(0);
  await openServiceWorkflow(page, 'Book Builder');
  const entry = page.getByRole('button', { name: 'Book history', exact: true });
  await expect(entry).toBeVisible();
  if (!(await area.isVisible())) {
    if ((await entry.getAttribute('aria-expanded')) !== 'true') await entry.click();
    await page.getByLabel('Reopen a Book job').fill(request.selection.job_id);
    await page.getByRole('button', { name: 'Open job', exact: true }).click();
  }
  await expect(pending).toContainText('Bindery');
  await expect(pending).toContainText('2 copies');
  await expect(pending).toContainText('Staple grouped sections');
  await expect(retry).toBeDisabled();
  expect(await stored()).toEqual([request]);
  expect(await sent()).toEqual([request]);
});
