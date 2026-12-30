import { expect, test, type Page } from '@playwright/test';
import type { CardsResponse } from '../../src/service/generated/types.gen';
import { button, home, nav } from './guideMovie';
import { leanGuideHandler, practiceBin } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';

const contact = 'https://utembuckets.com/contact/';
// Synthetic staff URL rendered by the service's normal QR encoder.
const staffGrid = [
  '11111110101111100110001111111',
  '10000010011101000010101000001',
  '10111010111001100111101011101',
  '10111010001101110101001011101',
  '10111010010111100010001011101',
  '10000010101010001110001000001',
  '11111110101010101010101111111',
  '00000000011110100010100000000',
  '10100011000110011000100100101',
  '01010001100001011001111100011',
  '11011111010100010011001111101',
  '00011000100110010010010101000',
  '10101111011101101001101000001',
  '00010101001001011001111100011',
  '11101111001100010111111110001',
  '11100100101011010011101010000',
  '10000010000101011001001000001',
  '01001100011000010011101100111',
  '11100110111011110111101011001',
  '00111000010010111001110010000',
  '11001011101001101000111111010',
  '00000000101101110010100011101',
  '11111110111000010100101010001',
  '10000010001101001001100010011',
  '10111010011011011001111111001',
  '10111010000110011011000011101',
  '10111010110101111101010010011',
  '10000010010011110010111011000',
  '11111110111001010000110011001',
];

test('Kanban phone · desktop shows a verified staff code with no card or ticket and rejects substitution @unattended', async ({
  page,
}) => {
  const fixture = leanGuideHandler();
  let state: 'ready' | 'changed' | 'off' = 'ready';
  const calls: string[] = [];
  await pilotFor(page, ['kanban']);
  await page.exposeFunction('__leanService', (path: string, raw: string, id?: string) => {
    const body = JSON.parse(raw);
    if (path !== '/lean/kanban-desk' || body.view !== 'phone') return fixture(path, raw, id);
    calls.push(raw);
    const { access } = fixture(
      '/lean/cards',
      JSON.stringify({ expected_context: body.expected_context }),
    ).data as CardsResponse;
    return {
      status: 200,
      data: {
        contract: 'companion-v1',
        context: body.expected_context,
        access,
        ...(state === 'off'
          ? {}
          : {
              phone_url:
                'https://' +
                (state === 'ready' ? 'fixture' : 'changed') +
                '.invalid/capture/#kanban',
              phone_grid: staffGrid,
            }),
      },
    };
  });
  await home(page);
  await nav(page, 'Kanban').click();
  const area = page.locator('.lean-area');
  const open = button(area, 'Edit on phone');
  await open.click();
  await expect(area.getByRole('img', { name: 'Open Kanban on a staff phone' })).toBeVisible();
  await expect(
    area.getByText('https://fixture.invalid/capture/#kanban', { exact: true }),
  ).toBeVisible();
  expect(Object.keys(JSON.parse(calls[0])).sort()).toEqual(['expected_context', 'view']);
  for (const mode of ['changed', 'off'] as const) {
    state = mode;
    await button(area, 'Back').click();
    await open.click();
    await expect(area).toContainText(
      mode === 'off'
        ? 'The staff phone site is unavailable.'
        : 'The phone code could not be verified.',
    );
    await expect(area.getByRole('img', { name: 'Open Kanban on a staff phone' })).toHaveCount(0);
  }
});
type ImageCommand = {
  action: 'details' | 'search';
  contact?: string;
  terms?: { query: string; offset: number; consent: boolean };
};
type Params = { expected_context: unknown; command: ImageCommand };

async function visit(page: Page, paged = false) {
  const fixture = leanGuideHandler();
  const state = { changed: false, writes: [] as string[], requests: [] as ImageCommand[] };
  await pilotFor(page, ['kanban']);
  await page.exposeFunction('__leanService', (path: string, raw: string, id?: string) => {
    if (id) state.writes.push(path);
    const result = fixture(path, raw, id);
    if (state.changed && path === '/lean/cards') {
      const access = (result.data as CardsResponse).access;
      if (access) access.revision = '1';
    }
    return result;
  });
  await page.exposeFunction(
    '__imageFixture',
    ({ expected_context, command }: Params, jpeg: string) => {
      state.requests.push(command);
      const common = { context: expected_context, contact };
      if (command.action === 'details') return common;
      return {
        ...common,
        query: command.terms?.query,
        offset: command.terms?.offset,
        next_offset: paged && command.terms?.offset === 0 ? 6 : null,
        skipped: false,
        items: [
          {
            id: command.terms?.offset === 6 ? 457 : 456,
            creator: 'Public Workshop',
            title: 'Washer',
            mime: 'image/jpeg',
            data: command.terms?.offset === 6 ? '/9j/2Q==' : jpeg,
          },
        ],
      };
    },
  );
  await home(page);
  // Synthetic pixels are generated here. No Wikimedia endpoint or real image file is used.
  await page.evaluate(() => {
    const desktop = window as unknown as {
      __imageFixture: (params: Params, image: string) => Promise<unknown>;
      __TAURI_INTERNALS__: {
        invoke: (cmd: string, req: { method: string; params: Params }) => Promise<unknown>;
      };
    };
    const api = desktop.__TAURI_INTERNALS__;
    const invoke = api.invoke.bind(api);
    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 120;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, 160, 120);
    ctx.beginPath();
    ctx.arc(80, 60, 32, 0, 2 * Math.PI);
    ctx.lineWidth = 24;
    ctx.strokeStyle = '#5e7082';
    ctx.stroke();
    const jpeg = canvas.toDataURL('image/jpeg').split(',')[1];
    api.invoke = (cmd, req) =>
      cmd === 'sidecar_call' && req?.method === 'service.kanban.image-search'
        ? desktop.__imageFixture(req.params, jpeg)
        : invoke(cmd, req);
  });
  await nav(page, 'Kanban').click();
  const area = page.locator('.lean-area');
  await button(area, 'New card').click();
  const field = (name: string) => area.getByLabel(name, { exact: true });
  await field('Card ID').fill(practiceBin.card_id);
  await field('Part number').fill('WASHER-25');
  await field('Destination area').fill(practiceBin.area);
  await field('Bin').fill(practiceBin.bin);
  await field('When this many remain').fill(practiceBin.trigger);
  await field('Replenish this many').fill(practiceBin.refill);
  await field('Source area').fill(practiceBin.source);
  expect(state.requests).toEqual([]);
  await button(area, 'Search public images').click();
  const search = area.getByRole('region', { name: 'Search Wikimedia Commons' });
  const words = search.getByLabel('Public search words');
  await expect(words).toHaveValue('');
  await expect(search.getByText(/UTEM’s public contact page/)).toContainText(contact);
  const submit = button(search, 'Search Wikimedia');
  const optIn = search.getByRole('checkbox', { name: /I checked the words/ });
  await words.fill('WASHER-25');
  await expect(optIn).toBeDisabled();
  await words.fill('flat washer');
  await optIn.check();
  await words.fill('steel washer');
  await expect(optIn).not.toBeChecked();
  await expect(submit).toBeDisabled();
  await optIn.check();
  await words.press('Enter');
  expect(state.requests).toEqual([{ action: 'details' }]);
  expect(state.writes).toEqual([]);
  await submit.click();
  await search.getByRole('button', { name: /Review photo/ }).click();
  expect(state.requests).toEqual([
    { action: 'details' },
    { action: 'search', contact, terms: { query: 'steel washer', offset: 0, consent: true } },
  ]);
  await expect(search.getByText(/Public Workshop/)).toContainText('CC0 1.0');
  const attach = button(search, 'Use this photo');
  const checked = search.getByRole('checkbox', { name: /I checked the source/ });
  await checked.check();
  await search.getByLabel('Part photo description').fill('Flat steel washer');
  await expect(checked).not.toBeChecked();
  await expect(attach).toBeDisabled();
  await checked.check();
  return { state, area, search, attach, field };
}

test('Kanban image · deliberate keywords only and saved source survive release @unattended', async ({
  page,
}) => {
  const { state, area, search, attach } = await visit(page);
  await attach.click();
  await expect(search).toHaveCount(0);
  await expect(
    area
      .locator('.lean-photo-field')
      .getByRole('img', { name: /Flat steel washer.*CC0 Commons #456/ }),
  ).toBeVisible();
  expect(state.writes).toEqual([]);
  await button(area, 'Save card').click();
  await expect(area.getByText(/^Version 1 saved\./)).toBeVisible();
  await button(area, 'Back').click();
  await button(area, practiceBin.card_id).click();
  await expect(area.getByRole('heading', { name: 'Card BIN-25' })).toBeVisible();
  await area.getByText('Image source · Wikimedia Commons').click();
  await expect(
    area.getByText('https://commons.wikimedia.org/?curid=456', { exact: true }),
  ).toBeVisible();
  await expect(area.getByText(/Public Workshop/)).toContainText('CC0 1.0');
  await button(area, 'Revise card').click();
  const retained = area
    .locator('.lean-photo-field')
    .getByRole('img', { name: /Flat steel washer.*CC0 Commons #456/ });
  await expect(retained).toBeVisible();
  await expect(retained).toHaveAttribute('src', /^data:image\/jpeg;base64,/);
  await expect.poll(() => retained.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(160);
  expect(state.writes).toEqual(['/lean/save-cards']);
  expect(state.requests).toHaveLength(2);
});

test('Kanban image · changed policy blocks attaching and preserves unsaved fields @unattended', async ({
  page,
}) => {
  const { state, area, search, attach, field } = await visit(page);
  state.changed = true;
  await attach.click();
  await expect(search.getByRole('alert')).toContainText('card or your access changed');
  await button(search, 'Close search').click();
  await expect(field('Part number')).toHaveValue('WASHER-25');
  await expect(area.locator('.lean-photo-field img')).toHaveCount(0);
  expect(state.requests).toHaveLength(2);
  expect(state.writes).toEqual([]);
});

test('Kanban image · broken second-page preview cannot be confirmed and returning preserves the draft @unattended', async ({
  page,
}) => {
  const { state, search, field, attach } = await visit(page, true);
  await button(search, 'Back to photos').click();
  await button(search, 'Next photos').click();
  await expect(search).toContainText('Page 2');
  await search.getByRole('button', { name: /Review photo/ }).click();
  await expect(search.getByRole('alert')).toContainText('photo results could not be verified');
  await search.getByLabel('Part photo description').fill('Could not see washer');
  const checked = search.getByRole('checkbox', { name: /I checked the source/ });
  await expect(checked).toBeDisabled();
  await expect(attach).toBeDisabled();
  await button(search, 'Back to photos').click();
  await button(search, 'Previous photos').click();
  await expect(search).toContainText('Page 1');
  await search.getByRole('button', { name: /Review photo/ }).click();
  await expect(checked).toBeEnabled();
  await expect(checked).not.toBeChecked();
  await expect(search.getByLabel('Part photo description')).toHaveValue('');
  await expect(field('Part number')).toHaveValue('WASHER-25');
  expect(state.requests.slice(1).map((command) => command.terms?.offset)).toEqual([0, 6, 0]);
  expect(JSON.stringify(state.requests)).not.toContain('WASHER-25');
  expect(state.writes).toEqual([]);
});
