import { expect, test, type Page } from '@playwright/test';
import { button, home, nav } from './guideMovie';
import { registerLeanFixture } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';

import { routeDesktopTranslation, type Command } from './procedureTranslationFixture';

async function fixture(page: Page, delay = false, extra = false) {
  let data = false;
  let downloads = 0;
  const calls: Command[] = [];
  let release: (() => void) | undefined;
  await pilotFor(page, ['procedures']);
  await registerLeanFixture(page);
  await page.exposeFunction('__translationFixture', async (command: Command) => {
    calls.push(command);
    if (command.action === 'language_status') {
      return {
        supported: extra,
        available: data,
        completed: data ? 2960113496 : 5000000,
        bytes: 2960113496,
      };
    }
    if (command.action === 'get_languages') {
      downloads++;
      if (downloads === 1) {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return { available: false };
      }
      if (downloads === 2) throw Error('translation-pack-invalid');
      data = true;
      return { available: true };
    }
    if (command.action === 'availability')
      return {
        available:
          command.source === 'en' && (command.target === 'es' || (command.target === 'de' && data)),
      };
    if (command.action === 'cancel') {
      release?.();
      return null;
    }
    if (delay)
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    if (command.target === 'de') {
      const terms: Record<string, string> = {
        'Check A-12 at 5 mm.': 'Abstand A-12 bei 5 mm prüfen.',
        'Wear gloves.': 'Handschuhe tragen.',
        'Marks aligned.': 'Markierungen ausgerichtet.',
        Inspect: 'Prüfen',
      };
      return { translations: command.texts.map((s) => terms[s] ?? s) };
    }
    const words: Record<string, string> = {
      'Check A-12 at 5 mm.': 'Revisar A-12 a 50 mm.',
      'Wear gloves.': 'Usar guantes.',
      'Marks aligned.': 'Marcas alineadas.',
      Inspect: 'Inspeccionar',
    };
    return { translations: command.texts.map((text) => words[text] ?? text) };
  });
  await home(page);
  await routeDesktopTranslation(page);
  await nav(page, 'Procedures').click();
  const area = page.locator('.lean-area').first();
  await button(area, 'New procedure').click();
  const step = area.getByRole('region', { name: 'Step 1', exact: true });
  await step.getByRole('textbox', { name: 'Step title', exact: true }).fill('Inspect');
  await step.getByRole('textbox', { name: 'Instruction', exact: true }).fill('Check A-12 at 5 mm.');
  await step.getByRole('textbox', { name: 'Expected result', exact: true }).fill('Marks aligned.');
  await step.getByRole('textbox', { name: /^Warning/ }).fill('Wear gloves.');
  await button(area, 'Add language').click();
  const language = area.getByRole('combobox', { name: 'Translation language', exact: true });
  await language.fill('Espanol');
  await language.press('Enter');
  await expect(area.getByLabel('Translation code')).toHaveValue('es');
  const fields = area.locator('.sop-language-fields');
  const prepare = area.getByRole('button', { name: /^Translate blank fields to / });
  await expect(prepare).toBeEnabled();
  return { area, fields, calls, language, prepare };
}

test('Procedure translation · verify corrections and warnings before applying individual fields @unattended', async ({
  page,
}) => {
  const { area, fields, calls, prepare } = await fixture(page);
  await fields.getByRole('textbox', { name: 'Step title', exact: true }).fill('Título manual');
  expect(calls.every((command) => command.action === 'availability')).toBe(true);
  await prepare.click();
  const selection = (field: string) =>
    area.getByRole('checkbox', { name: 'Use Step 1 · ' + field, exact: true });
  const proposed = (field: string) =>
    area.getByRole('textbox', { name: 'Proposed Step 1 · ' + field, exact: true });
  await expect(selection('Instruction')).toBeDisabled();
  await expect(proposed('Instruction')).toHaveValue('Revisar A-12 a 50 mm.');
  await expect(fields.getByRole('textbox', { name: 'Instruction', exact: true })).toHaveValue('');
  const job = calls.find((command) => command.action === 'translate');
  expect(job).toMatchObject({
    source: 'en',
    target: 'es',
    texts: ['Wear gloves.', 'Check A-12 at 5 mm.', 'Marks aligned.'],
  });
  await proposed('Instruction').fill('Revisar A-12 a 5 mm.');
  await selection('Instruction').check();
  await proposed('Instruction').fill('Comprobar A-12 a 5 mm.');
  await expect(selection('Instruction')).not.toBeChecked();
  await selection('Instruction').check();
  await selection('Warning').check();
  await button(area, 'Add reviewed translations to draft').click();
  await expect(fields.getByRole('textbox', { name: 'Instruction', exact: true })).toHaveValue(
    'Comprobar A-12 a 5 mm.',
  );
  await expect(fields.getByRole('textbox', { name: 'Warning', exact: true })).toHaveValue(
    'Usar guantes.',
  );
  await expect(fields.getByRole('textbox', { name: 'Step title', exact: true })).toHaveValue(
    'Título manual',
  );
  await expect(fields.getByRole('textbox', { name: 'Expected result', exact: true })).toHaveValue(
    '',
  );
  expect(
    await page.evaluate(() =>
      window.__inventoryRequests.some((r) => r.params.path === '/lean/save-procedure'),
    ),
  ).toBe(false);
});

test('Procedure translation · cancel an isolated request and explain an unsupported pair @unattended', async ({
  page,
}) => {
  const { area, fields, language, prepare, calls } = await fixture(page, true);
  await prepare.click();
  await expect.poll(() => calls.filter((c) => c.action === 'translate').length).toBe(1);
  await button(area, 'Cancel generation').click();
  await expect.poll(() => calls.filter((c) => c.action === 'cancel').length).toBe(1);
  const request = calls.find((c) => c.action === 'translate');
  expect(calls.find((c) => c.action === 'cancel')).toEqual({ action: 'cancel', id: request?.id });
  await expect(fields.getByRole('textbox', { name: 'Instruction', exact: true })).toHaveValue('');
  await expect(button(area, 'Add reviewed translations to draft')).toHaveCount(0);
  await language.fill('Deutsch');
  await language.press('Enter');
  await expect(area.getByLabel('Translation code')).toHaveValue('de');
  await expect(prepare).toBeDisabled();
  await expect(
    area.getByText(/No ready browser translator or approved offline pack/),
  ).toBeVisible();
  await expect(button(area, 'Reuse approved translations')).toBeEnabled();
});

test('Procedure translation · choose optional language data, cancel, retry and review a measured value @unattended', async ({
  page,
}) => {
  const { area, fields, language, prepare, calls } = await fixture(page, false, true);
  const download = button(area, 'Download language pack');
  await expect(download).toHaveCount(0);
  await language.fill('Deutsch');
  await language.press('Enter');
  await expect(area.getByLabel('Translation code')).toHaveValue('de');
  await expect(download).toBeVisible();
  await expect(area.getByText(/GB to this computer from Hugging Face/)).toBeVisible();
  expect(calls.some((c) => c.action === 'get_languages' || c.action === 'translate')).toBe(false);
  await download.click();
  await expect(area.getByRole('progressbar', { name: 'Downloading languages' })).toBeVisible();
  await button(area, 'Cancel download').click();
  await expect(
    area.getByText('The download was canceled. Your draft has not changed.'),
  ).toBeVisible();
  const first = calls.find((c) => c.action === 'get_languages');
  expect(first).toEqual({ action: 'get_languages', consent: true, id: expect.any(String) });
  expect(calls.find((c) => c.action === 'cancel')).toEqual({ action: 'cancel', id: first?.id });
  await download.click();
  await expect(
    area.getByRole('alert').filter({ hasText: /did not pass verification/ }),
  ).toBeVisible();
  await download.click();
  await expect(prepare).toBeEnabled();
  await expect(download).toHaveCount(0);
  expect(calls.some((c) => c.action === 'translate')).toBe(false);
  await prepare.click();
  await button(area, 'Select plain titles and choices').click();
  const box = (name: string) =>
    area.getByRole('checkbox', { name: 'Use Step 1 · ' + name, exact: true });
  await expect(box('Title')).toBeChecked();
  await expect(box('Warning')).not.toBeChecked();
  await expect(box('Instruction')).not.toBeChecked();
  await expect(box('Expected result')).not.toBeChecked();
  await box('Instruction').check();
  await button(area, 'Add reviewed translations to draft').click();
  await expect(fields.getByRole('textbox', { name: 'Instruction', exact: true })).toHaveValue(
    'Abstand A-12 bei 5 mm prüfen.',
  );
  await expect(fields.getByRole('textbox', { name: 'Warning', exact: true })).toHaveValue('');
});
