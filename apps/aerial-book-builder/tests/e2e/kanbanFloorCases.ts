import { expect, test, type Locator } from '@playwright/test';
import jsQR from 'jsqr';
import { button } from './guideMovie';
import { attachPracticeDiagram } from './leanGuideFixture';
import { floor } from './kanbanFloorFixture';

const buying = { annotation: { type: 'purchasing-enabled' } };
const menu = (area: Locator, name: string) => area.getByRole('combobox', { name, exact: true });
const scan = async (area: Locator, code: string) => {
  const entry = area.getByLabel('Scan code or enter card ID');
  await entry.fill(code);
  await entry.press('Enter');
};

// Decode the actual preview pixels, including browser rounding and the white margin.
async function readSymbol(ticket: Locator, index = 0) {
  const image = ticket.locator('svg.lean-qr').nth(index);
  const png = await image.screenshot();
  const { pixels, width, height } = await image.evaluate(async (_, bytes) => {
    const bitmap = await createImageBitmap(
      new Blob([Uint8Array.from(bytes)], { type: 'image/png' }),
    );
    const { width, height } = bitmap;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    return { width, height, pixels: Array.from(ctx.getImageData(0, 0, width, height).data) };
  }, Array.from(png));
  return jsQR(Uint8ClampedArray.from(pixels), width, height)?.data;
}

test('Kanban floor · custom fields, readable header ink and independent print language in the live proof @unattended', async ({
  page,
}) => {
  const { area, state } = await floor(page, 'designer');
  await button(area, 'New card').click();
  const field = (name: string) => area.getByLabel(name, { exact: true });
  await field('Part number').fill('BRKT');
  await field('Custom field 1').fill('West');
  await field('Custom field 2').fill('0012');
  await menu(area, 'Print language').selectOption('es');
  await area.getByRole('checkbox', { name: 'Custom header color' }).check();
  await field('Header color · #').fill('#005E54');
  await menu(area, 'Header text color').selectOption('white');
  const proof = area.locator('.kb-proof .kb-ticket');
  await expect(proof).toContainText('West');
  await expect(proof).toContainText('0012');
  await expect(proof).toHaveAttribute('lang', 'es');
  await expect(proof.locator('.kb-top b')).toHaveCSS('color', 'rgb(255, 255, 255)');
  await expect(proof.locator('.kb-top')).toHaveCSS('background-color', 'rgb(0, 94, 84)');
  await menu(area, 'Header text color').selectOption('black');
  const warning = area.getByText(
    'Choose a six-digit header color and readable black or white text.',
    { exact: true },
  );
  await expect(warning).toBeVisible();
  await menu(area, 'Header text color').selectOption('auto');
  await expect(warning).toHaveCount(0);
  await menu(area, 'Print language').selectOption('ar');
  await expect(proof).toHaveAttribute('dir', 'rtl');
  await expect(proof).toContainText('0012');
  await expect(proof.locator('.kb-top b')).toHaveCSS('color', 'rgb(255, 255, 255)');
  expect(state.writes).toEqual([]);
});

test('Kanban floor · released Spanish pull card keeps custom captions, both values and the refill code @unattended', async ({
  page,
}) => {
  const { area, state } = await floor(page, 'appearance');
  await button(area, 'BIN-24').click();
  await button(area, 'Preview labels').click();
  await menu(area, 'Template').selectOption('pull');
  await menu(area, 'Cut size').selectOption('a6');
  const ticket = area.locator('.kb-print-preview .kb-ticket[data-size="a6"]').first();
  await expect(ticket).toHaveAttribute('lang', 'es');
  await expect(ticket).toContainText('Fixture Jig 193');
  await expect(ticket).toContainText('Lot 0012');
  await expect(ticket.locator('.kb-top b')).toHaveCSS('color', 'rgb(0, 0, 0)');
  await expect(ticket.locator('.kb-top')).toHaveCSS('background-color', 'rgb(205, 239, 188)');
  expect(await readSymbol(ticket)).toBe('KB/BIN-24/2');
  expect(
    await ticket.evaluate((el) =>
      Math.max(el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight),
    ),
  ).toBeLessThanOrEqual(1);
  expect(state.writes).toEqual([]);
});

test('Kanban floor · mixed case Code 128 fits both bin labels with scannable refill codes @unattended', async ({
  page,
}) => {
  const { area, state } = await floor(page, 'barcode');
  await button(area, 'BIN-24').click();
  await button(area, 'Preview labels').click();
  await menu(area, 'Template').selectOption('bin');
  for (const size of ['credit', 'a6', 'standard']) {
    await menu(area, 'Cut size').selectOption(size);
    const labels = area.locator('.kb-print-preview .kb-ticket[data-size="' + size + '"]');
    await expect(labels).toHaveCount(2);
    for (const label of await labels.all()) {
      const bars = label.getByRole('img', { name: 'Code 128 BRKT/a-5.01', exact: true });
      await expect(bars).toBeVisible();
      await expect(bars).toHaveAttribute('viewBox', '0 0 180 25');
      expect(
        await label.evaluate((el) => {
          const bounds = el.getBoundingClientRect(),
            bars = el.querySelector('.kb-bars')!.getBoundingClientRect(),
            qr = el.querySelector('.lean-qr')!.getBoundingClientRect();
          return (
            bars.bottom <= bounds.bottom + 1 &&
            bars.left >= bounds.left - 1 &&
            bars.right <= bounds.right + 1 &&
            (bars.top >= qr.bottom - 1 || bars.right <= qr.left + 1)
          );
        }),
      ).toBe(true);
      if (size === 'credit') expect(await readSymbol(label)).toBe('KB/BIN-24/2');
    }
  }
  expect(state.writes).toEqual([]);
});

test('Kanban floor · save both bin labels and the pull card at print size for independent scanning @unattended', async ({
  page,
}, info) => {
  test.slow();
  const { area, state } = await floor(page, 'barcode');
  await button(area, 'BIN-24').click();
  await button(area, 'Preview labels').click();
  await menu(area, 'Paper').selectOption('a4');
  // Save a snapshot of the verified print portal before React removes it.
  // Calling only the synthetic recorder avoids any printer or native dialog.
  await page.evaluate(() => {
    const record = window.print;
    window.print = () => {
      const paper = document.querySelector('body > article.lean-paper');
      if (!paper) throw Error('No verified labels for printing');
      const copy = document.createElement('template');
      copy.id = 'verified-card-print';
      copy.content.appendChild(paper.cloneNode(true));
      document.body.appendChild(copy);
      record();
    };
  });
  for (const [kind, size] of [
    ['bin', 'credit'],
    ['bin', 'a6'],
    ['bin', 'standard'],
    ['pull', 'a6'],
  ] as const) {
    await menu(area, 'Template').selectOption(kind);
    await menu(area, 'Cut size').selectOption(size);
    const preview = area.locator('.kb-print-preview .kb-ticket[data-size="' + size + '"]');
    await expect(preview).toHaveCount(kind === 'bin' ? 2 : 1);
    await button(area, 'Print or save PDF').click();
    await expect(page.locator('template#verified-card-print')).toHaveCount(1);
    await expect(page.locator('body > article.lean-paper')).toHaveCount(0);
    await page.evaluate(() => {
      const copy = document.querySelector<HTMLTemplateElement>('#verified-card-print')!;
      document.body.appendChild(copy.content);
      copy.remove();
    });
    try {
      await expect(page.locator('body > article.lean-paper .kb-bars svg')).toHaveCount(
        kind === 'bin' ? 2 : 1,
      );
      await page.pdf({
        path: info.outputPath('scan-' + kind + '-' + size + '.pdf'),
        preferCSSPageSize: true,
        printBackground: true,
      });
    } finally {
      await page.evaluate(() => document.querySelector('body > article.lean-paper')!.remove());
    }
  }
  expect(state.writes).toEqual([]);
});

test('Kanban floor · all four exact cut sizes, scannable labels and remembered batch paper @unattended', async ({
  page,
}) => {
  test.slow();
  const { area, state } = await floor(page, 'paper');
  await area.getByRole('checkbox', { name: 'Select this page' }).check();
  await button(area, 'Preview selected (2)').click();
  await menu(area, 'Paper').selectOption('a4');
  await menu(area, 'Template').selectOption('pull');
  const preview = area.locator('.kb-print-preview');
  for (const [size, width, height, sheets] of [
    ['credit', 85.6, 53.98, 1],
    ['a6', 148, 105, 1],
    ['a5', 148, 210, 2],
    ['a4', 210, 297, 2],
  ] as const) {
    await menu(area, 'Cut size').selectOption(size);
    const tickets = preview.locator('.kb-ticket[data-size="' + size + '"]');
    await expect(tickets).toHaveCount(2);
    await expect(preview.locator('.kb-sheet')).toHaveCount(sheets);
    await expect(preview.locator('.kb-sheets')).toHaveAttribute(
      'data-paper',
      size === 'a4' ? 'full' : 'a4',
    );
    for (const index of [0, 1]) {
      const ticket = tickets.nth(index);
      const measured = await ticket.evaluate((box) => {
        const rect = box.getBoundingClientRect();
        return {
          w: (rect.width * 25.4) / 96,
          h: (rect.height * 25.4) / 96,
          overflow: Math.max(
            box.scrollWidth - box.clientWidth,
            box.scrollHeight - box.clientHeight,
          ),
        };
      });
      expect(measured.w).toBeCloseTo(width, 1);
      expect(measured.h).toBeCloseTo(height, 1);
      expect(measured.overflow).toBeLessThanOrEqual(1);
      const code = index === 0 ? 'KB/BIN-24/2' : 'KB/BIN-25/1';
      await expect(ticket.locator('.kb-bottom b')).toHaveText(code);
      expect(await readSymbol(ticket), size + ' ' + code).toBe(code);
    }
    await button(area, 'Print or save PDF').click();
    await expect
      .poll(() => page.evaluate(() => window.__leanPrintedSheets?.length))
      .toBe(['credit', 'a6', 'a5', 'a4'].indexOf(size) + 1);
  }
  expect(await page.evaluate(() => window.__leanPrintedSheets)).toEqual(
    Array.from({ length: 4 }, () => [
      'Pull card · Two bins · KB/BIN-24/2',
      'Pull card · Single bin · KB/BIN-25/1',
    ]),
  );
  await menu(area, 'Cut size').selectOption('a6');
  await menu(area, 'Template').selectOption('bin');
  await button(area, 'Back').click();
  await button(area, 'BIN-24').click();
  await button(area, 'Preview labels').click();
  await expect(menu(area, 'Paper')).toHaveValue('a4');
  await expect(menu(area, 'Cut size')).toHaveValue('a6');
  await expect(menu(area, 'Template')).toHaveValue('bin');
  expect(state.writes).toEqual([]);
});

test(
  'Kanban floor · second email QR selects only its recipients without printing or sending private details @unattended',
  buying,
  async ({ page }) => {
    const { area, state } = await floor(page, 'secondMail');
    await button(area, 'BIN-24').click();
    await button(area, 'Preview labels').click();
    await menu(area, 'Cut size').selectOption('a6');
    await menu(area, 'Template').selectOption('back');
    await menu(area, 'QR action').selectOption('supplier');
    await menu(area, 'Second QR on the back').selectOption('supplier2');
    const ticket = area.locator('.kb-print-preview .kb-ticket');
    await expect(ticket).not.toContainText('example.invalid');
    await expect(ticket).not.toContainText('New pack');
    expect(await readSymbol(ticket)).toBe('KB/BIN-24/2/SUPPLIER');
    const code = await readSymbol(ticket, 1);
    expect(code).toBe('KB/BIN-24/2/SUPPLIER2');
    await button(area, 'Back').click();
    await button(area, 'Back').click();
    await scan(area, code!);
    await expect(menu(area, 'Email template')).toHaveValue('second');
    await expect(area.getByLabel('To', { exact: true })).toHaveValue(
      'west@example.invalid, shop@example.invalid',
    );
    await expect(area.getByLabel('BCC', { exact: true })).toHaveCount(0);
    await button(area, 'Show saved BCC').click();
    await expect(area.getByLabel('BCC', { exact: true })).toHaveValue('private@example.invalid');
    await menu(area, 'Email template').selectOption('primary');
    await expect(area.getByLabel('To', { exact: true })).toHaveValue('orders@example.invalid');
    await expect(area.getByLabel('BCC', { exact: true })).toHaveCount(0);
    await expect(button(area, 'Request refill · 40 EA')).toHaveCount(0);
    expect(state.writes).toEqual([]);
  },
);

test(
  'Kanban floor · versioned write-on purchase fields, freight and private supplier scan @unattended',
  buying,
  async ({ page }) => {
    const { area, state } = await floor(page, 'buy');
    await button(area, 'BIN-24').click();
    await button(area, 'Preview labels').click();
    await menu(area, 'Cut size').selectOption('a4');
    await menu(area, 'Template').selectOption('back');
    const ticket = area.locator('.kb-print-preview .kb-ticket');
    for (const text of [
      'Vendor',
      'Practice Supply',
      'Packs',
      '3 PACK',
      '4 days',
      'Price USD 9.25',
      'Freight USD 2.50',
      'Date ordered',
      'PO number',
      'Delivery date',
    ])
      await expect(ticket).toContainText(text);
    await expect(ticket.locator('.kb-pencil span')).toHaveCount(30);
    await expect(ticket).not.toContainText('example.invalid');
    expect(await ticket.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
    await button(area, 'Print or save PDF').click();
    await expect.poll(() => page.evaluate(() => window.__leanPrintedSheets?.length)).toBe(1);
    await expect(button(area, 'Confirm labels placed')).toHaveCount(0);
    await menu(area, 'Template').selectOption('pull');
    await menu(area, 'QR action').selectOption('supplier');
    await expect(ticket).toContainText('Component');
    const code = await readSymbol(ticket);
    expect(code).toBe('KB/BIN-24/2/SUPPLIER');
    await button(area, 'Back').click();
    await button(area, 'Back').click();
    await scan(area, code!);
    await expect(area.getByLabel('Supplier link 1', { exact: true })).toHaveValue(
      'https://one.example.invalid/part',
    );
    await expect(area.getByLabel('Supplier link 2', { exact: true })).toHaveValue(
      'https://two.example.invalid/part',
    );
    await expect(area.getByLabel('To', { exact: true })).toHaveValue('orders@example.invalid');
    await expect(button(area, 'Request refill · 40 EA')).toHaveCount(0);
    await expect(area.locator('a[href^="mailto:"],a[href*="example.invalid"]')).toHaveCount(0);
    expect(state.writes).toEqual([]);
  },
);

test(
  'Kanban floor · design a Buy card, switch templates and print two private Standard back actions @unattended',
  buying,
  async ({ page }) => {
    test.slow();
    const { area, state } = await floor(page, 'designer');
    await button(area, 'New card').click();
    const field = (name: string) => area.getByLabel(name, { exact: true });
    await menu(area, 'Setup').selectOption('two');
    await menu(area, 'Supply action').selectOption('buy');
    for (const [name, value] of [
      ['Card ID', 'BIN-25'],
      ['Part number', 'W25'],
      ['Description (optional)', 'Washer'],
      ['Destination area', 'Stores'],
      ['First bin', 'L'],
      ['Second bin', 'R'],
      ['When this many remain', '12'],
      ['Replenish this many', '48'],
      ['Supplier', 'West'],
      ['Order quantity (optional)', '2'],
      ['Purchase unit (optional)', 'BOX'],
      ['Lead days (optional)', '3'],
      ['Approved SOP ID (optional)', 'INS-10'],
      ['Supplier email', 'orders@example.invalid'],
      ['CC (comma separated)', 'buyer@example.invalid'],
      ['BCC (comma separated)', 'private@example.invalid'],
      ['Supplier link', 'https://one.example.invalid/part'],
      ['Second link', 'https://two.example.invalid/pack'],
      ['Quoted price', '6.50'],
      ['Freight', '2.00'],
      ['Tags (comma separated)', 'West, Hardware'],
      ['Supplier item (optional)', 'W-25'],
      ['Code 39 barcode (optional)', 'W25'],
    ])
      await field(name).fill(value);
    await menu(area, 'Barcode format').selectOption('128');
    await expect(field('Code 128')).toHaveValue('W25');
    await field('Code 128').fill('Work/25a');
    await area.getByRole('checkbox', { name: 'Print barcode on bin labels' }).check();
    await menu(area, 'Barcode format').selectOption('39');
    await expect(field('Code 39 barcode (optional)')).toHaveValue('Work/25a');
    await field('Code 39 barcode (optional)').fill('W25');
    await area.getByRole('checkbox', { name: 'Print barcode on bin labels' }).uncheck();
    await attachPracticeDiagram(field('Photo'));
    await field('Image description').fill('Practice washer');
    await menu(area, 'Band color').selectOption('violet');
    await menu(area, 'Pull card QR').selectOption('supplier');
    await area.getByText('Change printed field labels', { exact: true }).click();
    await field('Source label').fill('Vendor');
    await area.locator('summary').filter({ hasText: 'Label · Part number' }).click();
    await field('Label · PO number').fill('Order ref');
    await field('Label · Part number').fill('Part');
    const proof = area.locator('.kb-proof .kb-ticket');
    await menu(area, 'Card template').selectOption('write_on');
    await expect(proof).toContainText('Order ref');
    await expect(proof).toContainText('Vendor West');
    await expect(proof).toContainText('Price USD 6.50');
    await menu(area, 'Card template').selectOption('standard');
    await expect(proof.locator('.kb-pencil')).toHaveCount(0);
    await expect(proof).toHaveAttribute('data-color', 'violet');
    await expect(field('Second link')).toHaveValue('https://two.example.invalid/pack');
    await expect(menu(area, 'Pull card QR')).toHaveValue('supplier');
    await expect(proof).toContainText('QR after release');
    expect(state.writes).toEqual([]);
    await button(area, 'Save card').click();
    await expect(area.getByText(/^Version 1 saved\./)).toBeVisible();
    expect(state.saved).toMatchObject({
      source_kind: 'buy',
      source: 'West',
      lead_days: 3,
      stock_unit: 'EA',
      order_quantity: '2',
      order_unit: 'BOX',
      bin: 'L',
      second_bin: 'R',
      trigger: '12',
      refill: '48',
      procedure_id: 'INS-10',
      design: {
        template: 'standard',
        qr_target: 'supplier',
        color: 'violet',
        barcode: 'W25',
        item_code: 'W-25',
        tags: ['West', 'Hardware'],
        headings: { source: 'Vendor', order_number: 'Order ref', part: 'Part' },
      },
      supplier: {
        email: 'orders@example.invalid',
        cc: ['buyer@example.invalid'],
        bcc: ['private@example.invalid'],
        links: ['https://one.example.invalid/part', 'https://two.example.invalid/pack'],
        price: '6.50',
        carriage: '2.00',
        currency: 'USD',
      },
      photo: { alt: 'Practice washer' },
    });
    await button(area, 'Preview labels').click();
    await menu(area, 'Template').selectOption('back');
    const qr = menu(area, 'Second QR on the back');
    const ticket = area.locator('.kb-print-preview .kb-ticket');
    await expect(qr).toHaveValue('');
    await expect(ticket.locator('svg.lean-qr')).toHaveCount(1);
    await expect(ticket).toContainText('Price USD 6.50');
    await qr.selectOption('supplier');
    await expect(area.getByRole('alert')).toContainText('BIN-25 needs two different QR actions');
    await expect(button(area, 'Print or save PDF')).toHaveCount(0);
    await qr.selectOption('procedure');
    for (const size of ['credit', 'a6', 'a5', 'a4']) {
      await menu(area, 'Cut size').selectOption(size);
      await expect(ticket).toHaveAttribute('data-size', size);
      await expect(ticket.locator('svg.lean-qr')).toHaveCount(2);
      await expect(ticket.getByRole('img', { name: 'Code 39 W25', exact: true })).toBeVisible();
      await expect(ticket.locator('.kb-pencil')).toContainText('Order ref');
      await expect(ticket).not.toContainText(/example\.invalid|Price USD|Freight USD|6\.50|2\.00/);
      await expect(ticket.locator('img,a')).toHaveCount(0);
      const overflow = await ticket.evaluate((el) =>
        Math.max(el.scrollHeight - el.clientHeight, el.scrollWidth - el.clientWidth),
      );
      expect(overflow, size).toBeLessThanOrEqual(1);
      expect(await readSymbol(ticket, 0), size).toBe('KB/BIN-25/1/SUPPLIER');
      expect(await readSymbol(ticket, 1), size).toBe('KB/BIN-25/1/SOP');
    }
    state.missingProcedure = true;
    await button(area, 'Print or save PDF').click();
    await expect(area.getByRole('alert')).toContainText('Check the current codes before printing.');
    expect(await page.evaluate(() => window.__leanPrintedSheets)).toEqual([]);
    state.missingProcedure = false;
    await button(area, 'Print or save PDF').click();
    await expect.poll(() => page.evaluate(() => window.__leanPrintedSheets?.length)).toBe(1);
    await expect(button(area, 'Confirm labels placed')).toHaveCount(0);
    await menu(area, 'Template').selectOption('pull');
    await expect(qr).toHaveCount(0);
    await expect(ticket.locator('svg.lean-qr')).toHaveCount(1);
    expect(state.writes).toEqual(['/lean/save-cards']);
  },
);

test('Kanban floor · a second SOP scan verifies the second link before opening the approved instructions @unattended', async ({
  page,
}) => {
  const { area, state } = await floor(page, 'secondSop');
  await button(area, 'BIN-24').click();
  await expect(button(area, 'View second SOP')).toBeVisible();
  await button(area, 'Preview labels').click();
  await menu(area, 'Template').selectOption('first');
  await menu(area, 'QR action').selectOption('procedure2');
  const code = await readSymbol(area.locator('.kb-print-preview .kb-ticket'));
  expect(code).toBe('KB/BIN-24/2/SOP2');
  await button(area, 'Back').click();
  await button(area, 'Back').click();
  await scan(area, code!);
  const open = button(area, 'View procedure INS-10');
  await expect(open).toBeVisible();
  await expect(button(area, 'Request refill · 40 EA')).toHaveCount(0);
  state.missingProcedure = true;
  await open.click();
  await expect(area.getByRole('alert')).toBeVisible();
  expect(state.opened).toEqual([]);
  state.missingProcedure = false;
  await open.click();
  await expect(page.locator('.lean-area')).toContainText('Verify clip spacing');
  expect(state.opened[0]?.procedure_id).toBe('INS-10');
  expect(state.writes).toEqual([]);
});

test('Kanban floor · a procedure label checks the card again and opens the current approval @unattended', async ({
  page,
}) => {
  const { area, state } = await floor(page, 'scan');
  await button(area, 'BIN-24').click();
  await button(area, 'Preview labels').click();
  await menu(area, 'Template').selectOption('first');
  await menu(area, 'QR action').selectOption('procedure');
  const code = await readSymbol(area.locator('.kb-print-preview .kb-ticket'));
  expect(code).toBe('KB/BIN-24/2/SOP');
  await button(area, 'Back').click();
  await button(area, 'Back').click();
  await scan(area, code!);
  await expect(button(area, 'Request refill · 40 EA')).toHaveCount(0);
  const open = button(area, 'View procedure INS-10');
  await expect(open).toBeVisible();
  state.changed = true;
  await open.click();
  await expect(area.getByRole('alert')).toContainText('Card BIN-24 changed');
  state.changed = false;
  state.withdrawn = true;
  await open.click();
  await expect(area.getByRole('alert')).toContainText('Your selection changed');
  expect(state.opened).toEqual([]);
  state.withdrawn = false;
  await open.click();
  const instructions = page.locator('.lean-area');
  await expect(instructions).toContainText('Verify clip spacing');
  await expect(instructions).toContainText('INS-10 · Revision 3 · approved');
  await expect(
    instructions.getByRole('heading', { name: 'Match the clip', exact: true }),
  ).toBeVisible();
  await button(instructions, 'Next step').click();
  await expect(instructions).toContainText('Measure between the two inside faces of the clip.');
  expect(state.opened[0]?.procedure_id).toBe('INS-10');
  expect(state.opened[0]?.revision).toBeFalsy();
  expect(state.reads.filter((x) => x === 'BIN-24 summary').length).toBeGreaterThanOrEqual(3);
  expect(state.writes).toEqual([]);
});

test('Kanban floor · first and second bin placement, print history and a page boundary revision comparison @unattended', async ({
  page,
}) => {
  const { area, state } = await floor(page, 'bins');
  await button(area, 'BIN-24').click();
  const facts = area.locator('.kb-facts .kb-bin-status');
  await expect(facts).toContainText('A1 · Print due');
  await expect(facts).toContainText('A2 · Print due');
  for (const [layout, bin, other] of [
    ['first', 'A1', 'A2'],
    ['second', 'A2', 'A1'],
  ] as const) {
    await button(area, 'Preview labels').click();
    await menu(area, 'Template').selectOption(layout);
    await menu(area, 'Cut size').selectOption('a6');
    await expect(area.locator('.kb-print-preview .kb-place')).toHaveText('Stores · ' + bin);
    const stateView = area.locator('.kb-print-state');
    const place = button(stateView, 'Confirm labels placed');
    await expect(place).toBeDisabled();
    await button(stateView, 'Confirm printed').click();
    await expect(stateView.locator('.kb-bin-status')).toContainText(bin + ' · Printed');
    await expect(stateView.locator('.kb-bin-status')).toContainText(
      other + (layout === 'first' ? ' · Print due' : ' · Placed'),
    );
    if (layout === 'first') {
      await menu(area, 'Template').selectOption('second');
      await expect(place).toBeDisabled();
      await menu(area, 'Template').selectOption('both');
      await expect(place).toBeDisabled();
      await menu(area, 'Template').selectOption('first');
    }
    await place.click();
    await expect(facts).toContainText(bin + ' · Placed');
    await expect(facts).toContainText(other + (layout === 'first' ? ' · Print due' : ' · Placed'));
  }
  expect(
    state.commands.map(({ action, layout, expected_prints }) => [action, layout, expected_prints]),
  ).toEqual([
    ['printed', 'first', ['0']],
    ['place', 'first', ['1']],
    ['printed', 'second', ['2']],
    ['place', 'second', ['3']],
  ]);
  expect(
    state.commands.every((item) => item.cards[0].key === 'BIN-24' && item.cards[0].version === '2'),
  ).toBe(true);
  await button(area, 'Version history').click();
  const activity = area.getByRole('table').filter({ hasText: 'Size and layout' });
  await expect(activity.getByRole('row')).toHaveCount(5);
  await expect(activity.getByRole('row').nth(1)).toContainText('Second bin only');
  await expect(activity.getByRole('row').nth(2)).toContainText('A6 · 148 × 105 mm');
  await expect(activity.getByRole('row').nth(3)).toContainText('First bin only');
  await expect(activity).toContainText('Drew Chen');
  const summary = area.locator('summary').filter({ hasText: 'V2 · CLIP-24' });
  await expect(summary).toContainText('2026');
  await summary.click();
  await expect(area.getByText('Drew Chen', { exact: true }).first()).toBeVisible();
  await expect(area).toContainText('Move the pair to Stores');
  await area.getByText('Show changes · V1 → V2', { exact: true }).click();
  const changes = area.locator('details details .kb-compare');
  await expect(changes.getByRole('columnheader')).toHaveText(['Field', 'V1', 'V2']);
  await expect(changes.getByRole('row').filter({ hasText: 'Source' }).getByRole('cell')).toHaveText(
    ['East', 'Practice Supply'],
  );
  await expect(
    changes.getByRole('row').filter({ hasText: 'Second bin' }).getByRole('cell'),
  ).toHaveText(['L2', 'A2']);
  await expect(changes.getByRole('row').filter({ hasText: 'Trigger' })).toHaveCount(0);
});

test('Kanban floor · site defaults, original labels, editable captions and a reviewed update to earlier cards @unattended', async ({
  page,
}) => {
  const { area, state } = await floor(page, 'settings');
  const field = (name: string) => area.getByLabel(name, { exact: true });
  await button(area, 'Kanban settings').click();
  await area
    .getByText('Label · Part number, Description, Price, Write-on', { exact: true })
    .click();
  await field('Label · Description').fill('Material');
  await field('Label · PO number').fill('Ticket');
  await field('Source label').fill('Vendor');
  await button(area, 'Restore original labels').click();
  await expect(field('Source label')).toHaveValue('From');
  await expect(field('Label · Description')).toHaveValue('');
  await field('Label · Description').fill('Component');
  await field('Label · PO number').fill('Order ref.');
  await field('Source label').fill('Vendor');
  await button(area, 'Save Kanban settings').click();
  await expect(area).toContainText('Kanban settings saved.');
  expect(state.policy).toMatchObject({
    description: 'Component',
    order_number: 'Order ref.',
    source: 'Vendor',
  });
  await button(area, 'New card').click();
  await area.getByText('Change printed field labels', { exact: true }).click();
  await area
    .getByText('Label · Part number, Description, Price, Write-on', { exact: true })
    .click();
  await expect(field('Label · Description')).toHaveValue('Component');
  await field('Description (optional)').fill('Spacer');
  await field('Label · Description').fill('Component type');
  await expect(area.locator('.kb-proof')).toContainText('Component type Spacer');
  await button(area, 'Use site labels').click();
  await expect(field('Label · Description')).toHaveValue('Component');
  await button(area, 'Cancel').click();
  await button(area, 'BIN-24').click();
  await button(area, 'Preview labels').click();
  await expect(area.locator('.kb-print-preview')).not.toContainText('Component');
  await button(area, 'Back').click();
  await button(area, 'Back').click();
  await area.getByRole('checkbox', { name: 'Select this page' }).check();
  await button(area, 'Edit selected').click();
  await area.getByLabel('Use current site labels').check();
  const differences = area.locator('.kb-batch .kb-compare');
  await expect(
    differences.getByRole('row').filter({ hasText: 'Description label' }).getByRole('cell'),
  ).toHaveText(['—', 'Component']);
  await expect(
    differences.getByRole('row').filter({ hasText: 'Source label' }).getByRole('cell'),
  ).toHaveText(['From', 'Vendor']);
  await expect(differences).toContainText('Order ref.');
  await button(area, 'Cancel').click();
  expect(state.writes).toEqual(['/lean/kanban-settings']);
});
