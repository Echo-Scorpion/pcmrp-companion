import { expect, test, type Locator, type Page } from '@playwright/test';
import { button, home, nav } from './guideMovie';
import { leanGuideHandler } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';
import type { ProcedureResponse, SaveProcedure } from '../../src/service/generated/types.gen';

import {
  routeDesktopTranslation,
  type Command,
  type DesktopTranslation,
} from './procedureTranslationFixture';

async function translatedApproval(page: Page, failFrench = false, desktop?: DesktopTranslation) {
  const base = leanGuideHandler();
  const saves: SaveProcedure[] = [];
  const signed: string[] = [];
  const calls: string[] = [];
  await pilotFor(page, ['procedures']);
  await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
    const request = JSON.parse(raw);
    if (command) signed.push(path);
    if (path === '/lean/save-procedure' && command) {
      saves.push(request);
      return {
        status: 200,
        data: {
          contract: 'companion-v1',
          context: request.expected_context,
          outcome: 'draft',
          reference: 'INS-10',
          revision: '4',
        },
      };
    }
    const reply = base(path, raw, command);
    if (path !== '/lean/procedure' || request.procedure_id !== 'INS-10') return reply;
    const detail = structuredClone(reply.data) as unknown as ProcedureResponse;
    detail.content.translations!.push({
      language: 'fr',
      title: 'Vérifier le jeu',
      steps: [
        {
          title: 'Identifier',
          instruction: 'Vérifiez le numéro sur la boîte.',
          expected: 'CLIP-24 est visible.',
          warning: 'Mettez de côté les pièces non marquées.',
        },
        {
          title: 'Mesurer',
          instruction: 'Mesurez la distance intérieure.',
          expected: '12 à 14 mm',
        },
      ],
    });
    for (const row of [detail.selected, detail.current, detail.latest])
      if (row) row.languages = ['en', 'es', 'fr'];
    if (request.revision === '4' && saves[0]) {
      detail.content = saves[0].content;
      detail.selected = detail.latest = {
        ...detail.selected,
        revision: '4',
        status: 'draft',
        approvals: 0,
      };
    }
    return { status: 200, data: detail };
  });
  await page.exposeFunction('__localTranslation', (lang: string, text: string) => {
    calls.push(lang + ': ' + text);
    if (lang === 'fr' && failFrench) {
      failFrench = false;
      throw Error('Isolated translation failure');
    }
    return lang === 'es' ? 'Use guantes.' : 'Portez des gants.';
  });
  await home(page);
  if (desktop) {
    await page.exposeFunction('__translationFixture', desktop);
    await routeDesktopTranslation(page);
  } else
    await page.evaluate(() => {
      const app = window as unknown as {
        __localTranslation: (target: string, text: string) => Promise<string>;
      };
      Object.defineProperty(window, 'Translator', {
        configurable: true,
        value: {
          availability: async () => 'available',
          create: async ({ targetLanguage }: { targetLanguage: string }) => ({
            translate: (input: string) => app.__localTranslation(targetLanguage, input),
            destroy: () => undefined,
          }),
        },
      });
    });
  await nav(page, 'Procedures').click();
  const area = page.locator('.lean-area').first();
  await button(area, 'Verify clip spacing').click();
  await button(area, 'Translate procedure').click();
  await expect(area.getByLabel('Translation code')).toHaveValue('es');
  const choices = area.getByRole('group', { name: 'Translate on save', exact: true });
  for (const name of ['Spanish', 'French']) {
    const box = choices.getByRole('checkbox', { name, exact: true });
    await expect(box).not.toBeChecked();
    await box.check();
  }
  await button(area, 'Source · English').click();
  const first = area.getByRole('region', { name: 'Step 1', exact: true });
  await first.getByRole('textbox', { name: /^Warning/ }).fill('Wear gloves.');
  await area.getByLabel('What changed?').fill('Update handling precautions.');
  expect(calls).toEqual([]);
  const review = page.getByRole('dialog', { name: 'Review translations before saving' });
  const use = review.getByRole('checkbox', { name: 'Use Step 1 · Warning', exact: true });
  const text = review.getByRole('textbox', { name: 'Proposed Step 1 · Warning', exact: true });
  return {
    area,
    review,
    saves,
    signed,
    calls,
    text,
    use,
    apply: button(review, 'Add reviewed translations to draft'),
  };
}

test('Procedure translation on save · compare two warnings before one private revision @unattended', async ({
  page,
}) => {
  const { area, signed, calls, review, text, use, apply, saves } = await translatedApproval(page);
  await button(area, 'Save draft').click();
  await expect(text).toHaveValue('Use guantes.');
  await expect(review.getByText('Set aside any unmarked part.', { exact: true })).toBeVisible();
  await expect(
    review.getByText('Aparte las piezas sin identificar.', { exact: true }),
  ).toBeVisible();
  await expect(use).not.toBeChecked();
  await expect(apply).toBeDisabled();
  await text.fill('Póngase guantes.');
  await use.check();
  await expect(apply).toBeDisabled();
  await review.getByRole('button', { name: /^French/ }).click();
  await expect(text).toHaveValue('Portez des gants.');
  await expect(use).not.toBeChecked();
  await use.check();
  await apply.click();
  await expect(review).toHaveCount(0);
  expect(signed).toEqual([]);
  await button(area, 'Save draft').click();
  await expect(area.getByText('INS-10 · Revision 4 · draft', { exact: true })).toBeVisible();
  expect(signed).toEqual(['/lean/save-procedure']);
  expect(calls).toEqual(['es: Wear gloves.', 'fr: Wear gloves.']);
  expect(saves[0]).toMatchObject({ expected_status: 'approved', expected_revision: '3' });
  const [spanish, french] = saves[0].content.translations!;
  expect([spanish, french].every((x) => x.auto_translate_on_save)).toBe(true);
  expect(spanish.steps[0].warning).toBe('Póngase guantes.');
  expect(french.steps[0].warning).toBe('Portez des gants.');
  expect(french.steps[1].instruction).toBe('Mesurez la distance intérieure.');
  await expect(button(area, 'Translate procedure')).toHaveCount(0);
  await button(area, 'Create revision').click();
  await expect(
    area.getByRole('group', { name: 'Translate on save' }).getByRole('checkbox', { checked: true }),
  ).toHaveCount(2);
  await button(area, 'Spanish').click();
  await expect(
    area.locator('.sop-language-fields').getByRole('textbox', { name: 'Warning', exact: true }),
  ).toHaveValue('Póngase guantes.');
});

test('Procedure translation on save · recover one unavailable model without losing another correction @unattended', async ({
  page,
}) => {
  const { area, review, signed, calls, apply, text, use } = await translatedApproval(page, true);
  await button(area, 'Save draft').click();
  await expect(text).toHaveValue('Use guantes.');
  await text.fill('Lleve guantes.');
  await use.check();
  await review.getByRole('button', { name: /^French/ }).click();
  await expect(use).toBeDisabled();
  await expect(waitForProposal(review, text, 5_000)).rejects.toThrow(
    'The result could not be verified for review.',
  );
  await button(review, 'Retry').click();
  await expect(text).toHaveValue('Portez des gants.');
  await use.check();
  await review.getByRole('button', { name: /^Spanish/ }).click();
  await expect(text).toHaveValue('Lleve guantes.');
  await expect(use).toBeChecked();
  await expect(apply).toBeEnabled();
  expect(calls).toEqual(['es: Wear gloves.', 'fr: Wear gloves.', 'fr: Wear gloves.']);
  await page.keyboard.press('Escape');
  await expect(review).toHaveCount(0);
  await button(area, 'Spanish').click();
  await expect(
    area.locator('.sop-language-fields').getByRole('textbox', { name: 'Warning', exact: true }),
  ).toHaveValue('Aparte las piezas sin identificar.');
  expect(signed).toEqual([]);
});

async function waitForProposal(review: Locator, text: Locator, timeout: number) {
  // A missing pack is recoverable. The timeout and failed verification leave a blank
  // manual field, so waiting for a nonempty proposal alone can consume the whole test.
  const terminal = review.getByRole('alert').filter({
    hasText: /The local model timed out\.|The result could not be verified for review\./,
  });
  let problem: string | undefined;
  await expect
    .poll(
      async () => {
        [problem] = await terminal.allTextContents();
        if (problem) return true;
        return text.evaluateAll((fields) =>
          fields.some(
            (field) =>
              (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) &&
              /\S/.test(field.value),
          ),
        );
      },
      { timeout },
    )
    .toBe(true);
  if (problem) throw Error(problem);
  await expect(text).toHaveValue(/\S/);
}

test('Procedure translation on save · terminal model messages end the proposal wait @unattended', async ({
  page,
}) => {
  const review = page.getByRole('dialog');
  const text = review.getByRole('textbox');
  for (const issue of [
    'The local model timed out. Try again or enter the text by hand.',
    'The result could not be verified for review. Try again or enter it by hand.',
  ]) {
    await page.setContent(
      `<div role="dialog"><div role="alert"><span>${issue}</span><button>Retry</button></div>
        <textarea></textarea></div>`,
    );
    await expect(waitForProposal(review, text, 2_000)).rejects.toThrow(issue);
  }
  await page.setContent(
    `<div role="dialog"><div role="alert">
      The on-device translator for en to fr is unavailable.
      No ready browser translator or approved offline pack was found.
      Use an approved reference or enter text by hand.<button>Retry</button></div>
      <textarea>Portez des gants.</textarea></div>`,
  );
  await waitForProposal(review, text, 2_000);
});

test('Procedure translation on save · clean only the owned rehearsal copy after a stopped worker @unattended', async () => {
  const { createRehearsalFolder } = await import('./procedureOfflineLanguages');
  const { mkdir, writeFile, readFile, unlink, lstat } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const { randomUUID } = await import('node:crypto');
  const own = await createRehearsalFolder();
  const sibling = await createRehearsalFolder();
  const root = join(own.temporary, 'companion-translation-test-' + randomUUID());
  const name = 'madlad400-aa32bbdeba7880eff2096ec044cb155a340a9400';
  const pack = join(root, name);
  const recognized = join(pack, 'config.json');
  const unexpected = join(pack, 'other.txt');
  const witness = join(sibling.temporary, 'keep.txt');
  let removed = false;
  try {
    await mkdir(root);
    await mkdir(pack);
    for (const path of [recognized, unexpected, witness, pack + '.lock', pack + '.partial']) {
      await writeFile(path, 'fixture', { flag: 'wx' });
    }
    await expect(own.release()).rejects.toThrow();
    for (const path of [recognized, unexpected, witness, pack + '.lock', pack + '.partial'])
      expect(await readFile(path, 'utf8')).toBe('fixture');
    await unlink(unexpected);
    expect(await own.release()).toBe(true);
    removed = true;
    await expect(lstat(own.temporary)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(witness, 'utf8')).toBe('fixture');
  } finally {
    await unlink(witness);
    expect(await sibling.release()).toBe(false);
    if (!removed) {
      await unlink(unexpected).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
      });
      await own.release();
    }
  }
});

const transferWaits = {
  spanish: 115_000,
  cancelProgress: 25_000,
  download: 420_000,
  french: 340_000,
};

// A published SOP can already have every field translated. An author editing
// one warning should not have to delete a correction to access language data.
async function reviseWithDownload(page: Page, desktop: DesktopTranslation, real = false) {
  const commands: Command[] = [];
  const { area, review, saves, signed, text, use, apply } = await translatedApproval(
    page,
    false,
    (command, expected) => {
      commands.push(command);
      return desktop(command, expected);
    },
  );
  const downloads = () => commands.filter((v) => v.action === 'get_languages');
  const translated = () => commands.filter((v) => v.action === 'translate').map((v) => v.target);
  const spanish = review.getByRole('button', { name: /^Spanish/ });
  const french = review.getByRole('button', { name: /^French/ });
  const install = button(review, 'Download language pack');
  const generated = async (timeout: number) => {
    await waitForProposal(review, text, real ? timeout : 5000);
    await expect(text).not.toHaveValue('Wear gloves.');
    await expect(use).not.toBeChecked();
    await expect(apply).toBeDisabled();
  };
  await button(area, 'Save draft').click();
  await generated(transferWaits.spanish);
  await expect(install).toHaveCount(0);
  await text.fill('No use guantes.');
  await expect(
    review.getByText(
      'Check the negative instruction. The proposed wording may reverse its meaning.',
    ),
  ).toBeVisible();
  await expect(use).toBeDisabled();
  await text.fill('Póngase guantes.');
  await use.check();
  await french.click();
  await expect(
    review.getByText(/Download 2\.96 GB to this computer from Hugging Face/),
  ).toBeVisible();
  await expect(use).toBeDisabled();
  expect(downloads()).toEqual([]);
  expect(translated()).toEqual(['es']);
  await install.click();
  await expect(spanish).toBeDisabled();
  await expect(button(review, 'Retry')).toBeDisabled();
  await expect
    .poll(
      async () =>
        Number(
          await review
            .getByRole('progressbar', { name: 'Downloading languages' })
            .getAttribute('value'),
        ),
      { timeout: real ? transferWaits.cancelProgress : 5000 },
    )
    .toBeGreaterThan(9_905_167);
  await button(review, 'Cancel download').click();
  await expect(
    review.getByText('The download was canceled. Your draft has not changed.'),
  ).toBeVisible();
  const first = downloads()[0];
  expect(first).toEqual({ action: 'get_languages', consent: true, id: expect.any(String) });
  expect(commands.find((v) => v.action === 'cancel')).toEqual({ action: 'cancel', id: first.id });
  expect(signed).toEqual([]);
  await spanish.click();
  await expect(text).toHaveValue('Póngase guantes.');
  await expect(use).toBeChecked();
  await french.click();
  await install.click();
  if (real) {
    // A debug build independently hashes the full 2.96 GB during staging,
    // before acceptance and once more when the language is used. Check
    // progress and subsequent model inference against separate deadlines.
    const progress = review.getByRole('progressbar', { name: 'Downloading languages' });
    await expect(progress).toBeVisible();
    await expect(progress).toHaveCount(0, { timeout: transferWaits.download });
    await expect(install).toHaveCount(0);
  }
  await generated(transferWaits.french);
  expect(downloads()).toHaveLength(2);
  expect(downloads()[1]).toEqual({
    action: 'get_languages',
    consent: true,
    id: expect.any(String),
  });
  expect(downloads()[1].id).not.toBe(first.id);
  expect(translated()).toEqual(['es', 'fr']);
  await text.fill('Mettez vos gants.');
  await use.check();
  await expect(apply).toBeEnabled();
  await text.fill('Portez des gants.');
  await expect(use).not.toBeChecked();
  await expect(apply).toBeDisabled();
  await use.check();
  await apply.click();
  expect(signed).toEqual([]);
  await button(area, 'Save draft').click();
  await expect(area.getByText('INS-10 · Revision 4 · draft', { exact: true })).toBeVisible();
  expect(signed).toEqual(['/lean/save-procedure']);
  const [es, fr] = saves[0].content.translations!;
  expect(es.steps[0].warning).toBe('Póngase guantes.');
  expect(fr.steps[0].warning).toBe('Portez des gants.');
  expect(fr.steps[1].instruction).toBe('Mesurez la distance intérieure.');
}

test('Procedure translation on save · opt in to missing languages on a fully translated revision @unattended', async ({
  page,
}) => {
  let requests = 0,
    available = false;
  let cancel: (() => void) | undefined;
  await reviseWithDownload(page, async (command) => {
    switch (command.action) {
      case 'availability':
        return { available: command.target === 'es' || available };
      case 'language_status':
        return {
          supported: true,
          available,
          bytes: 2_960_113_496,
          completed: requests ? 10_036_239 : 0,
        };
      case 'get_languages':
        if (++requests === 1)
          await new Promise<void>((resolve) => {
            cancel = resolve;
          });
        else available = true;
        return { available };
      case 'cancel':
        cancel?.();
        return null;
      case 'translate':
        return { translations: [command.target === 'es' ? 'Use guantes.' : 'Portez des gants.'] };
    }
  });
});

if (process.env.COMPANION_TEST_TRANSFER === '1') {
  const transfer = test.extend<{ offlineLanguages: DesktopTranslation }>({
    offlineLanguages: [
      async ({ page: _page }, use) => {
        // Playwright releases use() during teardown, even when the test body times out.
        const { withOfflineLanguages } = await import('./procedureOfflineLanguages');
        await withOfflineLanguages(use);
      },
      { scope: 'test', timeout: 60_000 },
    ],
  });

  transfer(
    'Procedure translation on save · real pinned transfer and recovery @unattended',
    async ({ page, offlineLanguages }) => {
      // Allow two minutes for navigation and review in addition to the four independent waits.
      transfer.setTimeout(Object.values(transferWaits).reduce((sum, ms) => sum + ms, 120_000));
      await reviseWithDownload(page, offlineLanguages, true);
    },
  );
}
