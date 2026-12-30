import { expect, type Locator } from '@playwright/test';
import { button, home, nav, type GuideStory } from './guideMovie';
import { attachPracticeDiagram, practiceSop, registerLeanFixture } from './leanGuideFixture';

export const filmStationAuthorCourse: GuideStory = async (film, page) => {
  await registerLeanFixture(page);
  await home(page);
  const area = page.locator('.lean-area');
  const action = (name: string) => button(area, name);
  const named = (name: string, scope = area) => scope.getByLabel(name, { exact: true });
  const box = (name: string, scope = area) => scope.getByRole('textbox', { name, exact: true });
  const exact = (text: string, scope = area) => scope.getByText(text, { exact: true });
  const tick = (name: RegExp) => area.getByRole('checkbox', { name }).locator('..');
  const choose = async (locator: Locator, value: string) => {
    await locator.selectOption(value);
    await film.show(locator);
  };
  const step = (number: number) =>
    area.getByRole('region', { name: 'Step ' + number, exact: true });
  const dialog = page.getByRole('dialog');
  const author = area.locator('.sop-language-fields');
  const cover = area.getByRole('region', { name: 'Cover notes', exact: true });
  const translated = (source: string) =>
    author
      .locator('.sop-translation')
      .filter({ has: page.getByText(source, { exact: true }) })
      .getByRole('textbox');
  const language = area.getByRole('combobox', { name: 'Language', exact: true });
  const preview = area.locator('.sop-preview');
  const clip = {
    title: 'Match the clip',
    instruction: 'Check the part number on the bin label.',
    expected: 'The label reads CLIP-24.',
    warning: 'Set aside any unmarked part.',
  };
  const es = {
    title: 'Preparar la guía para CLIP-24',
    step: 'Alinear las marcas azules',
    warning: 'Deténgase si falta alguna marca azul.',
    instruction: 'Alinee las marcas azules de la guía y la corredera.',
    expected: 'Las marcas forman una sola línea recta.',
    alt: 'Las marcas azules de la guía y la corredera están alineadas.',
  };
  const warning = 'Stop if either blue mark is missing.';
  const notes = 'Match the blue marks. Line up the fixture and slide before using CLIP-24.';

  film.chapter('Read the old note first');
  await film.click(nav(page, 'Procedures'));
  await film.show(named('Find procedures'));
  await film.fill(named('Find procedures'), 'CLIP-24');
  await film.show(action('Verify clip spacing'));
  await film.click(action('New procedure'));
  await film.fill(named('Procedure ID'), practiceSop.procedure_id);
  await film.fill(named('Title'), 'Set up the CLIP-24 fixture');
  await film.fill(named('Station'), practiceSop.station);
  await film.fill(named('Part number (optional)'), 'CLIP-24');
  await expect(named('Source language code')).toHaveValue('en');
  await film.show(named('Source language code'));

  film.chapter('Import the useful sentence');
  await film.click(action('Import files'));
  await dialog
    .locator('input[type=file]')
    .setInputFiles({ name: 'bay-4.txt', mimeType: 'text/plain', buffer: Buffer.from(notes) });
  await film.show(dialog.locator('select').filter({ hasText: 'bay-4.txt' }));
  await film.fill(named('Step title', dialog), practiceSop.step.title);
  await film.fill(named('Instruction', dialog), practiceSop.step.instruction);
  await film.fill(named('Expected result', dialog), practiceSop.step.expected);
  await film.click(button(dialog, 'Review 1 step'));
  await expect(button(dialog, 'Add 1 step to draft')).toBeDisabled();
  await film.show(dialog.getByLabel(/I checked/).locator('..'));
  await film.click(dialog.getByLabel(/I checked/).locator('..'));
  await film.click(button(dialog, 'Add 1 step to draft'));

  film.chapter('Show what a pass looks like');
  await film.show(box('Instruction', step(1)));
  await film.fill(box('Warning (optional)', step(1)), practiceSop.step.warning);
  await film.show(box('Expected result', step(1)));
  await attachPracticeDiagram(named('Photo', step(1)));
  await film.show(step(1).locator('.lean-photo-field'));
  await film.fill(box('Image description', step(1)), practiceSop.alt);
  await film.click(
    step(1)
      .getByRole('checkbox', { name: /Critical step/ })
      .locator('..'),
  );
  await expect(step(1).getByRole('combobox', { name: 'Required check' })).toHaveValue('pass');
  await film.show(step(1).getByRole('combobox', { name: 'Required check' }));
  await film.show(
    step(1)
      .getByRole('checkbox', { name: /Require a photo/ })
      .locator('..'),
  );

  film.chapter('Add the bin label check');
  await film.click(action('Add step'));
  await film.fill(box('Step title', step(2)), clip.title);
  await film.fill(box('Warning (optional)', step(2)), clip.warning);
  await film.fill(box('Instruction', step(2)), clip.instruction);
  await film.fill(box('Expected result', step(2)), clip.expected);
  await choose(step(2).getByRole('combobox', { name: 'Required check' }), 'pass');
  await film.click(area.getByRole('button', { name: /1 Match the blue marks/ }));

  film.chapter('Keep the cover accurate');
  await film.click(exact('Print settings for this revision'));
  await film.click(tick(/Add cover sheet/));
  await film.fill(box('Purpose notes', cover), 'Use the Bay 4 fixture with the left slide.');
  await film.click(button(cover, 'Safety'));
  await film.click(
    button(
      cover.locator('.sop-cover-suggestion').filter({ hasText: practiceSop.step.warning }),
      'Use excerpt',
    ),
  );
  await expect(box('Safety notes', cover)).toHaveValue(practiceSop.step.warning);
  await film.show(box('Safety notes', cover));
  await film.fill(box('Warning (optional)', step(1)), warning);
  await film.show(box('Safety notes', cover));
  await film.click(
    button(
      cover.locator('.sop-cover-suggestion').filter({ hasText: warning }),
      'Replace with excerpt',
    ),
  );
  await expect(box('Safety notes', cover)).toHaveValue(warning);
  await film.show(box('Safety notes', cover));

  film.chapter('Borrow only reviewed words');
  await film.click(action('Add language'));
  const spanish = area.getByRole('combobox', { name: 'Translation language', exact: true });
  await film.fill(spanish, 'Espanol');
  await spanish.press('Enter');
  await expect(named('Translation code')).toHaveValue('es');
  await film.show(named('Translation code'));
  await film.click(action('Reuse approved translations'));
  await film.click(area.getByRole('button', { name: /INS-10 · Verify clip spacing/ }));
  await film.show(tick(/Step 2 · Title/));
  await film.show(tick(/Step 2 · Warning/));
  await film.show(tick(/Step 2 · Instruction/));
  await film.show(tick(/Step 2 · Expected result/));
  await film.click(tick(/Select all 4 suggestions/));
  await film.click(action('Add selected text to draft'));
  await expect(translated(clip.expected)).toHaveValue('La etiqueta indica CLIP-24.');
  await film.show(translated(clip.expected));

  film.chapter('Write the missing Spanish');
  await film.click(action('Next blank'));
  await film.fill(box('Translated title', author), es.title);
  await box('Translated title', author).press('Control+Enter');
  await film.show(translated(practiceSop.step.title));
  await film.fill(translated(practiceSop.step.title), es.step);
  await film.fill(translated(warning), es.warning);
  await film.fill(translated(practiceSop.step.instruction), es.instruction);
  await film.fill(translated(practiceSop.step.expected), es.expected);
  await film.fill(translated(practiceSop.alt), es.alt);
  await expect(action('Next blank')).toBeDisabled();
  await film.show(author.getByText(/fields filled/));
  await film.show(exact('Translate in Excel'));

  film.chapter('Save a draft and read it as an operator');
  await film.fill(
    box('What changed?'),
    'First bilingual setup for the Bay 4 slide. Check the marks and the CLIP-24 bin.',
  );
  await expect(
    area.getByRole('combobox', { name: 'Required supervisor reviews', exact: true }),
  ).toHaveValue('1');
  await film.show(area.getByRole('combobox', { name: 'Required supervisor reviews', exact: true }));
  await film.click(action('Save draft'));
  await film.show(area.getByText(/^Private draft revision\./));
  await film.show(area.getByRole('img', { name: practiceSop.alt, exact: true }));
  await film.show(exact(warning, area.locator('.sop-step')));
  await film.show(exact(practiceSop.step.expected, area.locator('.sop-step')));
  await film.show(exact(clip.warning, area.locator('.sop-step')));
  await film.show(exact(clip.expected, area.locator('.sop-step')));
  await film.show(area.locator('.sop-cover-review'));

  film.chapter('Review both languages before approval');
  await film.click(tick(/I reviewed the English instruction/));
  await expect(action('Approve revision')).toBeDisabled();
  await film.show(area.getByText(/Still to review · Spanish/));
  await choose(language, 'es');
  await film.show(area.getByRole('heading', { name: es.title, exact: true }));
  await film.show(exact(es.warning, area.locator('.sop-step')));
  await film.show(area.getByRole('img', { name: es.alt, exact: true }));
  await film.show(exact(es.expected, area.locator('.sop-step')));
  await film.show(exact('Aparte las piezas sin identificar.', area.locator('.sop-step')));
  await film.show(exact('La etiqueta indica CLIP-24.', area.locator('.sop-step')));
  await film.click(tick(/I reviewed the Spanish instruction/));
  await film.fill(
    box('Review note'),
    'Compared both warnings, photo, left slide and CLIP-24 label at Bay 4.',
  );
  await film.click(action('Approve revision'));
  await film.show(exact('Approved revision 1 is now current.'));

  film.chapter('Check both printed copies');
  await film.click(action('Print preview'));
  const copies = area.getByRole('combobox', { name: 'Copies to print', exact: true });
  await choose(copies, 'all');
  await expect(preview.locator('.sop-cover')).toHaveCount(2);
  await film.show(area.getByText(/Print 2 copies together/));
  await film.show(
    preview
      .locator('.sop-cover')
      .first()
      .getByText('Use the Bay 4 fixture with the left slide.', { exact: true }),
  );
  await film.show(exact(warning, preview.locator('.sop-step')));
  await film.show(preview.locator('.sop-cover').last());
  await film.show(exact(es.warning, preview.locator('.sop-step')));
  await film.show(exact('La etiqueta indica CLIP-24.', preview.locator('.sop-step')));
  await film.show(action('Print or save PDF'));
  const actions = await page.evaluate(() =>
    window.__inventoryRequests
      .filter(
        (r) =>
          r.params.path === '/lean/save-procedure' || r.params.path === '/lean/review-procedure',
      )
      .map((r) => JSON.parse(String(r.params.body))),
  );
  expect(actions).toHaveLength(2);
  expect(actions[0].content.steps).toHaveLength(2);
  expect(actions[0].content.steps[0]).toMatchObject({
    warning,
    critical: true,
    check: { kind: 'pass' },
  });
  expect(actions[0].content.translations[0].steps[1].expected).toBe('La etiqueta indica CLIP-24.');
  expect(actions[1]).toMatchObject({ decision: 'approve', reviewed_languages: ['en', 'es'] });
};
