import { createHash } from 'node:crypto';
import { expect, test, type Locator, type Page } from '@playwright/test';
import jsQR from 'jsqr';
import type { SopCaptureScope } from '../../src/service/generated/types.gen';
import { button, home, nav } from './guideMovie';
import { leanGuideHandler } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';

// Synthetic QR encoded by the service's regular label encoder. No live host or signed staff connection.
const ticket = 'F'.repeat(32);
const ticket_sha256 = createHash('sha256').update(ticket).digest('hex');
const pair_id = 'C' + ticket_sha256.slice(0, 24).toUpperCase();
const qr = [
  '1111111001101100000001000101101111111',
  '1000001001101010001010001111001000001',
  '1011101010011111001001110000101011101',
  '1011101011101001010010101111001011101',
  '1011101011000001111111010000001011101',
  '1000001011000100010010100111101000001',
  '1111111010101010101010101010101111111',
  '0000000011101010111101010001100000000',
  '1011111000110101100001111011001111100',
  '1111010001001011001011000001101100010',
  '1000001101111011101101001011001011111',
  '0001010100011011000111110010110100001',
  '1010011001101111010100101111011011011',
  '0110000000011001101101111010100100001',
  '0010001101010111001010100111011111011',
  '1011110001010000100111000000000110000',
  '1100111001010101001111101011011000111',
  '1100100010010001110001000101101100010',
  '1001111010010000001011001001001011111',
  '1011010110010000100001010000111100001',
  '0101101100011110010000101111111011000',
  '0011100110010011110101110000110001001',
  '1100111100101111010010101111111111011',
  '1011110111110100111011000001100110000',
  '0101011011000001100001011011011000111',
  '1001100110111011001011000001101100000',
  '1001011011000001111101101001001011111',
  '1000010100010001001111010010101100000',
  '1001111011000111011100101111111111011',
  '0000000011000001100110110000100011001',
  '1111111000001101001000101110101010111',
  '1000001011111110100100001000100011000',
  '1011101011000001001011101011111110111',
  '1011101011101111110001000101011010001',
  '1011101011010010000011101010010001111',
  '1000001000100010100001110011011010001',
  '1111111010110100000010100110000011011',
];
const words = 'Turn to the blue line.';
const earlier = 'Keep this warning.';
const after = 'Confirm the stop.';
const secretTitle = 'Private setup note';

async function decode(qr: Locator) {
  const { width, pixels } = await qr.evaluate((element) => {
    const canvas = document.createElement('canvas');
    const width = (element as SVGSVGElement).viewBox.baseVal.width * 5;
    canvas.width = canvas.height = width;
    const brush = canvas.getContext('2d')!;
    brush.fillStyle = 'white';
    brush.fillRect(0, 0, width, width);
    brush.scale(5, 5);
    brush.fillStyle = 'black';
    brush.fill(new Path2D(element.querySelector('path')!.getAttribute('d')!));
    return { width, pixels: Array.from(brush.getImageData(0, 0, width, width).data) };
  });
  return jsQR(new Uint8ClampedArray(pixels), width, width)?.data;
}

async function fixture(page: Page, edit = false) {
  await pilotFor(page, ['procedures']);
  const base = leanGuideHandler();
  const state = {
    ready: false,
    revoked: false,
    disabled: false,
    lost: false,
    pieces: 0,
    scope: null as SopCaptureScope | null,
    requests: [] as string[],
    writes: [] as { action: string; id: string; raw: string }[],
  };
  let data = '';
  await page.exposeFunction('__leanService', (path: string, raw: string, id?: string) => {
    const { expected_context: context, ...body } = JSON.parse(raw);
    const reply = (fields: object) => ({
      status: 200,
      data: { contract: 'companion-v1', context, ...fields },
    });
    const changed = { status: 409, data: { error: 'sop_pair' } };
    if (path === '/lean/sop-brand') return reply({ available: true, revision: '0', brand: null });
    if (path === '/lean/sop-pair' && id) {
      state.writes.push({ id, action: body.action, raw });
      if (
        body.pair_id !== pair_id ||
        (body.action === 'open' && body.ticket_sha256 !== ticket_sha256)
      )
        return changed;
      if (state.lost && state.writes.length > 1) return changed;
      if (body.action === 'open') state.scope = body.scope;
      return reply({
        outcome: 'saved',
        reference: pair_id,
        revision: state.lost ? '0' : body.action === 'open' ? '1' : '2',
      });
    }
    if (path === '/lean/sop-capture' && !id) {
      state.requests.push(raw);
      if (state.disabled) return reply({ state: 'unavailable' });
      if (!body.pair_id) return reply({ state: 'offer', pair_id, qr, ticket_sha256 });
      if (
        state.revoked ||
        body.pair_id !== pair_id ||
        JSON.stringify(body.scope) !== JSON.stringify(state.scope)
      )
        return changed;
      const timing = { pair_id, expires_at: '2026-12-25T18:00:00Z', remaining_seconds: 862 };
      if (!state.ready) return reply({ ...timing, state: 'waiting' });
      if (body.scope.edit_revision)
        return reply({ ...timing, state: 'ready', saved_revision: '4' });
      const bytes = Buffer.from(data, 'base64');
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      if (body.sha256) {
        if (body.sha256 !== sha256 || body.part !== 0) return changed;
        state.pieces++;
        return reply({
          ...timing,
          state: 'ready',
          piece: { sha256, size: bytes.length, part: 0, data },
        });
      }
      const media = [
        { sha256, size: bytes.length, mime: 'image/png', role: 'good', alt: 'Proper seating' },
      ];
      return reply({
        ...timing,
        state: 'ready',
        rows:
          body.scope.step === null
            ? [
                { title: 'Position', media, words },
                { title: 'Inspect', words: after },
              ]
            : [{ media, words }],
      });
    }
    if (id) throw Error('Unexpected write ' + path);
    if (edit && path === '/lean/procedure' && body.revision === '4' && state.ready) {
      const prior = base(path, raw, id).data as unknown as {
        selected: Record<string, unknown>;
        content: Record<string, unknown>;
      };
      const selected = { ...prior.selected, revision: '4', status: 'draft', approvals: 0 };
      return reply({
        ...prior,
        selected,
        latest: selected,
        history: [selected, prior.selected],
        content: { ...prior.content, revision_note: 'Edited phone clip' },
      });
    }
    return base(path, raw, id);
  });
  await home(page);
  data = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 240;
    canvas.height = 180;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#0678aa';
    ctx.fillRect(0, 0, 240, 180);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await nav(page, 'Procedures').click();
  if (edit) {
    await button(page, 'Verify clip spacing').click();
  } else {
    await button(page, 'New procedure').click();
    await page.getByLabel('Procedure ID', { exact: true }).fill('CAP-1');
    await page.getByLabel('Title', { exact: true }).fill(secretTitle);
  }
  const step = page.getByRole('region', { name: 'Step 1', exact: true });
  const instruction = step.getByRole('textbox', { name: 'Instruction', exact: true });
  if (!edit) await instruction.fill(earlier);
  const dialog = page.getByRole('dialog', {
    name: edit ? 'Edit on phone' : 'Receive from your phone',
  });
  const open = async () => {
    await button(page, edit ? 'Edit on phone' : 'Record from phone').click();
    await expect(dialog).toBeVisible();
  };
  return { state, step, instruction, dialog, open };
}

test('Phone capture · pair only the saved revision and open the resulting draft after the phone saves @unattended', async ({
  page,
}) => {
  const { state, dialog, open } = await fixture(page, true);
  await open();
  await expect(dialog).toContainText('INS-10 · Revision 3');
  await expect(dialog.getByRole('combobox')).toHaveCount(0);
  await button(dialog, 'Make phone code').click();
  await expect(dialog.getByRole('img', { name: 'Private phone code' })).toBeVisible();
  expect(state.scope).toMatchObject({
    procedure_id: 'INS-10',
    expected_revision: '3',
    expected_status: 'approved',
    step: null,
    edit_revision: true,
    spaces: 1,
    max_bytes: 0,
    word_space: 0,
  });
  expect(state.writes).toHaveLength(1);
  expect(state.writes[0].raw).not.toContain('Verify clip spacing');
  state.ready = true;
  await button(dialog, 'Check phone').click();
  await expect(dialog).toContainText('Draft saved · Revision 4');
  await button(dialog, 'Open latest draft').click();
  await expect(page.getByText('INS-10 · Revision 4 · draft', { exact: true })).toBeVisible();
  expect(state.pieces).toBe(0);
  expect(state.writes).toHaveLength(1);
});

test('Phone capture · decode the private code, check a full packet and intentionally append to one step @unattended', async ({
  page,
}) => {
  const { state, instruction, dialog, open } = await fixture(page);
  await open();
  await button(dialog, 'Make phone code').click();
  const image = dialog.getByRole('img', { name: 'Private phone code' });
  await expect(image).toBeVisible();
  expect(await decode(image)).toBe('https://capture.example/capture/#pair=' + ticket);
  expect(state.scope).toMatchObject({
    step: 1,
    spaces: 6,
    expected_revision: '0',
    expected_status: null,
    procedure_id: 'CAP-1',
    word_space: 1200 - earlier.length - 1,
  });
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(image).toHaveCount(0);
  await button(dialog, 'Check phone').click();
  await expect(image).toBeVisible();
  state.ready = true;
  await button(dialog, 'Check phone').click();
  await expect(dialog.getByText(words, { exact: true })).toBeVisible();
  await expect(dialog.getByRole('img', { name: 'Proper seating' })).toBeVisible();
  expect(state.writes.map((item) => item.action)).toEqual(['open']);
  expect(state.pieces).toBe(1);
  await button(dialog, 'Add to draft').click();
  await expect(dialog).toHaveCount(0);
  await expect(instruction).toHaveValue(earlier + ' ' + words);
  expect(state.writes.map((item) => item.action)).toEqual(['open', 'close']);
  const sent = JSON.stringify([state.requests, state.writes]);
  for (const privateValue of [secretTitle, earlier, words, ticket, '/capture/#'])
    expect(sent).not.toContain(privateValue);
});

test('Phone capture · mark up an imported photo without reselecting, uploading or losing captions @unattended', async ({
  page,
}) => {
  const { state, step, dialog, open } = await fixture(page);
  await open();
  await button(dialog, 'Make phone code').click();
  await expect(dialog.getByRole('img', { name: 'Private phone code' })).toBeVisible();
  state.ready = true;
  await button(dialog, 'Check phone').click();
  await button(dialog, 'Add to draft').click();
  await expect(dialog).toHaveCount(0);
  const image = step.getByRole('img', { name: 'Proper seating' });
  const center = async () =>
    image.evaluate(async (element: HTMLImageElement) => {
      await element.decode();
      const ctx = new OffscreenCanvas(240, 180).getContext('2d')!;
      ctx.drawImage(element, 0, 0, 240, 180);
      return [...ctx.getImageData(120, 90, 1, 1).data];
    });
  const original = await center();
  expect(original[2]).toBeGreaterThan(150);
  const reads = state.requests.length;
  const edit = page.getByRole('dialog', { name: 'Edit copy' });
  async function redact() {
    await button(step, 'Edit copy').click();
    await expect(edit.getByLabel('Local file')).toHaveCount(0);
    await button(edit, 'Redact').click();
    await edit.getByText('Place by coordinates').click();
    await button(edit, 'Apply redact').click();
  }
  await redact();
  await button(edit, 'Cancel').click();
  await expect(edit).toHaveCount(0);
  expect(await center()).toEqual(original);
  await redact();
  await button(edit, 'Replace with image').click();
  await expect(edit).toHaveCount(0);
  await expect(image).toHaveCount(1);
  await expect(step.getByLabel('Photo description 1')).toHaveValue('Proper seating');
  await expect(step.getByLabel('Example label')).toHaveValue('good');
  expect((await center()).slice(0, 3).every((channel) => channel < 16)).toBe(true);
  expect(state.requests).toHaveLength(reads);
  expect(state.pieces).toBe(1);
  expect(state.writes.map((write) => write.action)).toEqual(['open', 'close']);
});

test('Phone capture · reject a revoked import after review and keep the prior instruction @unattended', async ({
  page,
}) => {
  const { state, instruction, dialog, open } = await fixture(page);
  await open();
  await dialog.getByRole('combobox', { name: 'Where should the material go?' }).selectOption('new');
  await button(dialog, 'Make phone code').click();
  await expect(dialog.getByRole('img', { name: 'Private phone code' })).toBeVisible();
  state.ready = true;
  await button(dialog, 'Check phone').click();
  await expect(dialog.getByText(after, { exact: true })).toBeVisible();
  state.revoked = true;
  await button(dialog, 'Add to draft').click();
  await expect(dialog.getByRole('alert')).toContainText('phone link is unavailable');
  await expect(dialog.getByText(after, { exact: true })).toHaveCount(0);
  await button(dialog, 'Close code').click();
  await button(dialog, 'Discard transfer').click();
  await expect(dialog).toHaveCount(0);
  await expect(instruction).toHaveValue(earlier);
  expect(state.scope?.step).toBeNull();
  expect(state.writes.map((item) => item.action)).toEqual(['open', 'close']);
});

test('Phone capture · unavailable service and expired recovery keep local work usable @unattended', async ({
  page,
}) => {
  const { state, instruction, dialog, open } = await fixture(page);
  state.disabled = true;
  await open();
  await button(dialog, 'Make phone code').click();
  await expect(dialog.getByText(/enrolled staff website/)).toBeVisible();
  await button(dialog, 'Close').click();
  expect(state.writes).toHaveLength(0);
  state.disabled = false;
  state.lost = true;
  await open();
  await button(dialog, 'Make phone code').click();
  await expect(page.getByText(/A new code replaces it/)).toBeVisible();
  await expect(button(page, 'Leave this phone check')).toHaveCount(0);
  await button(page, 'Verify original save').click();
  await button(page, 'Leave this phone check').click();
  expect(state.writes).toHaveLength(2);
  expect(state.writes[1]).toEqual(state.writes[0]);
  await expect(instruction).toHaveValue(earlier);
  await expect(page.getByLabel('Title', { exact: true })).toHaveValue(secretTitle);
  await open();
  await expect(button(dialog, 'Make phone code')).toBeEnabled();
});
