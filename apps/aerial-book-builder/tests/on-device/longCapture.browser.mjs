// Use the same opt-in isolated Rust test and generated speech as practice.browser.mjs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { expect } from '@playwright/test';
import { open, skip, button } from './local.mjs';

const saved = (page) => page.evaluate(() => window.committed);
async function visible(page, target, timeout) {
  const trouble = page.getByRole('alert').first();
  await expect(target.or(trouble).first()).toBeVisible({ timeout });
  if (await trouble.isVisible()) assert.fail(await trouble.innerText());
}

test(
  'A full 20-minute Companion Capture becomes timed editable narration on this device',
  { skip, timeout: 420_000 },
  async (t) => {
    const { page, calls, errors } = await open(t, 'recording');
    await button(page, 'Steps from video').click();
    await page.locator('input[accept=".pcmrpcap"]').evaluate((input) => window.longCapture(input));
    const previews = page.getByRole('list', { name: 'Step previews' }).getByRole('listitem');
    await visible(page, previews.first(), 30_000);
    await expect(previews).toHaveCount(1);
    await expect(previews.first()).toContainText('Extension mark');
    await expect(button(page, 'Draft steps from screen changes')).toBeEnabled();
    assert(!calls.includes('transcribe'));
    assert.equal(await saved(page), undefined);

    await button(page, 'Draft from narration').click();
    await visible(page, page.getByRole('heading', { name: 'Review suggested steps' }), 330_000);
    const suggested = page
      .getByRole('listitem')
      .filter({ has: page.getByRole('button', { name: /^Edit suggested step / }) });
    const timings = await suggested.evaluateAll((items) =>
      items
        .filter((li) => /(?:12|twelve) washers/i.test(li.querySelector('bdi').textContent))
        .map((li) => parseFloat(li.querySelector('strong').textContent)),
    );
    assert.equal(timings.length, 3, 'All three spoken counts should be present.');
    for (const [i, at] of [0, 588, 1176].entries())
      assert(timings[i] >= at && timings[i] < at + 20);
    const n = await suggested.count();
    assert(n >= 3 && n <= 40);
    assert.equal(calls.filter((c) => c === 'transcribe').length, 3);
    await button(page, 'Edit suggested step 1').click();
    const field = page.getByRole('textbox', { name: 'Edit suggested step 1' });
    await field.fill('Verified. ' + (await field.inputValue()));
    await button(page, 'Use these steps for preview').click();
    await visible(page, button(page, 'Add ' + n + ' steps to draft'), 45_000);
    await expect(previews).toHaveCount(n);
    assert.equal(await saved(page), undefined);
    await button(page, 'Add ' + n + ' steps to draft').click();
    const { content, files } = await saved(page);
    assert.equal(content.steps.length, n);
    assert.match(content.steps[0].instruction, /^Verified\./);
    assert.equal(
      content.steps.filter((step) => /(?:12|twelve) washers/i.test(step.instruction)).length,
      3,
    );
    assert.equal(files.length, n);
    assert(files.every((type) => type.startsWith('image/')));
    assert.deepEqual(errors, []);
  },
);
