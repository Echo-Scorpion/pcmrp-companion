// Run only with a rehearsal build and invented speech. See the on-device
// procedure models guide for input, package verification and local scope.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { expect } from '@playwright/test';
import { open, skip, button } from './local.mjs';

const sample = { skip, timeout: 300_000 };
const ready = { timeout: 115_000 };
const saved = (page) => page.evaluate(() => window.committed);
const input = (page, name) => page.getByRole('textbox', { name, exact: true });

test(
  'Without a speech engine a worker can review typed words and keep the source unchanged',
  sample,
  async (t) => {
    const { page, errors, calls } = await open(t, 'unavailable');
    await button(page, 'Dictate instruction').click();
    await expect.poll(() => calls.includes('speech_status')).toBe(true);
    await expect(page.getByText(/no built-in dictation/)).toBeVisible();
    await expect(button(page, 'Start microphone')).toHaveCount(0);
    const words = input(page, 'Words to add');
    await words.fill('Use TB-30 and 12 washers.');
    await expect(words).toHaveValue('Use TB-30 and 12 washers.');
    await expect(button(page, 'Add to instruction')).toBeEnabled();
    assert.equal(await saved(page), undefined);
    await button(page, 'Add to instruction').click();
    assert.equal((await saved(page)).content, 'Use the workbench. Use TB-30 and 12 washers.');
    assert(!calls.includes('transcribe'));
    assert.deepEqual(errors, []);
  },
);

test(
  'Leaving the window or cancelling releases the track and drops the unreviewed dictation',
  sample,
  async (t) => {
    const { page, errors, calls } = await open(t, 'speech');
    await button(page, 'Dictate instruction').click();
    const dialog = page.getByRole('dialog');
    await button(page, 'Start microphone').click();
    await expect(button(page, 'Stop dictation')).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    await expect(page.getByRole('alert')).toContainText('hidden');
    assert(await page.evaluate(() => window.tracks.every((track) => track.readyState === 'ended')));
    await button(page, 'Start microphone').click();
    await expect(button(page, 'Stop dictation')).toBeVisible();
    await button(page, 'Cancel').click();
    await expect(dialog).toHaveCount(0);
    assert(await page.evaluate(() => window.tracks.every((track) => track.readyState === 'ended')));
    assert.equal(await saved(page), undefined);
    assert(!calls.includes('transcribe'));
    assert.deepEqual(errors, []);
  },
);

test('A dictated step stays local until the author selects a wording', sample, async (t) => {
  const { page, errors, calls } = await open(t, 'speech');
  await button(page, 'Dictate instruction').click();
  const words = input(page, 'Words to add');
  const start = button(page, 'Start microphone');
  await expect(start).toBeVisible();
  assert(!calls.includes('transcribe'));
  await page.evaluate(() => {
    window.refuse = true;
  });
  await start.click();
  await expect(page.getByRole('alert')).toContainText('microphone');
  await page.evaluate(() => {
    window.refuse = false;
  });
  await start.click();
  await expect(button(page, 'Stop dictation')).toBeVisible();
  await page.waitForFunction(() => window.spoken, null, { timeout: 28000 });
  await button(page, 'Stop dictation').click();
  assert(await page.evaluate(() => window.tracks.every((t) => t.readyState === 'ended')));
  await expect(words).toHaveValue(/12 washers/i, ready);
  assert.equal(await saved(page), undefined);
  await words.fill('Um, chekc teh blue lable on TB-30.');
  await button(page, 'Polish dictated words with on-device AI').click();
  const options = page.getByRole('radio', { name: /On-device AI/ });
  await expect(options).toHaveCount(3, ready);
  await expect(page.getByRole('radio', { name: 'Keep my words' })).toBeChecked();
  await options.first().check();
  assert.equal(await saved(page), undefined);
  await button(page, 'Add to instruction').click();
  assert.equal((await saved(page)).content, 'Use the workbench. Check the blue label on TB-30.');
  assert.deepEqual(
    calls.filter((x) => ['polish', 'transcribe'].includes(x)),
    ['transcribe', 'polish'],
  );
  assert.deepEqual(errors, []);
});

test(
  'A recorded demonstration becomes timed words, stills and a selected silent clip',
  sample,
  async (t) => {
    const { page, errors, calls } = await open(t, 'recording');
    await button(page, 'Steps from video').click();
    await page
      .getByLabel('Local demonstration', { exact: true })
      .evaluate((input) => window.demonstration(input));
    assert.equal(await saved(page), undefined);
    assert(!calls.includes('transcribe'));
    await button(page, 'Draft from narration').click();
    await expect(page.getByRole('heading', { name: 'Review suggested steps' })).toBeVisible(ready);
    await expect(page.getByText(/12 washers/i)).toBeVisible();
    const clips = page.getByRole('checkbox', { name: /^Include a silent clip [0-9]+$/ });
    const n = await clips.count();
    assert(n >= 3 && n <= 6);
    await clips.first().check();
    const suggestions = page
      .getByRole('listitem')
      .filter({ has: page.getByRole('button', { name: /^Edit suggested step / }) });
    const original = await suggestions.locator('strong, bdi').allTextContents();
    await button(page, 'Fewer steps').click();
    await expect(clips).toHaveCount(n - 1);
    await expect(clips.first()).toBeChecked();
    await expect(page.getByText(/12 washers/i)).toBeVisible();
    await button(page, 'More steps').click();
    await expect(clips).toHaveCount(n);
    assert.deepEqual(await suggestions.locator('strong, bdi').allTextContents(), original);
    assert.equal(calls.filter((x) => x === 'transcribe').length, 1);
    assert.equal(await saved(page), undefined);
    await button(page, 'Use these steps for preview').click();
    await button(page, 'Watch clip 1').click({ timeout: 30000 });
    const preview = page.getByRole('list', { name: 'Step previews' });
    await expect(preview.getByRole('listitem')).toHaveCount(n);
    await expect
      .poll(() =>
        preview.locator('video').evaluate((v) => v.muted && v.readyState >= 1 && v.duration > 0),
      )
      .toBe(true);
    assert.equal(await saved(page), undefined);
    await button(page, 'Add ' + n + ' steps to draft').click();
    const { content, files } = await saved(page);
    assert.equal(content.steps.length, n);
    assert(content.steps.some((s) => /12 washers/i.test(s.instruction)));
    assert(content.steps[0].instruction.toLowerCase().includes('folder'));
    assert.equal(files.filter((x) => x === 'video/webm').length, 1);
    assert.equal(files.filter((x) => x.startsWith('image/')).length, n);
    assert.equal(calls.filter((x) => x === 'transcribe').length, 1);
    assert.deepEqual(errors, []);
  },
);

test(
  'Five suggested questions cite the procedure and require selection against its current revision',
  sample,
  async (t) => {
    const { page, errors, calls } = await open(t, 'quiz');
    await button(page, 'Draft five questions with on-device AI').click();
    const panels = page.locator('fieldset section');
    await expect(panels).toHaveCount(5, ready);
    const facts = await page.evaluate(() => window.facts);
    const prompts = new Set();
    for (const panel of await panels.all()) {
      const title = await panel.locator('strong').innerText();
      prompts.add(title);
      const citation = await panel.locator('p').first().innerText();
      const step = Number(citation.match(/Step (\d+)/)?.[1]);
      assert(step >= 1 && step <= facts.length);
      const answers = panel.locator('ol li');
      await expect(answers).toHaveCount(3);
      const marked = answers.filter({ hasText: 'Suggested answer' });
      await expect(marked).toHaveCount(1);
      const answer = (await marked.textContent()).split('·')[0].trim();
      assert(Object.values(facts[step - 1]).includes(answer));
      await expect(panel.getByRole('checkbox')).not.toBeChecked();
    }
    assert.equal(prompts.size, 5);
    const add = button(page, 'Add selected questions to draft');
    await expect(add).toBeDisabled();
    await panels.first().getByRole('checkbox').check();
    await panels.last().getByRole('checkbox').check();
    await page.evaluate(() => {
      window.newer = true;
    });
    await add.click();
    await expect(page.getByText(/procedure or course changed/)).toBeVisible();
    assert.equal(await saved(page), undefined);
    await page.evaluate(() => {
      window.newer = false;
    });
    await add.click();
    await expect.poll(() => saved(page)).toBeTruthy();
    const selected = (await saved(page)).content.questions;
    assert.deepEqual(
      selected.map((q) => q.prompt),
      [[...prompts][0], [...prompts][4]],
    );
    assert.equal(await page.evaluate(() => window.rechecks), 2);
    assert.equal(calls.filter((k) => k === 'quiz').length, 1);
    assert.deepEqual(errors, []);
  },
);

test(
  'The author chooses an actual rewrite and a separate reason tied to the example photo',
  sample,
  async (t) => {
    const { page, errors, calls } = await open(t, 'writing');
    await button(page, 'Writing assistant').click();
    const apply = button(page, 'Apply to step 1');
    await expect(apply).toBeDisabled();
    await button(page, 'Polish with on-device AI').click();
    const options = page.getByRole('radio', { name: /On-device AI/ });
    await expect(options).toHaveCount(3, ready);
    await expect(page.getByRole('radio', { name: 'Keep original wording' })).toBeChecked();
    await button(page, 'Explain the photo').click();
    const reason = page.getByRole('checkbox', { name: /Copy to Reasons why.*blue label/i });
    await expect(reason).toBeVisible(ready);
    await expect(reason).not.toBeChecked();
    await expect(apply).toBeDisabled();
    await options.first().check();
    await reason.check();
    assert.equal(await saved(page), undefined);
    await apply.click();
    const step = (await saved(page)).content.steps[0];
    assert.equal(step.instruction, 'Check the blue label on TB-30.');
    assert.deepEqual(step.fields[0], { label: 'Key points', text: 'Check the blue label.' });
    assert.match(step.fields[1].text, /blue label/i);
    assert(calls.includes('polish') && calls.includes('reason'));
    assert.deepEqual(errors, []);
  },
);

test(
  'The author must verify translated instructions and warnings individually',
  sample,
  async (t) => {
    const { page, errors, calls } = await open(t, 'translate');
    await button(page, 'Translate blank fields to Spanish').click();
    const plain = button(page, 'Select plain titles and choices');
    await expect(plain).toBeVisible(ready);
    await plain.click();
    const consent = page.locator('.sop-translation input[type="checkbox"]:not(:checked)');
    assert((await consent.count()) >= 2);
    assert.equal(await saved(page), undefined);
    const count = await consent.count();
    for (let i = 0; i < count; i++) await consent.first().check();
    await button(page, 'Add reviewed translations to draft').click();
    const content = (await saved(page)).content;
    assert.equal(content.language, 'es');
    assert.match(content.title, /soporte/i);
    assert.match(content.steps[0].instruction, /12 arandelas/i);
    assert.match(content.steps[0].warning, /no toque/i);
    assert.equal(content.steps[0].expected, 'Texto guardado.');
    assert.equal(calls.filter((c) => c === 'translate').length, 1);
    assert.deepEqual(errors, []);
  },
);
