import { expect, test, type Locator, type Page } from '@playwright/test';
import type {
  ProcedureResponse,
  ProcedureSummary,
  SaveProcedure,
  SopUpload,
} from '../../src/service/generated/types.gen';
import { button, home, nav } from './guideMovie';
import { attachPracticeDiagram, leanGuideHandler, practiceSop } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';

// Keep uploaded media and all revision transitions inside this synthetic test.
async function author(page: Page, candidate?: { name: string; sid: string }) {
  await pilotFor(page, ['procedures']);
  const base = leanGuideHandler();
  const saves: SaveProcedure[] = [];
  const signed: string[] = [];
  const uploads = new Map<string, SopUpload>();
  let revised: ProcedureResponse | undefined;
  await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
    const request = JSON.parse(raw);
    const reply = (body: object) => ({
      status: 200,
      data: { contract: 'companion-v1', context: request.expected_context, ...body },
    });
    if (command) signed.push(path);
    if (candidate && path === '/lean/sop-reviewers')
      return reply({
        people: [{ sid: request.expected_context.actor_sid, name: 'Robin Lane' }, candidate],
      });
    if (path === '/lean/sop-upload') {
      const upload: SopUpload = request;
      if (!command || upload.part !== 0 || upload.purpose !== 'instruction')
        return { status: 400, data: { error: 'invalid' } };
      uploads.set(upload.sha256, upload);
      return reply({ outcome: 'saved', reference: upload.sha256, revision: '1' });
    }
    if (path === '/lean/sop-media') {
      const upload = uploads.get(request.sha256);
      const item = saves
        .at(-1)
        ?.content.steps.flatMap((step) => step.media ?? [])
        .find((media) => media.sha256 === request.sha256);
      if (
        !item ||
        !upload ||
        request.revision !== '1' ||
        request.procedure_id !== practiceSop.procedure_id
      )
        return { status: 409, data: { error: 'lean_missing' } };
      return reply({ mime: item.mime, data: upload.data, sha256: upload.sha256 });
    }
    if (path === '/lean/save-procedure' && command) {
      const save: SaveProcedure = request;
      saves.push(save);
      if (
        save.content.procedure_id === 'INS-10' &&
        save.expected_revision === '3' &&
        save.expected_status === 'approved'
      ) {
        const prior = base(
          '/lean/procedure',
          JSON.stringify({
            expected_context: request.expected_context,
            procedure_id: 'INS-10',
          }),
        ).data as unknown as ProcedureResponse;
        const summary: ProcedureSummary = {
          ...prior.selected,
          status: 'draft',
          revision: '4',
          approvals: 0,
          signoffs: save.content.signoffs ?? 1,
          revision_note: save.content.revision_note,
          changed_at: '2031-01-30T13:15:00Z',
          review_on: save.content.review_on,
        };
        revised = {
          ...prior,
          ...(candidate && save.accountable_owner?.sid === candidate.sid
            ? { accountable_owner: candidate, owner_action: 'set' as const }
            : {}),
          selected: summary,
          latest: summary,
          content: save.content,
          history: [summary, prior.selected],
          author: request.expected_context.actor_sid,
        };
        return reply({ outcome: 'draft', reference: 'INS-10', revision: '4' });
      }
    }
    if (
      path === '/lean/procedure' &&
      revised &&
      request.procedure_id === 'INS-10' &&
      request.revision === '4'
    )
      return reply(revised);
    if (candidate && path === '/lean/procedure' && request.procedure_id === 'INS-10')
      return reply({
        ...(base(path, raw, command).data as ProcedureResponse),
        accountable_owner: { sid: request.expected_context.actor_sid, name: 'Robin Lane' },
        owner_action: 'inherit',
      });
    return base(path, raw, command);
  });
  await home(page);
  await nav(page, 'Procedures').click();
  return { area: page.locator('.lean-area').first(), saves, uploads, signed };
}

const stepAt = (area: Locator, n: number) =>
  area.getByRole('region', { name: 'Step ' + n, exact: true });
const field = (area: Locator, name: string) => area.getByRole('textbox', { name, exact: true });

async function mark(input: Locator, key: 'b' | 'i') {
  await input.press('Control+a');
  await input.press('Control+' + key);
}

async function offsetExample(page: Page) {
  const data = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 360;
    canvas.height = 220;
    const g = canvas.getContext('2d')!;
    g.fillStyle = 'white';
    g.fillRect(0, 0, 360, 220);
    g.fillStyle = '#1250aa';
    g.fillRect(100, 30, 18, 80);
    g.fillRect(184, 110, 18, 80);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  return { name: 'offset.png', mimeType: 'image/png', buffer: Buffer.from(data, 'base64') };
}

test('Procedure author · rich text, four details, good and bad photos, critical and time controls through review @unattended', async ({
  page,
}) => {
  const { area, saves, uploads, signed } = await author(page);
  await button(area, 'New procedure').click();
  await field(area, 'Procedure ID').fill(practiceSop.procedure_id);
  await field(area, 'Title').fill(practiceSop.title);
  await field(area, 'Station').fill(practiceSop.station);
  const step = stepAt(area, 1);
  await field(step, 'Step title').fill(practiceSop.step.title);
  await field(step, 'Warning (optional)').fill(practiceSop.step.warning);
  const instruction = field(step, 'Instruction');
  await instruction.fill(practiceSop.step.instruction);
  await mark(instruction, 'b');
  await mark(instruction, 'i');
  await expect(step.locator('.sop-text-preview strong em')).toHaveText(
    practiceSop.step.instruction,
  );
  await field(step, 'Expected result').fill(practiceSop.step.expected);
  await mark(field(step, 'Expected result'), 'i');
  await button(step, 'Key points').click();
  await field(step, 'Key points').fill('Keep the blue mark in view.');
  await mark(field(step, 'Key points'), 'b');
  await button(step, 'Reasons why').click();
  await field(step, 'Reasons why').fill('A gap hides the alignment.');
  await button(step, 'Custom field').click();
  await field(step, 'Heading 3').fill('Tools');
  const tools = field(step, 'Tools');
  await tools.fill('Clip gauge\nFixture slide');
  const box = step
    .locator('.sop-text-field')
    .filter({ has: page.getByRole('textbox', { name: 'Tools', exact: true }) });
  await button(box, 'Format').click();
  await tools.press('Control+a');
  await button(box, 'Bullets').click();
  await expect(tools).toHaveValue('• Clip gauge\n• Fixture slide');
  await button(step, 'Custom field').click();
  await field(step, 'Heading 4').fill('Escalation');
  await field(step, 'Escalation').fill('Ask the cell lead.');
  await expect(button(step, 'Custom field')).toHaveCount(0);
  await step.getByLabel('Time per step (seconds)').fill('20');
  await step.getByLabel('Plus seconds per part').fill('4');
  await step.getByRole('checkbox', { name: /Critical step/ }).check();
  await expect(step.getByRole('combobox', { name: 'Required check' })).toHaveValue('pass');
  await step.getByLabel('Require a photo of the result').check();
  await attachPracticeDiagram(step.getByLabel('Photo', { exact: true }));
  await step.getByLabel('Image description').fill(practiceSop.alt);
  await step.getByRole('combobox', { name: 'Example label' }).selectOption('good');
  await step.locator('input[type=file][multiple]').setInputFiles(await offsetExample(page));
  const bad = step.locator('.sop-edit-asset');
  await field(bad, 'Photo description 1').fill('Marks do not line up');
  await bad.getByRole('combobox', { name: 'Example label' }).selectOption('bad');
  const outline = area.getByRole('navigation', { name: 'Step order' });
  await expect(outline).toContainText('24 s for one part');
  await expect(outline).toContainText('4 s each extra');
  await button(outline, 'Insert after').click();
  const second = stepAt(area, 2);
  await field(second, 'Step title').fill('Read the code');
  await field(second, 'Instruction').fill('Read the bin code aloud.');
  await field(second, 'Expected result').fill('The code matches the traveler.');
  await expect(second.getByText('Text only until you add a file')).toBeVisible();
  await second.getByRole('combobox', { name: 'Required check' }).selectOption('confirm');
  await area.getByLabel('What changed?').fill(practiceSop.revision_note);
  expect(signed).toEqual([]);
  await button(area, 'Save draft').click();
  await expect(area.getByText(/^Private draft revision\./)).toBeVisible();
  expect(saves).toHaveLength(1);
  const [first, text] = saves[0].content.steps;
  expect(first).toMatchObject({
    critical: true,
    require_photo: true,
    check: { kind: 'pass' },
    photo_role: 'good',
    planned_seconds: 20,
    seconds_per_part: 4,
    instruction_marks: [{ start: 0, style: 'both', text: practiceSop.step.instruction }],
    expected_marks: [{ start: 0, style: 'italic', text: practiceSop.step.expected }],
    fields: [
      { label: 'Key points', marks: [{ style: 'bold', text: 'Keep the blue mark in view.' }] },
      { label: 'Reasons why', text: 'A gap hides the alignment.' },
      { label: 'Tools', text: '• Clip gauge\n• Fixture slide' },
      { label: 'Escalation', text: 'Ask the cell lead.' },
    ],
    media: [{ role: 'bad', alt: 'Marks do not line up' }],
  });
  expect(uploads.has(first.media![0].sha256)).toBe(true);
  expect(text.photo).toBeFalsy();
  expect(text.media ?? []).toEqual([]);
  expect(text.check?.kind).toBe('confirm');
  const example = area.locator('.sop-step[data-critical=true]');
  await expect(example.locator('.sop-copy strong em')).toHaveText(practiceSop.step.instruction);
  await expect(
    example.locator('figure[data-role=good]').getByRole('img', { name: practiceSop.alt }),
  ).toBeVisible();
  await expect(
    example.locator('figure[data-role=bad]').getByRole('img', { name: 'Marks do not line up' }),
  ).toBeVisible();
  await area.getByRole('checkbox', { name: /I reviewed the English instruction/ }).check();
  await area.getByLabel('Review note').fill('Verified both examples and the controls.');
  await button(area, 'Approve revision').click();
  await expect(area.getByText('Approved revision 1 is now current.')).toBeVisible();
  expect(signed).toEqual(['/lean/sop-upload', '/lean/save-procedure', '/lean/review-procedure']);
});

test('Procedure author · propose an accountable owner without adding a signature @unattended', async ({
  page,
}) => {
  const candidate = { name: 'Taylor West', sid: 'S-1-5-21-1-2-3-2015' };
  const { area, saves, signed } = await author(page, candidate);
  await button(area, 'Verify clip spacing').click();
  await button(area, 'Create revision').click();
  const field = area.getByRole('combobox', { name: 'Accountable owner', exact: true });
  await expect(field).toHaveValue('');
  await expect(field.locator('option:checked')).toHaveText('Keep current owner · Robin Lane');
  await field.selectOption({ label: 'Clear owner' });
  await expect(field).toHaveValue('clear');
  await field.selectOption({ label: candidate.name });
  await area.getByLabel('What changed?').fill('Taylor will follow the next scheduled review.');
  expect(signed).toEqual([]);
  await button(area, 'Save draft').click();
  await expect(area.getByText('INS-10 · Revision 4 · draft', { exact: true })).toBeVisible();
  await expect(area.getByText('Accountable owner · Taylor West', { exact: true })).toBeVisible();
  await expect(area.getByText('Assigned on this revision', { exact: true })).toBeVisible();
  expect(signed).toEqual(['/lean/save-procedure']);
  expect(saves[0].accountable_owner).toEqual({ sid: candidate.sid });
  expect(saves[0].approvers ?? []).not.toContain(candidate.sid);
});

test('Procedure author · drag with the mouse, insert between translated steps and save the new order @unattended', async ({
  page,
}) => {
  const { area, saves, signed } = await author(page);
  await button(area, 'Verify clip spacing').click();
  await button(area, 'Create revision').click();
  const outline = area.getByRole('navigation', { name: 'Step order' });
  const first = outline.getByRole('button', { name: /Match the clip/ });
  const second = outline.getByRole('button', { name: /Measure the spacing/ });
  await first.scrollIntoViewIfNeeded();
  const from = await first.boundingBox(),
    to = await second.boundingBox();
  if (!from || !to) throw Error('Both step handles should be visible');
  const point = { x: to.x + to.width / 2, y: to.y + to.height / 2 };
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  try {
    await page.mouse.move(point.x, point.y - 3, { steps: 16 });
    await page.mouse.move(point.x, point.y);
    await expect(second).toHaveAttribute('data-drop', 'true');
  } finally {
    await page.mouse.up();
  }
  const handles = outline.locator('button[draggable="true"]');
  await expect(handles).toContainText(['Measure the spacing', 'Match the clip']);
  await expect(field(stepAt(area, 2), 'Step title')).toHaveValue('Match the clip');
  await handles.first().click();
  await button(outline, 'Insert after').click();
  const middle = stepAt(area, 2);
  const phrases = [
    ['Step title', 'Record the spacing', 'Anotar la separación'],
    ['Instruction', 'Write the result on the card.', 'Anote el resultado en la tarjeta.'],
    ['Expected result', 'The reading is legible.', 'La lectura es legible.'],
  ];
  for (const [label, source] of phrases) await field(middle, label).fill(source);
  await expect(handles).toContainText([
    'Measure the spacing',
    'Record the spacing',
    'Match the clip',
  ]);
  await button(area, 'Spanish').click();
  for (const [, source, translation] of phrases) {
    const row = area
      .locator('.sop-translation')
      .filter({ has: page.getByText(source, { exact: true }) });
    await row.getByRole('textbox').fill(translation);
  }
  await button(area, 'Source · English').click();
  await area
    .getByLabel('What changed?')
    .fill('Measure first, record the result, then match the clip.');
  expect(signed).toEqual([]);
  await button(area, 'Save draft').click();
  await expect(area.getByText('INS-10 · Revision 4 · draft', { exact: true })).toBeVisible();
  expect(signed).toEqual(['/lean/save-procedure']);
  expect(saves[0].content.steps.map((step) => step.title)).toEqual([
    'Measure the spacing',
    'Record the spacing',
    'Match the clip',
  ]);
  expect(saves[0].content.translations?.[0].steps).toMatchObject([
    { title: 'Medir la separación' },
    { title: phrases[0][2], instruction: phrases[1][2], expected: phrases[2][2] },
    { title: 'Identificar el clip', warning: 'Aparte las piezas sin identificar.' },
  ]);
});

test('Procedure author · permanent reference, translated step movement and measurement bounds on a new draft @unattended', async ({
  page,
}) => {
  const { area, saves, signed } = await author(page);
  await button(area, 'Verify clip spacing').click();
  await expect(area.getByText('INS-10 · Revision 3 · approved', { exact: true })).toBeVisible();
  await button(area, 'Create revision').click();
  const key = field(area, 'Procedure ID');
  await expect(key).toHaveValue('INS-10');
  await expect(key).toBeDisabled();
  const outline = area.getByRole('navigation', { name: 'Step order' });
  await outline.getByRole('button', { name: /Measure the spacing/ }).press('Alt+ArrowUp');
  const first = stepAt(area, 1);
  await expect(field(first, 'Step title')).toHaveValue('Measure the spacing');
  await expect(field(first, 'Minimum')).toHaveValue('12');
  await expect(field(first, 'Maximum')).toHaveValue('14');
  await expect(field(first, 'Unit')).toHaveValue('mm');
  await first.getByRole('checkbox', { name: /Critical step/ }).check();
  await expect(first.getByRole('combobox', { name: 'Required check' })).toHaveValue('measure');
  await expect(first.locator('[data-draft-field=check] option[value=none]')).toHaveCount(0);
  const expected = field(first, 'Expected result');
  await mark(expected, 'b');
  await expected.fill('12 mm to 14 mm inclusive');
  await expect(first.locator('.sop-text-preview strong')).toHaveCount(0);
  await expect(
    first.getByText('Emphasis cleared on edited text. Select it again to reapply.'),
  ).toBeVisible();
  await mark(expected, 'i');
  await first.getByLabel('Time per step (seconds)').fill('50');
  await first.getByLabel('Plus seconds per part').fill('5');
  await button(outline, 'Insert after').click();
  const added = stepAt(area, 2);
  await field(added, 'Step title').fill('Temporary layout');
  await button(added, 'Remove step').click();
  await button(added, 'Keep step').click();
  await expect(field(added, 'Step title')).toHaveValue('Temporary layout');
  await button(added, 'Remove step').click();
  await button(added, 'Remove step and translations').click();
  await expect(outline).toContainText('Steps · 2');
  await outline.getByRole('button', { name: /Match the clip/ }).click();
  await expect(field(stepAt(area, 2), 'Warning (optional)')).toHaveValue(
    'Set aside any unmarked part.',
  );
  const reason = 'Move the measurement first and mark the existing limits as critical.';
  await area.getByLabel('What changed?').fill(reason);
  await area.getByLabel('Review by (optional)').fill('2031-04-12');
  await area.getByRole('combobox', { name: 'Required supervisor reviews' }).selectOption('2');
  expect(saves).toHaveLength(0);
  await button(area, 'Save draft').click();
  await expect(area.getByText('INS-10 · Revision 4 · draft', { exact: true })).toBeVisible();
  await expect(area.getByText(/Private draft revision/)).toBeVisible();
  await expect(button(area, 'Print preview')).toHaveCount(0);
  expect(signed).toEqual(['/lean/save-procedure']);
  expect(saves[0]).toMatchObject({
    expected_revision: '3',
    expected_status: 'approved',
    content: {
      procedure_id: 'INS-10',
      review_on: '2031-04-12',
      revision_note: reason,
      signoffs: 2,
      steps: [
        {
          title: 'Measure the spacing',
          critical: true,
          check: { kind: 'measure', minimum: '12', maximum: '14', unit: 'mm' },
          expected_marks: [{ text: '12 mm to 14 mm inclusive', style: 'italic', start: 0 }],
          planned_seconds: 50,
          seconds_per_part: 5,
        },
        { title: 'Match the clip', warning: 'Set aside any unmarked part.' },
      ],
      translations: [
        {
          language: 'es',
          steps: [
            { title: 'Medir la separación' },
            { title: 'Identificar el clip', warning: 'Aparte las piezas sin identificar.' },
          ],
        },
      ],
    },
  });
  await area.getByText('Revision history and comparison', { exact: true }).click();
  await expect(area.getByText(reason, { exact: true }).first()).toBeVisible();
  await expect(button(area, 'Compare with 3')).toBeVisible();
});

test('Procedure author · a failed save focuses the incomplete step without carrying a pending removal @unattended', async ({
  page,
}) => {
  const { area, saves, signed } = await author(page);
  await button(area, 'Verify clip spacing').click();
  await button(area, 'Create revision').click();
  await button(area, 'Go to approval').click();
  const reason = area.getByLabel('What changed?');
  await expect(reason).toBeFocused();
  await reason.fill('Check both actions before review.');
  await button(area, 'Edit step 1').click();
  const first = stepAt(area, 1);
  const title = field(first, 'Step title');
  await expect(title).toBeFocused();
  await title.clear();
  const list = area.getByRole('navigation', { name: 'Step order' });
  const missing = list.getByRole('button', { name: /Complete before saving.*Step title/ });
  await missing.press('End');
  const second = stepAt(area, 2);
  await expect(list.getByRole('button', { name: /Measure the spacing/ })).toBeFocused();
  await button(second, 'Remove step').click();
  await expect(button(second, 'Remove step and translations')).toBeVisible();
  await button(area, 'Save draft').click();
  await expect(title).toBeFocused();
  await expect(first.getByRole('alert')).toContainText('Give this step a title.');
  await expect(button(first, 'Remove step and translations')).toHaveCount(0);
  await expect(button(first, 'Remove step')).toBeEnabled();
  await title.fill('Match the clip');
  await expect(missing).toHaveCount(0);
  await button(first, 'Remove step').click();
  await button(first, 'Keep step').press('Escape');
  await expect(button(first, 'Remove step')).toBeFocused();
  await button(list, 'Insert after').click();
  await expect(field(second, 'Step title')).toBeFocused();
  await expect(list).toContainText('Steps · 3');
  expect(saves).toEqual([]);
  expect(signed).toEqual([]);
});

test('Procedure author · populated wording needs a fresh confirmation while a blank language can be discarded @unattended', async ({
  page,
}) => {
  const { area, saves, signed } = await author(page);
  await button(area, 'Verify clip spacing').click();
  await button(area, 'Create revision').click();
  await button(area, 'Spanish').click();
  await button(area, 'Remove this translation').click();
  await expect(button(area, 'Remove · Spanish')).toBeVisible();
  await button(area, 'Source · English').click();
  await button(area, 'Spanish').click();
  await expect(button(area, 'Remove · Spanish')).toHaveCount(0);
  const translatedTitle = area
    .locator('.sop-translation')
    .filter({ has: page.getByText('Match the clip', { exact: true }) })
    .getByRole('textbox');
  await expect(translatedTitle).toHaveValue('Identificar el clip');
  await button(area, 'Remove this translation').click();
  await button(area, 'Cancel · Translation').click();
  await expect(translatedTitle).toHaveValue('Identificar el clip');
  await button(area, 'Add language').click();
  await expect(
    area.getByRole('combobox', { name: 'Translation language', exact: true }),
  ).toBeFocused();
  await button(area, 'Remove this translation').click();
  await expect(button(area, 'Add language')).toBeFocused();
  await expect(button(area, 'Spanish')).toBeVisible();
  await button(area, 'Spanish').click();
  await button(area, 'Remove this translation').click();
  await button(area, 'Remove · Spanish').click();
  await expect(button(area, 'Spanish')).toHaveCount(0);
  await expect(field(stepAt(area, 1), 'Step title')).toHaveValue('Match the clip');
  expect(saves).toEqual([]);
  expect(signed).toEqual([]);
});

test('Procedure author · text-only choices, numbered guidance and written answers remain bilingual @unattended', async ({
  page,
}) => {
  const { area, saves, signed, uploads } = await author(page);
  await button(area, 'Verify clip spacing').click();
  await button(area, 'Create revision').click();
  const first = stepAt(area, 1);
  const instruction = field(first, 'Instruction');
  const words = 'Read the label.\nChoose the bin color.';
  await instruction.fill(words);
  await mark(instruction, 'b');
  await instruction.press('Control+a');
  await button(first, 'Clear').click();
  await expect(first.locator('.sop-text-preview strong')).toHaveCount(0);
  await instruction.press('Control+a');
  await button(first, 'Number').click();
  await expect(instruction).toHaveValue('1. Read the label.\n2. Choose the bin color.');
  await first.getByRole('combobox', { name: 'Required check' }).selectOption('choice');
  const choices = first.getByRole('textbox', { name: /Choices · one per line/ });
  await choices.fill('Blue\nBlue');
  await area.getByLabel('What changed?').fill('Add bin colors and require a written reading.');
  await button(area, 'Save draft').click();
  await expect(area.getByText(/Enter 2 to 12 different choices/).first()).toBeVisible();
  expect(signed).toEqual([]);
  await choices.fill('Blue\nAmber');
  await button(area, 'Edit next step').click();
  await stepAt(area, 2).getByRole('combobox', { name: 'Required check' }).selectOption('text');
  await button(area, 'Spanish').click();
  const language = area.locator('.sop-language-fields');
  await field(language, 'Translate choice · Blue').fill('Azul');
  await field(language, 'Translate choice · Amber').fill('Ámbar');
  await field(language, 'Instruction')
    .first()
    .fill('1. Lea la etiqueta.\n2. Seleccione el color del contenedor.');
  await button(area, 'Source · English').click();
  await button(area, 'Save draft').click();
  await expect(area.getByText(/^Private draft revision\./)).toBeVisible();
  expect(signed).toEqual(['/lean/save-procedure']);
  expect(uploads.size).toBe(0);
  const { steps, translations } = saves[0].content;
  expect(steps.every((step) => !step.photo && !step.media?.length)).toBe(true);
  expect(steps[0].instruction_marks ?? []).toEqual([]);
  expect(steps[0].instruction).toBe('1. Read the label.\n2. Choose the bin color.');
  expect(steps[0].check).toMatchObject({ kind: 'choice', options: ['Blue', 'Amber'] });
  expect(steps[1].check).toMatchObject({ kind: 'text' });
  expect(translations?.[0].steps[0]).toMatchObject({
    choices: ['Azul', 'Ámbar'],
    instruction: '1. Lea la etiqueta.\n2. Seleccione el color del contenedor.',
  });
});
