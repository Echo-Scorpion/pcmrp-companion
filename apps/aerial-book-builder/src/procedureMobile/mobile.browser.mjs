import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { expect } from '@playwright/test';
import { visit, start, button, text, check, reviewer, visibility, fits } from './fixture.mjs';

const saves = (state) => state.calls.filter((call) => call.path === 'api/save-draft');
const uploads = (state) => state.calls.filter((call) => call.path === 'api/draft-media');
const consent = 'I checked these instructions and removed private details.';
const save = 'Save draft for review';
async function describe(page) {
  await text(page, 'Step title').fill('Present the pin');
  await text(page, 'Instruction').fill('Place the pin beside the guide.');
  await text(page, 'Expected result').fill('Blue mark visible.');
  await text(page, 'Warning').fill('Keep hands clear.');
}
async function approvePreview(page, state) {
  await button(page, 'Review draft').click();
  await expect(page.getByRole('heading', { name: 'Review draft' })).toBeVisible();
  await expect(page.getByText('Assembly / Bench', { exact: true })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Reviewer 1' })).toHaveValue(reviewer);
  await expect(button(page, save)).toBeDisabled();
  await check(page, consent).check();
  await fits(page);
  assert.equal(uploads(state).length, 0);
  assert.equal(saves(state).length, 0);
  await button(page, save).click();
}

test('Staff procedure · virtual camera records a silent clip and a photograph for the same step', async () => {
  await visit(
    async (page, state) => {
      await start(page);
      await describe(page);
      await button(page, 'Take photo').click();
      await button(page, 'Capture photo').click();
      await text(page, 'Caption 1').fill('Locator pin at rest');
      await button(page, 'Record video').click();
      await expect(button(page, 'Stop recording')).toBeVisible();
      await expect
        .poll(
          () =>
            page.evaluate(() => {
              const live = Array.from(document.querySelectorAll('video')).find((v) => v.srcObject);
              return live?.currentTime ?? 0;
            }),
          { timeout: 12000 },
        )
        .toBeGreaterThan(1.5);
      await button(page, 'Stop recording').click();
      await text(page, 'Caption 2').fill('Pin movement');
      const clip = page.locator('.mobile-file video');
      await expect(clip).toBeVisible();
      assert(
        await clip.evaluate(async (v) => {
          await v.play();
          v.pause();
          return v.muted && v.playsInline && v.controls && v.duration > 0 && v.duration < 60;
        }),
      );
      assert.deepEqual(await page.evaluate(() => window.used), ['camera', 'camera']);
      assert.deepEqual(
        await page.evaluate(() => window.tracks.map((t) => [t.kind, t.readyState])),
        [
          ['video', 'ended'],
          ['video', 'ended'],
        ],
      );
      await fits(page);
      await approvePreview(page, state);
      await expect(page.getByRole('heading', { name: 'Draft saved' })).toBeVisible();
      const files = saves(state)[0].body.content.steps[0].media;
      assert.equal(files.length, 2);
      assert.match(files[0].mime, /^image\/(jpeg|png)$/);
      assert.equal(files[1].mime, 'video/webm');
      assert.deepEqual(
        files.map((file) => file.alt),
        ['Locator pin at rest', 'Pin movement'],
      );
      assert.deepEqual(
        uploads(state)
          .map(({ body }) =>
            createHash('sha256').update(Buffer.from(body.data, 'base64')).digest('hex'),
          )
          .sort(),
        files.map((file) => file.sha256).sort(),
      );
    },
    '#procedure',
    { virtualCamera: true },
  );
});

test('Staff procedure · standard draft, private redaction and lost response recovery', async () => {
  await visit(async (page, state) => {
    assert.equal(state.calls.length, 0);
    await start(page);
    await describe(page);
    await check(page, 'Require a pass or fail check').check();
    await check(page, 'Critical step').check();
    await button(page, 'Take photo').click();
    await button(page, 'Capture photo').click();
    await text(page, 'Caption 1').fill('Pin along guide');
    await check(page, 'Use as procedure thumbnail').check();
    await button(page, 'Edit copy').click();
    const edit = page.getByRole('dialog', { name: 'Edit copy' });
    await button(edit, 'Redact').click();
    await edit.getByText('Place by coordinates').click();
    await button(edit, 'Apply redact').click();
    await button(edit, 'Replace with image').click();
    await expect(edit).toHaveCount(0);
    await expect(text(page, 'Caption 1')).toHaveValue('Pin along guide');
    await expect(check(page, 'Use as procedure thumbnail')).toBeChecked();
    await fits(page);
    await button(page, 'Add step').click();
    await text(page, 'Step title').fill('Verify');
    await text(page, 'Instruction').fill('Look along the rail.');
    await text(page, 'Expected result').fill('No gap.');
    await page.getByText('Organize steps', { exact: true }).click();
    await button(page, 'Move earlier').click();
    state.lost = true;
    await approvePreview(page, state);
    await expect(page.getByRole('alert')).toContainText('unconfirmed');
    const previous = state.calls.length;
    await button(page, 'Check this submission').click();
    await expect(page.getByRole('heading', { name: 'Draft saved' })).toBeVisible();
    assert.deepEqual(
      state.calls.slice(previous).map((c) => c.path),
      ['api/session', 'api/save-draft'],
    );
    const [first, retry] = saves(state);
    assert.deepEqual(first, retry);
    const { content, expected_revision, approvers } = first.body;
    assert.equal(expected_revision, '0');
    assert.deepEqual(approvers, [reviewer]);
    assert.equal(content.procedure_id, 'WI-33');
    assert.equal(content.steps[0].title, 'Verify');
    assert.equal(content.steps[1].critical, true);
    assert.equal(content.steps[1].warning, 'Keep hands clear.');
    assert.equal(content.steps[1].media[0].sha256, content.thumbnail_sha256);
    assert.equal(uploads(state).length, 1);
    const packet = uploads(state)[0].body;
    assert.equal(packet.purpose, 'instruction');
    assert.equal(
      createHash('sha256').update(Buffer.from(packet.data, 'base64')).digest('hex'),
      content.thumbnail_sha256,
    );
    assert.deepEqual(await page.evaluate(() => window.used), ['camera']);
    assert(!state.calls.some((c) => JSON.stringify(c.body).includes('blob:')));
  });
});

test('Staff procedure · portrait video, local speech, reviewed clips and editable titles', async () => {
  await visit(async (page, state) => {
    await start(page, true);
    await check(page, 'Use local speech for suggested steps').check();
    await button(page, 'Record a demonstration').click();
    await expect(button(page, 'Stop recording')).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('Listening locally.', { exact: false })).toBeVisible();
    await expect(page.getByRole('status')).toContainText(/Recording · [1-9]/);
    await button(page, 'Stop recording').click();
    await button(page, 'Draft from narration').click();
    await expect(page.getByText('Check 5 mm clearance.', { exact: true })).toBeVisible();
    await button(page, 'Edit suggested step 2').click();
    await text(page, 'Edit suggested step 2').fill('Check at least 5 mm clearance.');
    const attach = check(page, 'Include a silent clip 1');
    const encoder = await attach.count();
    if (encoder) await attach.check();
    await button(page, 'Use these steps for preview').click();
    await button(page, 'Add 2 steps to draft').click();
    await expect(text(page, 'Instruction')).toHaveValue('Place blue pin.');
    await text(page, 'Expected result').fill('Pin seated.');
    await page.getByRole('combobox', { name: 'Step', exact: true }).selectOption('1');
    await expect(text(page, 'Instruction')).toHaveValue('Check at least 5 mm clearance.');
    await text(page, 'Expected result').fill('Measured clearance meets the limit.');
    await approvePreview(page, state);
    await expect(page.getByRole('heading', { name: 'Draft saved' })).toBeVisible();
    const { steps } = saves(state)[0].body.content;
    assert.equal(steps.length, 2);
    assert.equal(steps[0].media.length, encoder ? 2 : 1);
    if (encoder) assert.equal(steps[0].media[1].mime, 'video/webm');
    assert.equal(steps[1].title, 'Check at least 5 mm clearance.');
    assert.deepEqual(await page.evaluate(() => window.used), ['camera', 'local']);
    assert(!uploads(state).some((c) => c.body.purpose !== 'instruction'));
  });
});

test('Staff procedure · conflict and permission loss clear the phone without a write', async () => {
  await visit(async (page, state) => {
    await start(page);
    await describe(page);
    state.occupied = true;
    await button(page, 'Review draft').click();
    await expect(page.getByRole('alert')).toContainText('choose Edit on phone');
    await expect(text(page, 'Procedure title')).toHaveValue('Inspect guide');
    await button(page, 'Español').click();
    await expect(text(page, 'Título del procedimiento')).toHaveValue('Inspect guide');
    await visibility(page, true);
    await expect(text(page, 'Título del procedimiento')).toBeHidden();
    state.blocked = true;
    await visibility(page, false);
    await expect(page.getByRole('alert')).toContainText('cuenta de Windows');
    await expect(page.locator('input,textarea')).toHaveCount(0);
    assert(!uploads(state).length && !saves(state).length);
  });
  await visit(
    async (page, state) => {
      await expect(button(page, 'Check access and begin')).toHaveCount(0);
      assert.equal(state.calls.length, 0);
    },
    '#procedure&pair=' + 'F'.repeat(32),
  );
});
