import assert from 'node:assert/strict';
import { test } from 'node:test';
import { expect } from '@playwright/test';
import { open, skip, button } from './local.mjs';

test(
  'Phone transfer · choose a local rewrite on the paired desktop before adding steps',
  { skip, timeout: 180_000 },
  async (t) => {
    const { page, calls, errors } = await open(t, 'paired');
    await button(page, 'Record from phone').click();
    await button(page, 'Make phone code').click();
    const polish = button(page, 'Polish dictated words with on-device AI');
    await expect(polish).toHaveCount(1, { timeout: 30_000 });
    assert(!calls.includes('polish'));
    await polish.click();
    const options = page.getByRole('radio', { name: /On-device AI/ });
    await expect(options).toHaveCount(3, { timeout: 110_000 });
    await expect(page.getByRole('radio', { name: 'Keep my words' })).toBeChecked();
    const choice = await options.first().locator('..').locator('.studio-phrasing').innerText();
    assert.match(choice, /TB-30/);
    await options.first().check();
    assert.equal(await page.evaluate(() => window.committed), undefined);
    await button(page, 'Add to draft').click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const { committed, inbox } = await page.evaluate(() => ({
      committed: window.committed,
      inbox: window.inbox,
    }));
    assert.deepEqual(inbox.operations, ['open', 'verify', 'verify', 'close']);
    assert.deepEqual(
      committed.content.steps.map((s) => s.instruction),
      [choice, 'Never remove the guard.'],
    );
    assert.equal(inbox.original[0].words, 'Um, chekc teh blue lable on TB-30.');
    assert(!JSON.stringify(inbox.requests).includes('TB-30'));
    assert.equal(calls.filter((c) => c === 'polish').length, 1);
    assert.deepEqual(errors, []);
  },
);
