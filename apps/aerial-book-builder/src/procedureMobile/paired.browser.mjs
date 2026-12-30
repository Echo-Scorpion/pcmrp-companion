// Detached Windows account and saved SOP. Local synthetic canvas input only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { expect } from '@playwright/test';
import { visit, button, text, check, reviewer, visibility, fits } from './fixture.mjs';

const ticket = 'B12A'.repeat(8);
const paired = (task) => visit(task, '#pair=' + ticket, { editTicket: ticket });
async function desktop(page) {
  const bytes = Buffer.from(
    await page.evaluate(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 240;
      canvas.height = 160;
      const draw = canvas.getContext('2d');
      const input = canvas.captureStream(16);
      const recorder = new MediaRecorder(input, { mimeType: 'video/webm;codecs=vp8' });
      const parts = [];
      recorder.ondataavailable = (event) => parts.push(event.data);
      const finished = new Promise((resolve) => (recorder.onstop = resolve));
      recorder.start();
      const start = performance.now();
      while (performance.now() - start < 1900) {
        draw.fillStyle = '#104B67';
        draw.fillRect(0, 0, 240, 160);
        draw.fillStyle = '#eeeeee';
        draw.fillRect(10 + (performance.now() - start) / 14, 28, 28, 55);
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      recorder.stop();
      await finished;
      input.getTracks().forEach((track) => track.stop());
      return [...new Uint8Array(await new Blob(parts).arrayBuffer())];
    }),
  );
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const media = {
    role: 'show',
    alt: 'Alignment clip',
    duration_ms: 1900,
    mime: 'video/webm',
    sha256,
    size: bytes.length,
  };
  const content = {
    title: 'Verify fixture pins',
    station: 'Bench',
    procedure_id: 'WI-18',
    requires_reverification: false,
    language: 'en',
    signoffs: 1,
    folder: 'Assembly / Bench',
    tags: ['Line', 'Fixture'],
    revision_note: 'First run',
    part_number: 'CLIP-24',
    operation: 'Inspect',
    steps: [
      {
        title: 'Align',
        instruction: 'Line up both pins.',
        expected: 'Two marks visible.',
        media: [media],
        check: { kind: 'measure', unit: 'mm', minimum: '2', maximum: '4' },
      },
    ],
    translations: [
      {
        language: 'es',
        auto_translate_on_save: true,
        title: 'Verificar pasadores',
        steps: [
          {
            title: 'Alinear',
            instruction: 'Alinee los dos pasadores.',
            expected: 'Dos marcas visibles.',
            captions: ['Vídeo de alineación'],
          },
        ],
      },
    ],
  };
  return { content, bytes };
}

test('Paired mobile procedure · open a released desktop clip, trim it and verify one new draft after a lost reply', async () => {
  await paired(async (page, state) => {
    const open = button(page, 'Open saved revision');
    await expect(open).toBeVisible();
    await expect(page.getByText(/7FE5/)).toBeVisible();
    assert(!state.calls.some((row) => row.path === 'api/edit-source'));
    state.desktop = await desktop(page);
    await open.click();
    await expect(text(page, 'Procedure title')).toHaveValue('Verify fixture pins');
    await expect(text(page, 'New reference')).toHaveCount(0);
    await expect(page.getByRole('combobox', { name: 'Instruction language' })).toBeDisabled();
    await expect(text(page, 'Subfolder')).toHaveValue('Bench');
    await expect(text(page, 'Subfolder')).toHaveAttribute('readonly', '');
    await text(page, 'Reason for this revision').fill('Shorten clip');
    await button(page, 'Steps').click();
    const clip = page.locator('.mobile-file video');
    await expect(clip).toBeVisible();
    await expect(page.getByText(/Measurement/)).toBeVisible();
    await expect(check(page, 'Require a pass or fail check')).toHaveCount(0);
    await fits(page);
    await button(page, 'Edit copy').click();
    const panel = page.getByRole('dialog', { name: 'Edit copy' });
    await panel.getByLabel('Start (seconds)').fill('0.2');
    await panel.getByLabel('End (seconds)').fill('1.25');
    await button(panel, 'Replace with silent clip').click();
    await expect(panel).toHaveCount(0);
    await text(page, 'Caption 1').fill('Short alignment clip');
    await page.locator('summary').filter({ hasText: 'Translations' }).click();
    await expect(text(page, 'Caption 1 · es')).toHaveValue('Vídeo de alineación');
    await text(page, 'Caption 1 · es').fill('Vídeo corto');
    await button(page, 'Review draft').click();
    await expect(page.getByRole('heading', { name: 'Review draft' })).toBeVisible();
    const assigned = page.getByRole('combobox', { name: 'Reviewer 1' });
    await expect(assigned).toBeDisabled();
    await expect(assigned).toHaveValue(reviewer);
    await check(page, 'I checked these instructions and removed private details.').check();
    state.lost = true;
    await button(page, 'Save draft for review').click();
    await button(page, 'Check this submission').click();
    await expect(page.getByRole('heading', { name: 'Draft saved · Revision 8' })).toBeVisible();
    const saves = state.calls.filter((row) => row.path === 'api/save-draft');
    assert.equal(saves.length, 2);
    assert.deepEqual(saves[0], saves[1]);
    const { body } = saves[0],
      next = body.content;
    assert.equal(body.expected_revision, '7');
    assert.equal(body.expected_status, 'approved');
    assert.deepEqual(body.approvers, [reviewer]);
    const prior = state.desktop.content;
    for (const key of [
      'procedure_id',
      'part_number',
      'station',
      'folder',
      'tags',
      'requires_reverification',
      'language',
      'operation',
    ])
      assert.deepEqual(next[key], prior[key]);
    assert.deepEqual(next.steps[0].check, prior.steps[0].check);
    assert.deepEqual(next.translations[0].steps[0].captions, ['Vídeo corto']);
    assert.equal(next.translations[0].auto_translate_on_save, true);
    const updated = next.steps[0].media[0];
    assert.notEqual(updated.sha256, prior.steps[0].media[0].sha256);
    assert(updated.duration_ms > 0 && updated.duration_ms < 1900);
    const packet = state.calls
      .filter((row) => row.path === 'api/draft-media')
      .map((row) => Buffer.from(row.body.data, 'base64'));
    assert.equal(createHash('sha256').update(Buffer.concat(packet)).digest('hex'), updated.sha256);
    assert.equal(updated.alt, 'Short alignment clip');
    await fits(page);
  });
});
test('Paired mobile procedure · access loss hides the old revision, revokes file previews and sends no edit', async () => {
  await paired(async (page, state) => {
    state.desktop = await desktop(page);
    await button(page, 'Open saved revision').click();
    await text(page, 'Reason for this revision').fill('Unsaved local change');
    await button(page, 'Steps').click();
    await expect(page.locator('.mobile-file video')).toBeVisible();
    await visibility(page, true);
    await expect(text(page, 'Instruction')).toBeHidden();
    state.blocked = true;
    await visibility(page, false);
    await expect(page.locator('video,textarea')).toHaveCount(0);
    await expect(page.getByText('Verify fixture pins')).toHaveCount(0);
    assert(!state.calls.some((row) => row.id));
  });
});
