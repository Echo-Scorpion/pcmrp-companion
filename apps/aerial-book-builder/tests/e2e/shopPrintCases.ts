import { test, expect, type Page } from '@playwright/test';
import { pilotFor } from './pilotFixture';
import { home, button, nav } from './guideMovie';
import { registerLeanFixture } from './leanGuideFixture';
import { createPickFixture } from './guidePickFixture';
import { registerSalesGuide } from './guideSalesFixture';
import { renderedPages } from './purchasingMrpCases';

const sheet = 'body > .lean-paper, body > .sales-paper, body > .pick-print';

async function checkPickHeadings(pdf: Buffer) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: Uint8Array.from(pdf), useSystemFonts: true });
  try {
    const file = await task.promise;
    for (let number = 1; number <= file.numPages; number++) {
      const content = await (await file.getPage(number)).getTextContent();
      const labels = content.items.flatMap((item) =>
        'str' in item && item.str.trim() ? [{ text: item.str, y: Number(item.transform[5]) }] : [],
      );
      // A detached or floating signature can be searchable while covering the first pick.
      // PDF coordinates increase toward the top of the page.
      const baseline = (pattern: RegExp) => {
        const matches = labels.filter((label) => pattern.test(label.text));
        expect(matches, 'page ' + number + ' · ' + pattern.source).toHaveLength(1);
        return matches[0].y;
      };
      const header = baseline(/Order \/ line/);
      for (const identity of [/Picked by/, /Source a{12}/]) {
        expect(baseline(identity) - header).toBeGreaterThan(11);
      }
      const lines = labels.filter((label) => /^ROW-\d{3}$/.test(label.text.trim()));
      expect(lines.length).toBeGreaterThan(0);
      expect(header - Math.max(...lines.map((line) => line.y))).toBeGreaterThan(9);
    }
  } finally {
    await task.destroy();
  }
}

// These print portals disappear as soon as the blocking print dialog returns. Keep a
// detached copy of precisely what was offered, then let Chromium paginate the real CSS.
async function printPages(page: Page, label: string) {
  await page.evaluate((selector) => {
    window.print = () => {
      const portals = document.querySelectorAll(selector);
      if (portals.length !== 1) throw new Error('Expected one print document');
      const copy = document.createElement('template');
      copy.id = 'paper-snapshot';
      copy.content.append(portals[0].cloneNode(true));
      document.body.append(copy);
    };
  }, sheet);
  await button(page, label).click();
  const snapshot = page.locator('template#paper-snapshot');
  await expect(snapshot).toHaveCount(1);
  await expect(page.locator(sheet)).toHaveCount(0);
  await snapshot.evaluate((element) => {
    if (!(element instanceof HTMLTemplateElement)) throw new Error('Missing paper copy');
    document.body.append(element.content);
    element.remove();
  });
  try {
    const pdf = await page.pdf({ preferCSSPageSize: true, format: 'Letter' });
    if (label === 'Print pick sheet') await checkPickHeadings(pdf);
    const pages = await renderedPages(pdf);
    expect(pages.length).toBeGreaterThan(0);
    for (const text of pages) {
      expect(text.trim()).not.toBe('');
      expect(text).not.toMatch(/Collapse side menu|Print or save PDF|Connected/);
    }
    return pages;
  } finally {
    await page.locator(sheet).evaluateAll((nodes) => nodes.forEach((node) => node.remove()));
  }
}

test('shop print · released pick pages carry their own identity and the exact filtered lines', async ({
  page,
}) => {
  await pilotFor(page);
  const fixture = createPickFixture();
  const id = 'WO-0000000000001042';
  const lines = Array.from({ length: 57 }, (_, i) => String(i + 1).padStart(3, '0'));
  await page.exposeFunction('__pickFixture', (...args: Parameters<typeof fixture>) => {
    const reply = fixture(...args);
    if ('plan' in reply) {
      const [sample] = reply.plan.rows;
      reply.plan.rows = lines.map((line_id, i) => ({
        ...sample,
        line_id,
        part_number: 'ROW-' + line_id,
        bin: 'A-' + line_id,
        description:
          i % 5 ? 'Retaining clip' : 'Weld bracket with multiple holes, keep flat edge up',
      }));
    }
    return reply;
  });
  await home(page);
  await nav(page, 'Pick Lists').click();
  await page.getByRole('checkbox', { name: id, exact: true }).check();
  await button(page, 'Build pick sheet').click();
  const pages = await printPages(page, 'Print pick sheet');
  expect(pages.length).toBeGreaterThan(1);
  expect(pages.length).toBeLessThanOrEqual(5);
  for (const [i, text] of pages.entries()) {
    for (const label of [
      id,
      'Order / line',
      'Journal #0',
      'Source aaaaaaaaaaaa',
      'Rehearsal only',
      'Picked by',
      'Checked by',
      'ROW-',
      'Page ' + (i + 1) + ' of ' + pages.length,
    ])
      expect(text).toContain(label);
  }
  expect(pages.join(' ').match(/ROW-\d{3}/g)).toEqual(lines.map((id) => 'ROW-' + id));
  await page.getByLabel('Find a line', { exact: true }).fill('ROW-017');
  await expect(
    page.getByRole('region', { name: 'Pick sheet lines' }).getByText('ROW-001', { exact: true }),
  ).toHaveCount(0);
  const filtered = await printPages(page, 'Print pick sheet');
  expect(filtered).toHaveLength(1);
  expect(filtered[0]).toContain('1 of 57 rows');
  expect(filtered[0]).toContain('A-017');
  expect(filtered[0]).not.toMatch(/ROW-001|ROW-057/);
});

test('shop print · approved Spanish steps keep their limits, warning and source note', async ({
  page,
}) => {
  await pilotFor(page);
  await registerLeanFixture(page);
  await home(page);
  await nav(page, 'Procedures').click();
  const area = page.locator('.lean-area');
  await button(area, 'Verify clip spacing').click();
  await area.getByRole('combobox', { name: 'Language' }).selectOption('es');
  await button(area, 'Print preview').click();
  const pages = await printPages(page, 'Print or save PDF');
  expect(pages).toHaveLength(1);
  for (const label of [
    'INS-10',
    'Revisión 3',
    'Nota original (inglés)',
    'Measure between the two inside faces.',
    'Advertencia',
    'CLIP-24',
    'Resultado esperado',
    'Verificación obligatoria',
    '12 a 14 mm',
    'Realizado por',
  ])
    expect(pages[0]).toContain(label);
  expect(pages[0]).not.toMatch(/Warning|Required check|12 to 14 mm/);
});

test('shop print · sales schedule omits prices, acknowledgment and report preserve totals', async ({
  page,
}) => {
  await pilotFor(page);
  await registerSalesGuide(page);
  await home(page);
  await nav(page, 'Sales Orders').click();
  await button(page, 'Companion orders').click();
  await button(page, 'CS-000012').click();
  const ack = await printPages(page, 'Print acknowledgment');
  expect(ack).toHaveLength(1);
  for (const value of ['CS-000012', 'PO-102', 'FAB-001', '12.50', '125.00'])
    expect(ack[0]).toContain(value);
  const schedule = await printPages(page, 'Print schedule');
  expect(schedule).toHaveLength(1);
  expect(schedule[0]).toContain('FAB-001');
  expect(schedule[0]).not.toMatch(/12\.50|125\.00/);
  await button(page.getByRole('navigation', { name: 'Sales views' }), 'Reports').click();
  await expect(
    page
      .getByRole('region', { name: 'Sales totals by currency and unit' })
      .getByText('USD 87.50', { exact: true }),
  ).toBeVisible();
  const report = await printPages(page, 'Print report');
  expect(report).toHaveLength(1);
  expect(report[0]).toContain('87.50');
  expect(report[0]).toMatch(/1 line\b/);
  expect(report[0]).not.toContain('1 lines');
});

test('shop print · each Kanban sheet preserves its cut labels, trigger and replenishment quantities', async ({
  page,
}) => {
  await pilotFor(page);
  await registerLeanFixture(page);
  await home(page);
  await nav(page, 'Kanban').click();
  const area = page.locator('.lean-area');
  await area.getByRole('checkbox', { name: 'Select BIN-24', exact: true }).check();
  await button(area, 'Preview selected (1)').click();
  await expect(area.getByRole('img', { name: 'KB/BIN-24/2' }).first()).toBeVisible();
  for (const [size, count] of [
    ['standard', 1],
    ['compact', 1],
    ['large', 2],
    ['credit', 1],
    ['a6', 2],
    ['a5', 3],
    ['a4', 3],
  ] as const) {
    await area.getByRole('combobox', { name: 'Cut size' }).selectOption(size);
    const pages = await printPages(page, 'Print or save PDF');
    expect(pages).toHaveLength(count);
    expect(pages.every((text) => text.includes('CLIP-24'))).toBe(true);
    const text = pages.join(' ');
    for (const ref of ['CLIP-24', '20 EA', '40 EA']) expect(text.split(ref)).toHaveLength(4);
    expect(text.match(/Pull card/g)).toHaveLength(1);
    expect(text.match(/Bin label/g)).toHaveLength(2);
  }
});
