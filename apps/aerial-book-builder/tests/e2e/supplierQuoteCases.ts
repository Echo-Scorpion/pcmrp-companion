import { expect, test, type Page } from '@playwright/test';
import type {
  CreateQuoteRequest,
  QuoteDetail,
  QuoteReplyBody,
  QuoteReplyBatch,
  QuoteReply,
  SavePurchaseDraft,
} from '../../src/service/generated/types.gen';
import { splitReplyFixture } from '../fixtures/splitQuoteReply';
import { openPlan, planningRows, renderedPages } from './purchasingMrpCases';
import { catalog, firstSupplier, loadCatalog } from './supplierTermsFixture';
import { openServiceWorkflow } from './serviceNavigation';

declare global {
  interface Window {
    __quoteService?: (
      path: string,
      body: string,
      commandId?: string,
    ) => Promise<{ status: number; data: unknown }>;
  }
}

export async function mockQuoteService(
  page: Page,
  {
    loseFirstResponse = false,
    beforeCreate,
    initial,
    saveBatch,
  }: {
    loseFirstResponse?: boolean;
    beforeCreate?: () => Promise<void>;
    initial?: QuoteDetail;
    saveBatch?: (input: QuoteReplyBatch) => QuoteDetail;
  } = {},
) {
  const owner = {
    instance_id: '11111111-1111-4111-8111-111111111111',
    actor_sid: 'S-1-5-21-1-2-3-1001',
  };
  const base = { contract: 'companion-v1', context: owner };
  let request: QuoteDetail | null = initial ? structuredClone(initial) : null;
  const createCommands: string[] = [];
  await page.exposeFunction('__quoteService', async (path: string, raw: string, key: string) => {
    if (path === '/quotes/create') {
      createCommands.push(key);
      const body = JSON.parse(raw) as CreateQuoteRequest;
      expect(body.expected_context).toEqual(owner);
      if (!request) {
        await beforeCreate?.();
        request = {
          request_id: '103',
          created_at: '2026-12-04T14:00:00Z',
          lines: body.lines,
          suppliers: body.suppliers,
          follow_up: body.follow_up,
          replies: [],
          supplier_totals: [],
        };
        if (loseFirstResponse) return { status: 503, data: { error: 'temporarily_unavailable' } };
      }
      expect(key).toBe(createCommands[0]);
    }
    if (path === '/quotes/list') {
      const { part_number: filter, search } = JSON.parse(raw) as {
        part_number?: string;
        search?: string;
      };
      const shown =
        request &&
        (!filter || request.lines.some((l) => l.part_number === filter)) &&
        (!search ||
          [
            `RFQ ${request.request_id}`,
            ...request.lines.flatMap((l) => [l.part_number, l.description]),
            ...request.suppliers.flatMap((s) => [s.supplier_id, s.name]),
          ].some((value) => value.toUpperCase().includes(search.toUpperCase())));
      return {
        status: 200,
        data: {
          ...base,
          requests:
            shown && request
              ? [
                  {
                    request_id: request.request_id,
                    created_at: request.created_at,
                    part_numbers: request.lines.map((l) => l.part_number),
                    supplier_names: request.suppliers.map((s) => s.name),
                    reply_count: request.replies.length,
                    follow_up: request.follow_up,
                  },
                ]
              : [],
          next_before_id: null,
        },
      };
    }
    if (path === '/quotes/reply-batch' && request && saveBatch) {
      const batch = JSON.parse(raw) as QuoteReplyBatch;
      expect(batch.expected_context).toEqual(owner);
      expect(key).toBeTruthy();
      request = saveBatch(batch);
    }
    if (path === '/quotes/reply' && request) {
      const { expected_context, expected_revision, request_id, ...body } = JSON.parse(
        raw,
      ) as QuoteReplyBody;
      expect(expected_context).toEqual(owner);
      expect(request_id).toBe('103');
      expect(expected_revision).toBeNull();
      const quantity = Number(
        request.lines.find((l) => l.part_number === body.part_number)!.quantity,
      );
      const units =
        body.price_basis === 'pack' ? Math.ceil(quantity / Number(body.units_per_pack)) : quantity;
      const spec = request.lines.find(
        (line) => line.part_number === body.part_number,
      )?.specification;
      const mismatch =
        spec &&
        (spec.document !== body.specification?.document ||
          spec.revision !== body.specification?.revision);
      request.replies.push({
        ...body,
        ...(mismatch && { award_block: 'specification' as const }),
        revision: '1',
        recorded_at: request.created_at,
        order_units: String(units),
        quoted_total: (units * Number(body.price)).toFixed(2),
      });
      // Only confirmed zero charges make the one-line price a delivered total.
      const included = [
        body.freight,
        body.lot_charge,
        body.tax_percent,
        body.discount_percent,
      ].every((value) => value != null && value !== '' && Number(value) === 0);
      if (!mismatch)
        request.supplier_totals.push({
          supplier_id: body.supplier_id,
          currency: body.currency,
          quoted_lines: 1,
          total_lines: request.lines.length,
          quoted_total: (units * Number(body.price)).toFixed(2),
          ...(included &&
            request.lines.length === 1 && {
              freight: '0',
              lot_charge: '0',
              tax: '0',
              delivered_total: (units * Number(body.price)).toFixed(2),
            }),
        });
    }
    return { status: 200, data: { ...base, request } };
  });
  return { createCommands, request: () => request };
}

test('a buyer requests two parts, compares supplier replies and prints only the selected supplier RFQ @unattended', async ({
  page,
}) => {
  const service = await mockQuoteService(page, { loseFirstResponse: true });
  const rows = planningRows(2);
  const [a, b] = rows;
  const table = await openPlan(page, rows);
  for (const row of rows) await loadCatalog(page, catalog(row.partno));
  await table.getByRole('button', { name: `Suppliers for ${a.partno}` }).click();
  const panel = page.getByRole('dialog', { name: 'Supplier terms' });
  await panel.getByLabel('Supplier for this part').selectOption('V3');
  await panel.getByRole('button', { name: 'Request quote' }).click();
  const quantity = page.getByLabel(`Requested quantity for ${a.partno}`);
  await expect(quantity).toHaveValue('7');
  await expect(page.getByRole('button', { name: 'Remove supplier Third Supply' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Remove supplier First Supply' })).toHaveCount(0);
  await quantity.fill('11');
  await page.getByRole('button', { name: 'Search inventory', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Search inventory' });
  await picker.getByLabel('Part number or description').fill(b.partno);
  await picker.getByRole('option', { name: new RegExp(b.partno) }).click();
  await page.getByLabel('Listed suppliers').selectOption('V1');
  await page.getByRole('button', { name: 'Save quote request' }).click();
  await expect(page.getByRole('alert')).toContainText('could not be confirmed');
  await page.getByRole('button', { name: 'Save quote request' }).click();
  await expect(page.getByRole('heading', { name: 'RFQ 103' })).toBeVisible();
  expect(service.createCommands).toHaveLength(2);
  const request = service.request();
  expect(request!.lines.map((l) => l.part_number)).toEqual(rows.map((r) => r.partno));
  expect(request!.suppliers.map((s) => s.supplier_id)).toEqual(['V3', 'V1']);

  const comparison = page.getByRole('table', { name: `Supplier replies for ${a.partno}` });
  await comparison
    .getByRole('button', { name: `Record reply for Third Supply, ${a.partno}` })
    .click();
  const price = page.getByLabel('Quoted price');
  await expect(price).toHaveValue('');
  await price.fill('2.45');
  await page.getByLabel('Supplier quote reference').fill('PRIVATE-ABC');
  await page.getByRole('button', { name: 'Save reply' }).click();
  await expect(comparison).toContainText('26.95 USD');
  await comparison
    .getByRole('button', { name: `Record reply for First Supply, ${a.partno}` })
    .click();
  await price.fill('10.50');
  await page.getByLabel('Price basis').selectOption('pack');
  await page.getByLabel('EA per pack').fill('5');
  await page.getByLabel('Lead time in days').fill('4');
  await page.getByRole('button', { name: 'Save reply' }).click();
  await expect(comparison).toContainText('31.50 USD');
  await expect(comparison).toContainText('Per pack of 5 EA');
  const totals = page.getByRole('table', { name: 'Quoted totals by supplier and currency' });
  await expect(totals).toContainText('1 of 2');
  await expect(totals).toContainText('Partial amount');
  await page.getByLabel('Supplier to print').selectOption('V1');
  const pdf = (await renderedPages(await page.pdf({ preferCSSPageSize: true }))).join(' ');
  expect(pdf).toContain('First Supply');
  expect(pdf).toContain(a.partno);
  expect(pdf).toContain(b.partno);
  for (const privateValue of ['Third Supply', 'PRIVATE-ABC', '26.95', '31.50', 'Save reply'])
    expect(pdf).not.toContain(privateValue);
  await page.reload();
  await openServiceWorkflow(page, 'Quotes');
  await page.getByRole('button', { name: /RFQ 103/ }).click();
  await expect(comparison).toContainText('31.50 USD');
  await expect(page.getByRole('table', { name: `Supplier replies for ${b.partno}` })).toContainText(
    'Awaiting quote',
  );
  await comparison
    .getByRole('button', { name: `Edit reply for First Supply, ${a.partno}` })
    .click();
  await price.fill('19.99');
  await openServiceWorkflow(page, 'Inventory');
  const concurrent = request!.replies.find((reply) => reply.supplier_id === 'V1')!;
  concurrent.revision = '2';
  concurrent.price = '11.00';
  await openServiceWorkflow(page, 'Quotes');
  await expect(page.getByRole('alert')).toContainText('Another buyer updated this reply');
  await expect(page.getByRole('button', { name: 'Save reply' })).toBeDisabled();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await comparison
    .getByRole('button', { name: `Edit reply for First Supply, ${a.partno}` })
    .click();
  await expect(price).toHaveValue('11.00');
});

test('Back preserves a buyer’s unfinished RFQ and New request starts with no parts or suppliers @unattended', async ({
  page,
}) => {
  const service = await mockQuoteService(page);
  const [row] = planningRows(1);
  const table = await openPlan(page, [row]);
  await loadCatalog(page, catalog(row.partno));
  const terms = table.getByRole('button', { name: `Suppliers for ${row.partno}` });
  const dialog = page.getByRole('dialog', { name: 'Supplier terms' });
  for (const choice of [null, 'V2']) {
    await terms.click();
    if (choice) await dialog.getByLabel('Supplier for this part').selectOption(choice);
    await dialog.getByRole('button', { name: 'Request quote' }).click();
    await expect(page.getByLabel(`Requested quantity for ${row.partno}`)).toHaveValue('7');
    await expect(page.getByRole('button', { name: /Remove supplier/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Save quote request' })).toBeDisabled();
    await page.getByRole('button', { name: 'Back', exact: true }).click();
  }
  await terms.click();
  await dialog.getByLabel('Supplier for this part').selectOption('V3');
  await dialog.getByRole('button', { name: 'Request quote' }).click();
  const quantity = page.getByLabel(`Requested quantity for ${row.partno}`);
  await quantity.fill('12.5');
  await openServiceWorkflow(page, 'Inventory');
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(quantity).toHaveValue('12.5');
  await expect(page.getByRole('button', { name: 'Remove supplier Third Supply' })).toBeVisible();
  await page.getByRole('button', { name: 'New request', exact: true }).click();
  await expect(quantity).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Remove supplier/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Save quote request' })).toBeDisabled();
  expect(service.createCommands).toHaveLength(0);
});

test('two catalog suppliers with the same name can compete and only the chosen vendor ID is printed @unattended', async ({
  page,
}) => {
  const service = await mockQuoteService(page);
  const [row] = planningRows(1);
  const table = await openPlan(page, [row]);
  const terms = catalog(row.partno);
  terms.options = terms.options.map((option) =>
    option.selectable ? { ...option, name: 'Twin Supply' } : option,
  );
  await loadCatalog(page, terms);
  await table.getByRole('button', { name: `Suppliers for ${row.partno}` }).click();
  const dialog = page.getByRole('dialog', { name: 'Supplier terms' });
  await dialog.getByLabel('Supplier for this part').selectOption('V3');
  await dialog.getByRole('button', { name: 'Request quote' }).click();
  const listed = page.getByLabel('Listed suppliers');
  await expect(listed).toBeVisible();
  await expect(listed.locator('option[value="V2"]')).toHaveCount(0);
  await listed.selectOption('V1');
  await page.getByRole('button', { name: 'Save quote request' }).click();
  await expect(page.getByRole('heading', { name: 'RFQ 103' })).toBeVisible();
  expect(service.request()?.suppliers).toEqual([
    { supplier_id: 'V3', name: 'Twin Supply' },
    { supplier_id: 'V1', name: 'Twin Supply' },
  ]);
  const comparison = page.getByRole('table', { name: `Supplier replies for ${row.partno}` });
  for (const id of ['V1', 'V3'])
    await expect(
      comparison.getByRole('button', { name: new RegExp(`Record reply.*${id}`) }),
    ).toBeVisible();
  await page.getByLabel('Supplier to print').selectOption('V1');
  const pdf = (await renderedPages(await page.pdf({ preferCSSPageSize: true }))).join(' ');
  expect(pdf).toContain('Twin Supply (V1)');
  expect(pdf).not.toContain('V3');
});

test('a late RFQ save preserves the next request opened from MRP @unattended', async ({ page }) => {
  let finishCreate!: () => void;
  const gate = new Promise<void>((resolve) => {
    finishCreate = resolve;
  });
  const service = await mockQuoteService(page, { beforeCreate: () => gate });
  const rows = planningRows(2);
  const [a, b] = rows;
  const table = await openPlan(page, rows);
  for (const row of rows) await loadCatalog(page, catalog(row.partno));
  async function requestFor(part: string, vendor: string) {
    await table.getByRole('button', { name: `Suppliers for ${part}` }).click();
    const dialog = page.getByRole('dialog', { name: 'Supplier terms' });
    await dialog.getByLabel('Supplier for this part').selectOption(vendor);
    await dialog.getByRole('button', { name: 'Request quote' }).click();
  }
  try {
    await requestFor(a.partno, 'V3');
    await page.getByRole('button', { name: 'Save quote request' }).click();
    await expect.poll(() => service.createCommands.length).toBe(1);
    await openServiceWorkflow(page, 'MRP');
    await requestFor(b.partno, 'V1');
    await expect(page.getByLabel(`Requested quantity for ${b.partno}`)).toBeVisible();
    await expect(page.getByLabel(`Requested quantity for ${a.partno}`)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Remove supplier Third Supply' })).toHaveCount(0);
  } finally {
    finishCreate();
  }
  await expect(page.getByRole('button', { name: /RFQ 103/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'New quote request' })).toBeVisible();
  await expect(page.getByLabel(`Requested quantity for ${b.partno}`)).toBeEditable();
  await expect(page.getByRole('button', { name: 'Remove supplier First Supply' })).toBeVisible();
  expect(service.request()?.lines.map((l) => l.part_number)).toEqual([a.partno]);
  expect(service.request()?.suppliers.map((s) => s.supplier_id)).toEqual(['V3']);
});

export async function mockBatchRFQs(page: Page) {
  const owner = {
    instance_id: '11111111-1111-4111-8111-111111111111',
    actor_sid: 'S-1-5-21-1-2-3-1001',
  };
  const saved: QuoteDetail[] = [];
  await page.exposeFunction('__quoteService', async (path: string, raw: string) => {
    const body = JSON.parse(raw);
    const envelope = { contract: 'companion-v1', context: owner };
    if (path === '/quotes/create-batch') {
      for (const group of body.requests)
        saved.push({
          ...group,
          request_id: String(104 + saved.length),
          created_at: '2026-12-07T12:00:00Z',
          replies: [],
          supplier_totals: [],
        });
      return { status: 200, data: { ...envelope, request_ids: saved.map((q) => q.request_id) } };
    }
    if (path === '/quotes/detail') {
      const selected = saved.find((q) => q.request_id === body.request_id)!;
      const comparisons = body.include_comparisons
        ? saved
            .filter((q) => q !== selected)
            .map((q) => ({
              request_id: q.request_id,
              suppliers: q.suppliers,
              line_count: q.lines.length,
              lines: q.lines.filter((line) =>
                selected.lines.some((own) => own.part_number === line.part_number),
              ),
              replies: q.replies,
            }))
        : undefined;
      return {
        status: 200,
        data: { ...envelope, request: { ...selected, comparisons } },
      };
    }
    return { status: 200, data: { ...envelope, requests: [], next_before_id: null } };
  });
  const rows = planningRows(3);
  const table = await openPlan(page, rows);
  for (const [index, row] of rows.entries()) {
    const terms = catalog(row.partno);
    if (index === 0) terms.options = terms.options.filter((s) => s.supplier_id === 'V1');
    if (index === 2) terms.options = terms.options.filter((s) => s.supplier_id === 'V3');
    await loadCatalog(page, terms);
  }
  return { rows, table, saved };
}

test('MRP groups selected parts by covered supplier and reopens every new RFQ @unattended', async ({
  page,
}) => {
  const { rows, table, saved } = await mockBatchRFQs(page);
  for (const row of rows) {
    await table.getByRole('checkbox', { name: new RegExp('Select ' + row.partno) }).check();
  }
  await page.getByRole('button', { name: 'Quote selected (3)' }).click();
  await expect(page.getByRole('region', { name: 'Quote request preview' })).toContainText(
    'Third Supply',
  );
  await page.getByRole('button', { name: 'Create 2 quote requests' }).click();
  await expect(page.getByRole('heading', { name: 'RFQ 104' })).toBeVisible();
  expect(
    saved.map((group) => [
      group.suppliers[0].supplier_id,
      group.lines.map((line) => [line.part_number, line.quantity]),
    ]),
  ).toEqual([
    [
      'V1',
      [
        [rows[0].partno, '7'],
        [rows[1].partno, '4'],
      ],
    ],
    [
      'V3',
      [
        [rows[1].partno, '4'],
        [rows[2].partno, '5'],
      ],
    ],
  ]);
  await expect(
    page
      .getByRole('navigation', { name: 'New supplier quote requests' })
      .getByRole('button', { name: 'RFQ 105' }),
  ).toBeVisible();
  const exclusive = page.getByRole('table', { name: 'Supplier replies for ' + rows[0].partno });
  const shared = page.getByRole('table', { name: 'Supplier replies for ' + rows[1].partno });
  await expect(exclusive).not.toContainText('Third Supply');
  await expect(shared).toContainText('First Supply');
  await expect(shared).toContainText('Third Supply');
  const pages = await renderedPages(await page.pdf({ preferCSSPageSize: true }));
  expect(pages.join(' ')).toContain('First Supply');
  expect(pages.join(' ')).not.toContain('Third Supply');
  await shared.getByRole('button', { name: 'Open RFQ 105 for ' + rows[1].partno }).click();
  await expect(page.getByRole('heading', { name: 'RFQ 105' })).toBeVisible();
  await expect(
    shared.getByRole('button', { name: 'Open RFQ 104 for ' + rows[1].partno }),
  ).toBeVisible();
});

test('MRP keeps the only supplier for the last part when the first has 25 candidates @unattended', async ({
  page,
}) => {
  await mockQuoteService(page);
  const [a, b] = planningRows(2);
  const table = await openPlan(page, [a, b]);
  await loadCatalog(page, {
    ...catalog(a.partno),
    options: Array.from({ length: 25 }, (_, i) => ({
      ...firstSupplier,
      supplier_id: 'ALT' + i,
      name: 'Alternative ' + i,
    })),
  });
  await loadCatalog(page, { ...catalog(b.partno), options: [firstSupplier] });
  for (const row of [a, b]) {
    await table.getByRole('checkbox', { name: new RegExp('Select ' + row.partno) }).check();
  }
  await page.getByRole('button', { name: 'Quote selected (2)' }).click();
  const preview = page.getByRole('region', { name: 'Quote request preview' });
  await expect(preview).toContainText('First Supply');
  await expect(preview).not.toContainText('Choose a supplier for');
  await expect(page.getByRole('button', { name: /Remove supplier/ })).toHaveCount(25);
  await expect(page.getByRole('button', { name: 'Create 4 quote requests' })).toBeEnabled();
});

test('buyer can keep one supplier covering the full RFQ and explicitly add a competitor @unattended', async ({
  page,
}) => {
  const service = await mockQuoteService(page);
  const rows = planningRows(3);
  const [a, b, c] = rows;
  const table = await openPlan(page, rows);
  await loadCatalog(page, catalog(a.partno));
  await loadCatalog(page, { ...catalog(b.partno), options: [firstSupplier] });
  await loadCatalog(page, { ...catalog(c.partno), options: [firstSupplier] });
  for (const row of rows) {
    await table.getByRole('checkbox', { name: new RegExp('Select ' + row.partno) }).check();
  }
  await page.getByRole('button', { name: 'Quote selected (3)' }).click();
  const quantity = page.getByLabel('Requested quantity for ' + a.partno);
  await quantity.fill('11');
  const only = page.getByRole('button', { name: 'Use only First Supply' });
  await expect(only).toBeVisible();
  await expect(page.getByRole('button', { name: 'Use only Third Supply' })).toHaveCount(0);
  const ask = page.getByRole('checkbox', { name: 'Ask First Supply about ' + b.partno });
  await ask.uncheck();
  await expect(only).toHaveCount(0);
  await ask.check();
  await only.click();
  const preview = page.getByRole('region', { name: 'Quote request preview' });
  await expect(preview).toContainText('First Supply');
  await expect(preview).not.toContainText('Third Supply');
  await expect(quantity).toHaveValue('11');
  await page.getByLabel('Listed suppliers').selectOption('V3');
  await expect(preview).toContainText('Third Supply');
  await only.click();
  await page.getByRole('button', { name: 'Save quote request' }).click();
  await expect(page.getByRole('heading', { name: 'RFQ 103' })).toBeVisible();
  expect(service.request()?.suppliers.map((row) => row.supplier_id)).toEqual(['V1']);
  expect(service.request()?.lines.map((row) => [row.part_number, row.quantity])).toEqual([
    [a.partno, '11'],
    [b.partno, '4'],
    [c.partno, '5'],
  ]);
});

test('MRP adds recipients for selected parts and respects supplier removal when a part is selected again @unattended', async ({
  page,
}) => {
  await mockQuoteService(page);
  const [a, b] = planningRows(2);
  const table = await openPlan(page, [a, b]);
  await loadCatalog(page, catalog(a.partno));
  await loadCatalog(page, {
    ...catalog(b.partno),
    options: [{ ...firstSupplier, supplier_id: 'V4', name: 'Fourth Supply' }],
  });
  const selected = (number: string) =>
    table.getByRole('checkbox', { name: new RegExp('Select ' + number) });
  const remove = (supplier: string) =>
    page.getByRole('button', { name: 'Remove supplier ' + supplier, exact: true });
  await table.getByRole('button', { name: 'Suppliers for ' + a.partno }).click();
  const terms = page.getByRole('dialog', { name: 'Supplier terms' });
  await terms.getByLabel('Supplier for this part').selectOption('V3');
  await terms.getByRole('button', { name: 'Request quote' }).click();
  await expect(remove('Third Supply')).toBeVisible();
  const quantity = page.getByLabel('Requested quantity for ' + a.partno);
  await quantity.fill('12.5');
  await openServiceWorkflow(page, 'MRP');
  await selected(b.partno).check();
  const prepare = page.getByRole('button', { name: 'Quote selected (1)' });
  await prepare.click();
  await expect(remove('Fourth Supply')).toBeVisible();
  await expect(remove('First Supply')).toHaveCount(0);
  await remove('Third Supply').click();
  await openServiceWorkflow(page, 'MRP');
  await selected(b.partno).uncheck();
  await selected(a.partno).check();
  await prepare.click();
  // First Supply is an eligible suggestion for A. Third Supply was explicitly removed.
  await expect(remove('First Supply')).toBeVisible();
  await expect(remove('Third Supply')).toHaveCount(0);
  await expect(remove('Fourth Supply')).toBeVisible();
  await expect(quantity).toHaveValue('12.5');
  await page.getByLabel('Listed suppliers').selectOption('V3');
  await expect(remove('Third Supply')).toBeVisible();
});

test('Inventory opens a quote with the exact selected part @unattended', async ({ page }) => {
  const service = await mockQuoteService(page);
  const rows = planningRows(2).map((r, i) => ({ ...r, partno: 'FAB-00' + (i + 1) }));
  const table = await openPlan(page, rows);
  const row = rows[1];
  await loadCatalog(page, catalog(row.partno));
  await table.getByRole('button', { name: `Find ${row.partno} in Inventory` }).click();
  const drawer = page.getByRole('complementary', { name: 'Part details' });
  await drawer.getByRole('button', { name: `Request quote for ${row.partno}` }).click();
  await expect(page.getByRole('heading', { name: 'New quote request' })).toBeVisible();
  await expect(page.getByLabel(`Requested quantity for ${row.partno}`)).toHaveValue('4');
  await page.getByLabel('Listed suppliers').selectOption('V1');
  const editedQuantity = page.getByLabel(`Requested quantity for ${row.partno}`);
  await editedQuantity.fill('5');
  await page.getByRole('button', { name: /^Companion version / }).click();
  await page.getByRole('button', { name: "What's new" }).click();
  const notes = page.getByRole('dialog', { name: "What's new" });
  await notes.getByRole('searchbox', { name: 'Search changes' }).fill('Supplier Quotes');
  await page.keyboard.press('Escape');
  await expect(notes).not.toBeVisible();
  await expect(editedQuantity).toHaveValue('5');
  await page.getByRole('button', { name: 'Save quote request' }).click();
  await expect(page.getByRole('heading', { name: 'RFQ 103' })).toBeVisible();
  expect(service.request()?.lines).toEqual([
    expect.objectContaining({
      part_number: row.partno,
      stock_unit: 'EA',
      quantity: '5',
      from_mrp: true,
    }),
  ]);
});

test('MRP keeps an unsourced part for manual supplier review @unattended', async ({ page }) => {
  const service = await mockQuoteService(page);
  const [row] = planningRows(1);
  const table = await openPlan(page, [row]);
  await loadCatalog(page, { ...catalog(row.partno), status: 'no_match', options: [] });
  await table.getByRole('checkbox', { name: new RegExp('Select ' + row.partno) }).check();
  await page.getByRole('button', { name: 'Quote selected (1)' }).click();
  await expect(page.getByLabel(`Requested quantity for ${row.partno}`)).toHaveValue('7');
  await expect(page.getByRole('button', { name: 'Save quote request' })).toBeDisabled();
  await page.getByLabel('Enter supplier name').fill('Local supplier');
  await page.getByRole('button', { name: 'Add supplier' }).click();
  await page.getByRole('button', { name: 'Save quote request' }).click();
  await expect(page.getByRole('heading', { name: 'RFQ 103' })).toBeVisible();
  expect(service.request()?.suppliers).toEqual([
    { supplier_id: 'manual:LOCAL SUPPLIER', name: 'Local supplier' },
  ]);
  expect(service.request()?.lines[0].part_number).toBe(row.partno);
});

export async function mockCompleteReply(page: Page) {
  const initial: QuoteDetail = {
    request_id: '103',
    created_at: '2026-12-04T14:00:00Z',
    lines: [
      { part_number: '007', description: 'Plate fastener', stock_unit: 'EA', quantity: '7' },
      { part_number: '019', description: 'Cable', stock_unit: 'FT', quantity: '12.25' },
    ],
    suppliers: [
      { supplier_id: 'V1', name: 'First Supply' },
      { supplier_id: 'V2', name: 'Other Supply' },
    ],
    replies: [],
    supplier_totals: [],
  };
  const payloads: QuoteReplyBatch[] = [];
  await mockQuoteService(page, {
    initial,
    saveBatch: (batch) => {
      payloads.push(batch);
      return {
        ...initial,
        replies: batch.lines
          .filter((row) => 'price' in row)
          .map((row, index) => ({
            ...row,
            revision: '1',
            supplier_id: 'V1',
            recorded_at: initial.created_at,
            order_units: index ? '12.25' : '2',
            quoted_total: index ? '24.50' : '54.00',
          })),
        supplier_totals: [
          {
            supplier_id: 'V1',
            currency: 'USD',
            quoted_lines: 2,
            total_lines: 2,
            quoted_total: '78.50',
            freight: '8.00',
            lot_charge: '0',
            tax: '2.70',
            delivered_total: '89.20',
          },
        ],
      };
    },
  });
  return payloads;
}

test("buyer records a supplier's entire reply once, sees landed totals and keeps other quotes private @unattended", async ({
  page,
}) => {
  const payloads = await mockCompleteReply(page);
  await page.goto('/');
  await openServiceWorkflow(page, 'Quotes');
  await page.getByRole('button', { name: /RFQ 103/ }).click();
  await page.getByRole('button', { name: 'Enter quote from First Supply' }).click();
  const dialog = page.getByRole('dialog', { name: 'First Supply · RFQ 103' });
  await expect(dialog.getByRole('button', { name: 'Save supplier quote' })).toBeDisabled();
  await dialog.getByLabel('Supplier quote reference').fill('S24');
  await dialog.getByLabel('Payment terms').fill('Net 30');
  await dialog.getByLabel('Freight').fill('8.00');
  await dialog.getByLabel('Price for 007').fill('30');
  await dialog.getByLabel('Price basis for 007').selectOption('pack');
  await dialog.getByLabel('Stock units per pack for 007').fill('10');
  await dialog.getByLabel('Minimum order for 007').fill('1.5');
  await expect(dialog.getByRole('button', { name: 'Save supplier quote' })).toBeDisabled();
  await dialog.getByLabel('Minimum order for 007').fill('2');
  await dialog.getByLabel('Discount % for 007').fill('10');
  await dialog.getByLabel('Tax % for 007').fill('5');
  await dialog.getByLabel('Price for 019').fill('2');
  await dialog.getByRole('button', { name: 'Set blank charges to zero' }).click();
  await expect(dialog).toContainText('54.00 USD');
  await dialog.getByRole('button', { name: 'Save supplier quote' }).click();
  await expect(dialog).not.toBeVisible();
  expect(payloads).toHaveLength(1);
  expect(payloads[0]).toMatchObject({
    request_id: '103',
    supplier_id: 'V1',
    lines: [
      {
        part_number: '007',
        currency: 'USD',
        price: '30',
        units_per_pack: '10',
        price_basis: 'pack',
        minimum_units: '2',
        freight: '8.00',
        discount_percent: '10',
        tax_percent: '5',
        lot_charge: '0',
        expected_revision: null,
      },
      {
        part_number: '019',
        currency: 'USD',
        price: '2',
        units_per_pack: '1',
        price_basis: 'unit',
        payment_terms: 'Net 30',
        reference: 'S24',
        freight: '8.00',
        discount_percent: '0',
        tax_percent: '0',
        lot_charge: '0',
        expected_revision: null,
      },
    ],
  });
  await expect(
    page.getByRole('table', { name: 'Quoted totals by supplier and currency' }),
  ).toContainText('89.20 USD');
  await expect(page.getByRole('table', { name: 'Supplier replies for 007' })).toContainText(
    '2.70 USD',
  );
  await expect(
    page.getByRole('button', { name: 'Record reply for Other Supply, 007' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Edit reply for First Supply, 007' }).click();
  await expect(page.getByLabel('Freight')).toHaveValue('8.00');
});

test('RFQ review pins approved references and rejects a reply to another revision @unattended', async ({
  page,
}) => {
  const service = await mockQuoteService(page);
  const [row] = planningRows(1);
  const table = await openPlan(page, [row]);
  await loadCatalog(page, catalog(row.partno));
  await table.getByRole('button', { name: `Suppliers for ${row.partno}` }).click();
  const panel = page.getByRole('dialog', { name: 'Supplier terms' });
  await panel.getByLabel('Supplier for this part').selectOption('V3');
  await panel.getByRole('button', { name: 'Request quote' }).click();
  await page.getByText('Response date, specifications and build needs', { exact: true }).click();
  await page.getByLabel('Response due').fill('2031-05-08');
  await page.getByLabel('Follow-up owner').fill('Buyer desk');
  await page.getByLabel(`Document number for ${row.partno}`).fill('BR-01');
  await page.getByLabel(`Approved revision for ${row.partno}`).fill('C');
  await page.getByRole('button', { name: `Add build date for ${row.partno}` }).click();
  await page.getByLabel(`Need by for ${row.partno}, build 1`).fill('2031-05-13');
  await page.getByLabel(`Stock needed for ${row.partno}, build 1`).fill('4');
  const save = page.getByRole('button', { name: 'Save quote request' });
  await expect(save).toBeDisabled();
  await page.getByRole('checkbox', { name: /I reviewed this reference/ }).check();
  await page.getByLabel('Listed suppliers').selectOption('V1');
  await expect(save).toBeDisabled();
  await page.getByRole('checkbox', { name: /I reviewed this reference/ }).check();
  await save.click();
  await expect(page.getByRole('heading', { name: 'RFQ 103' })).toBeVisible();
  expect(service.request()?.lines[0].reviewed_for).toEqual(['V3', 'V1']);
  await page.getByRole('button', { name: `Record reply for Third Supply, ${row.partno}` }).click();
  await page.getByLabel('Quoted price').fill('12');
  await page.getByLabel(`Quoted document for ${row.partno}`).fill('BR-01');
  await page.getByLabel(`Quoted revision for ${row.partno}`).fill('B');
  await page.getByRole('button', { name: 'Save reply' }).click();
  await expect(page.getByText('Check specification · award blocked')).toBeVisible();
  await expect(page.getByRole('checkbox', { name: /Choose .* from Third Supply/ })).toHaveCount(0);
  await page.getByLabel('Supplier to print').selectOption('V1');
  const pdf = (await renderedPages(await page.pdf({ preferCSSPageSize: true }))).join(' ');
  for (const value of ['BR-01', 'Rev C', '2031-05-08', 'First Supply'])
    expect(pdf).toContain(value);
  for (const value of ['Buyer desk', 'Rev B', 'Third Supply', 'USD', '2031-05-13'])
    expect(pdf).not.toContain(value);
});

test(
  'RFQ review keeps buyer proposals separate and splits one requirement into two drafts @unattended',
  { annotation: [{ type: 'purchasing-enabled' }] },
  async ({ page }) => {
    const first: QuoteReply = {
      part_number: '007',
      supplier_id: 'V1',
      revision: '1',
      currency: 'USD',
      price_basis: 'unit',
      units_per_pack: '1',
      price: '12',
      order_units: '10',
      minimum_units: '7',
      quoted_total: '120',
      recorded_at: '2026-12-01T09:00:00Z',
      tax_percent: '0',
      discount_percent: '0',
      lot_charge: '0',
      freight: '17',
      arrival_date: '2031-05-16',
    };
    const initial: QuoteDetail = {
      request_id: '103',
      created_at: first.recorded_at,
      lines: [
        {
          part_number: '007',
          description: 'Bracket',
          quantity: '10',
          stock_unit: 'EA',
          needs: [
            { need_by: '2031-05-12', quantity: '4' },
            { need_by: '2031-05-20', quantity: '6' },
          ],
        },
      ],
      suppliers: [
        { supplier_id: 'V1', name: 'First Supply' },
        { supplier_id: 'V2', name: 'Second Supply' },
      ],
      replies: [
        first,
        {
          ...first,
          supplier_id: 'V2',
          price_basis: 'pack',
          units_per_pack: '3',
          price: '21',
          order_units: '4',
          minimum_units: null,
          quoted_total: '84',
          arrival_date: '2031-05-10',
        },
      ],
      supplier_totals: [],
      history: {
        entries: [
          {
            kind: 'reply',
            reply_revision: '1',
            recorded_by: 'Buyer desk',
            recorded_at: first.recorded_at,
            terms: first,
            counter_price: null,
            evidence: null,
          },
        ],
        next_offset: null,
      },
    };
    const replies: QuoteReplyBatch[] = [];
    await mockQuoteService(page, {
      initial,
      saveBatch: (command) => {
        replies.push(command);
        return {
          ...initial,
          activities: [
            {
              part_number: '007',
              supplier_id: 'V1',
              event_id: '1',
              reply_revision: '1',
              kind: 'counter',
              counter_price: '11',
            },
          ],
        };
      },
    });
    const commands: SavePurchaseDraft[] = [];
    await page.exposeFunction(
      '__purchaseService',
      async (path: string, raw: string, key: string) => {
        expect(path).toBe('/purchase-orders/save');
        expect(key).toBeTruthy();
        const input = JSON.parse(raw) as SavePurchaseDraft;
        commands.push(input);
        return {
          status: 200,
          data: {
            contract: 'companion-v1',
            context: input.expected_context,
            split_order_id: '201',
            order: {
              order_id: '202',
              status: 'draft',
              document: {
                supplier_id: input.supplier_id,
                lines: [
                  {
                    ...input.lines[0],
                    split_award: {
                      stock_share: '6',
                      allocation_id: '11111111-1111-4111-8111-111111111111',
                    },
                  },
                ],
              },
            },
          },
        };
      },
    );
    await page.goto('/');
    await openServiceWorkflow(page, 'Quotes');
    await page.getByRole('button', { name: /RFQ 103/ }).click();
    await expect(page.getByText('4 EA at risk')).toBeVisible();
    await page.getByRole('button', { name: 'Reply history for First Supply, 007' }).click();
    const log = page.getByRole('dialog', { name: /First Supply · 007/ });
    await expect(log).toContainText('Recorded by Buyer desk');
    await log.getByRole('button', { name: 'Buyer counteroffer' }).click();
    await log.getByLabel('Proposed price').fill('11');
    await log.getByLabel('Counteroffer record').fill('Buyer call');
    await log.getByRole('button', { name: 'Save counteroffer' }).click();
    await expect(log).not.toBeVisible();
    expect(replies[0].lines[0]).toMatchObject({
      kind: 'counter',
      counter_price: '11',
      expected_revision: '1',
      expected_activity: null,
    });
    await expect(page.getByText(/Buyer proposed 11 USD/)).toBeVisible();
    const share = page.getByRole('button', { name: 'Split award for 007' });
    const selection = page.getByRole('checkbox', { name: 'Choose 007 from First Supply' });
    const reason = 'Uncheck the supplier for this part to split it.';
    const wide = page.viewportSize()!;
    for (const width of [1024, 1440]) {
      await page.setViewportSize({ width, height: 768 });
      await selection.check();
      await expect(share).toBeDisabled();
      await expect(share).toHaveAccessibleDescription(reason);
      const note = page.getByText(reason, { exact: true });
      await expect(note).toBeVisible();
      const buttonBox = (await share.boundingBox())!;
      const noteBox = (await note.boundingBox())!;
      expect(noteBox.y - buttonBox.y - buttonBox.height).toBeGreaterThanOrEqual(4);
      expect(noteBox.x + noteBox.width).toBeLessThanOrEqual(width);
      await selection.uncheck();
      await expect(share).toBeEnabled();
      await expect(share).not.toHaveAttribute('aria-describedby');
      await expect(note).toHaveCount(0);
    }
    await page.setViewportSize(wide);
    await share.focus();
    await share.press('Enter');
    const split = page.getByRole('dialog', { name: 'Split award · 007' });
    await split.getByLabel('Stock allocated to First Supply').fill('6');
    await split.getByLabel('Shipment freight for First Supply').fill('3');
    await expect(split).toContainText('4 EA uncovered');
    const create = split.getByRole('button', { name: 'Create two draft POs' });
    await expect(create).toBeDisabled();
    await split.getByLabel('Stock allocated to Second Supply').fill('4');
    const freight = split.getByLabel('Shipment freight for Second Supply');
    await expect(freight).toHaveAccessibleDescription(/Enter the agreed freight/);
    await expect(create).toBeDisabled();
    await freight.fill('5.001');
    await expect(freight).toHaveAttribute('aria-invalid', 'true');
    await expect(freight).toHaveAccessibleDescription(/two decimal places/);
    await expect(create).toBeDisabled();
    await freight.fill('5');
    await expect(freight).toHaveAttribute('aria-invalid', 'false');
    await expect(create).toBeEnabled();
    await expect(split).toContainText('87.00 USD');
    await expect(split).toContainText('47.00 USD');
    await create.click();
    await expect(
      split.getByRole('button', { name: 'Open draft 202 · First Supply' }),
    ).toBeVisible();
    await expect(
      split.getByRole('button', { name: 'Open draft 201 · Second Supply' }),
    ).toBeVisible();
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({
      supplier_id: 'V1',
      freight_override: '3',
      lines: [{ request_id: '103', part_number: '007', reply_revision: '1' }],
      split_award: {
        second_request_id: '103',
        second_supplier_id: 'V2',
        first_quantity: '6',
        second_quantity: '4',
        second_freight: '5',
      },
    });
    expect(JSON.stringify(commands[0])).not.toContain('Buyer call');
  },
);

test(
  'RFQ review refreshes only the four-unit split draft after explicit review @unattended',
  { annotation: { type: 'purchasing-enabled' } },
  async ({ page }) => {
    const { order, request, line, revised } = splitReplyFixture();
    await mockQuoteService(page, { initial: request });
    const envelope = {
      contract: 'companion-v1',
      context: {
        instance_id: '11111111-1111-4111-8111-111111111111',
        actor_sid: 'S-1-5-21-1-2-3-1001',
      },
      delivery: { available: false, operations: [] },
    };
    const saves: SavePurchaseDraft[] = [];
    await page.exposeFunction(
      '__purchaseService',
      async (path: string, raw: string, key: string) => {
        if (path === '/purchase-orders/list') {
          const summary = {
            order_id: order.order_id,
            revision: order.revision,
            status: order.status,
            po_number: null,
            supplier_id: 'B',
            supplier_name: 'Second Supply',
            updated_at: request.created_at,
            parts: ['007'],
            currency: 'USD',
            total: order.document.total,
            split_award: line.split_award,
          };
          return { status: 200, data: { ...envelope, orders: [summary], next_before_id: null } };
        }
        if (path === '/purchase-orders/save') {
          expect(key).toBeTruthy();
          const input = JSON.parse(raw) as SavePurchaseDraft;
          saves.push(input);
          order.revision = '2';
          order.document = {
            ...order.document,
            terms: input.terms,
            ship_to: input.ship_to,
            total: '36',
            tax: '1.8',
            lot_charge: '0',
            delivered_total: '42.8',
            lines: [{ ...line, offer: revised, amount: '36' }],
          };
        } else {
          expect(path).toBe('/purchase-orders/detail');
          expect(JSON.parse(raw).order_id).toBe(order.order_id);
        }
        return { status: 200, data: { ...envelope, order } };
      },
    );
    await page.goto('/');
    await openServiceWorkflow(page, 'Purchase orders');
    const check = page.getByRole('button', { name: 'Check latest reply' });
    const review = page.getByRole('dialog', { name: 'Review split award reply' });
    const quantity = page.getByLabel('Order quantity for 007');
    const terms = page.getByLabel('Payment terms', { exact: true });
    await expect(quantity).toHaveValue('4');
    await expect(quantity).not.toBeEditable();
    await page.getByLabel('Ship to', { exact: true }).fill('Stores');
    await check.click();
    await expect(review).toContainText('42.80 USD');
    await expect(review).not.toContainText('PRIVATE-A');
    await review.getByRole('button', { name: 'Close reply review' }).click();
    await expect(terms).toHaveValue('Net 30');
    await check.click();
    await review.getByRole('button', { name: 'Use reply 2' }).click();
    await expect(terms).toHaveValue('Net 15');
    await expect(page.getByLabel('Confirmed freight (USD)')).toHaveValue('5');
    await expect(quantity).toHaveValue('4');
    expect(saves).toHaveLength(0);
    await page.getByRole('button', { name: 'Save draft', exact: true }).click();
    await expect(page.getByText('Saved draft · Merchandise')).toBeVisible();
    expect(saves).toHaveLength(1);
    expect(saves[0]).toMatchObject({
      order_id: '201',
      expected_revision: '1',
      supplier_id: 'B',
      terms: 'Net 15',
      freight_override: '5',
      ship_to: 'Stores',
      lines: [
        {
          request_id: '24',
          part_number: '007',
          reply_revision: '2',
          purchase_quantity: '4',
          purchase_unit: 'EA',
          expected_date: '2031-05-14',
        },
      ],
    });
    expect(saves[0]).not.toHaveProperty('split_award');
    await check.click();
    await expect(review).toContainText('There is no newer reply');
    await expect(review.getByRole('button', { name: 'Use reply 2' })).toHaveCount(0);
  },
);
