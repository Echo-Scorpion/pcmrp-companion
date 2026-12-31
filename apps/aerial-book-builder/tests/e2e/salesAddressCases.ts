import { test, expect, type Page } from '@playwright/test';
import { button, home, nav } from './guideMovie';
import { pilotFor } from './pilotFixture';
import { salesGuideFixture } from './guideSalesFixture';
import type {
  SalesCustomerProfile,
  SaveSalesCustomer,
} from '../../src/service/generated/types.gen';

const sample: SalesCustomerProfile = {
  customer_id: '2'.repeat(64),
  revision: '0',
  origin: 'imported',
  account_number: 'P01',
  customer: 'North Utility',
  warning: '',
  address_count: 1,
  contact_count: 1,
  terms: 'Net 30',
  ship_via: 'Ground',
  main_address: '55 River Ave\nLake City, MN 55041',
  primary_contact: {
    name: 'Jules North',
    role: 'Main',
    email: 'orders@example.test',
    phone: '555-0155',
    fax: '',
  },
  contacts: [],
  addresses: [],
  changed_by: null,
  changed_at: null,
};
async function sales(page: Page, narrow = false) {
  await pilotFor(page, ['sales']);
  const guide = salesGuideFixture();
  const customers = [structuredClone(sample)];
  const mutations: SaveSalesCustomer[] = [];
  await page.exposeFunction(
    '__salesGuide',
    async (path: string, body: Record<string, unknown>, meta: Parameters<typeof guide>[2]) => {
      const info = { ...meta, contract: 'companion-v1', captured_at: '2026-10-08T12:00:00Z' };
      if (path === '/sales/customers') {
        const detail = customers.find((row) => row.customer_id === body.customer_id);
        const rows = customers.filter((row) =>
          JSON.stringify(row)
            .toLowerCase()
            .includes(String(body.query ?? '').toLowerCase()),
        );
        return {
          ...info,
          import_available: true,
          total: rows.length,
          items: detail ? [] : rows,
          detail: detail ?? null,
          next_account: 'C-000001',
        };
      }
      if (path === '/sales/save-customer') {
        const input = body as SaveSalesCustomer;
        mutations.push(input);
        const existing = customers.find((row) => row.customer_id === input.customer_id);
        const next: SalesCustomerProfile = existing ?? {
          ...sample,
          ...input.header!,
          customer_id: '3'.repeat(64),
          origin: 'companion',
          main_address: '',
          primary_contact: null,
        };
        if (!existing) customers.push(next);
        Object.assign(next, {
          contacts: input.contacts,
          addresses: input.addresses,
          contact_count: input.contacts.length + Number(!!next.primary_contact),
          address_count: input.addresses.length + Number(!!next.main_address),
          revision: '1',
          changed_at: info.captured_at,
          changed_by: 'Casey',
        });
        return { ...info, customer_id: next.customer_id, revision: '1' };
      }
      return guide(path, body, meta);
    },
  );
  if (narrow) {
    await page.setViewportSize({ width: 870, height: 740 });
    await page.goto('/');
    await expect(page.getByRole('status')).toHaveText('Connected');
    await nav(page, 'Open side menu').click();
  } else await home(page);
  await nav(page, 'Sales Orders').click();
  return mutations;
}
test('Sales directory · browse both order sources and add details to an imported customer @unattended', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1420, height: 970 });
  const saved = await sales(page);
  const table = page.getByRole('region', { name: 'Sales order list' });
  await expect(button(table, 'SO-10')).toBeVisible();
  await expect(button(table, 'CS-000012')).toBeVisible();
  await expect(page.getByText('pc/MRP lookup')).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('sales-register.png') });
  await page.getByRole('combobox', { name: 'Order source', exact: true }).selectOption('imported');
  await expect(button(table, 'CS-000012')).toHaveCount(0);
  await button(table, 'SO-10').click();
  await expect(page.getByRole('checkbox', { name: 'Copy line 1 · FAB-001' })).toBeVisible();
  await button(page, 'Back to orders').click();
  await expect(page.getByRole('combobox', { name: 'Order source', exact: true })).toHaveValue(
    'imported',
  );
  await button(page, 'Customers').click();
  const book = page.getByRole('region', { name: 'Customer address book' });
  await book.getByRole('searchbox').fill('0155');
  await button(book, 'North Utility').click();
  await expect(book.getByText(/55 River Ave/).first()).toBeVisible();
  await button(book, 'Edit customer').click();
  const edit = page.getByRole('dialog', { name: 'Customer details' });
  await expect(edit.getByLabel('Account number', { exact: true })).toHaveCount(0);
  await button(edit, 'Add contact').click();
  await edit.getByLabel('Contact name').fill('Riley');
  await edit.getByLabel('Email', { exact: true }).fill('riley@example.test');
  await button(edit, 'Add address').click();
  await edit.getByLabel('Address label').fill('Dispatch');
  await edit.getByLabel('Address type').selectOption('shipping');
  await edit.getByLabel('Address', { exact: true }).fill('18 Pine Rd\nDock 4');
  await button(edit, 'Save customer').click();
  await expect(book.getByText('Customer saved.')).toBeVisible();
  await expect(book.getByText(/18 Pine Rd/).first()).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('sales-customer.png') });
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({
    header: null,
    expected_revision: '0',
    customer_id: sample.customer_id,
  });
  await button(page, 'New draft').click();
  const fields = page.getByRole('group', { name: 'Customer and delivery' });
  await fields.getByLabel('Customer PO').fill('PO-333');
  await button(fields, 'Find customer').click();
  const modal = page.getByRole('dialog', { name: 'Choose a customer' });
  await modal.getByRole('searchbox').fill('Pine Rd');
  await button(modal, 'North Utility').click();
  await modal.getByRole('searchbox', { name: 'Find a contact' }).fill('riley');
  await button(modal, 'Riley').click();
  await expect(modal.getByText(/18 Pine Rd/).first()).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('sales-choice.png') });
  await button(modal, 'Use on order').click();
  await expect(fields.getByLabel('Account number')).toHaveValue('P01');
  await expect(fields.getByLabel('Customer PO')).toHaveValue('PO-333');
  await expect(fields.getByLabel('Contact', { exact: true })).toHaveValue(
    'Riley · riley@example.test',
  );
  await expect(fields.getByLabel('Bill to')).toHaveValue(sample.main_address);
  await expect(fields.getByLabel('Ship to')).toHaveValue('18 Pine Rd\nDock 4');
  await expect(fields.getByLabel('Payment terms')).toHaveValue('Net 30');
  await expect(fields.getByLabel('Ship via')).toHaveValue('Ground');
  await fields.getByLabel('Ship to').fill('Revised instructions');
  await button(fields, 'Find customer').click();
  await button(modal, 'North Utility').click();
  await expect(button(modal, 'Use on order')).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(fields.getByLabel('Ship to')).toHaveValue('Revised instructions');
  await button(fields, 'Find shipping address').click();
  await button(modal, 'North Utility').click();
  await modal.getByRole('searchbox', { name: 'Find a shipping address' }).fill('Dispatch');
  await button(modal, 'Dispatch').click();
  await modal.getByLabel('Replace these entries on the order').check();
  await button(modal, 'Use on order').click();
  await expect(fields.getByLabel('Ship to')).toHaveValue('18 Pine Rd\nDock 4');
  await expect(fields.getByLabel('Contact', { exact: true })).toHaveValue(
    'Riley · riley@example.test',
  );
  await expect(fields.getByLabel('Customer PO')).toHaveValue('PO-333');
});

test('Sales directory · create a new customer and start an order on a narrow screen @unattended', async ({
  page,
}) => {
  const saved = await sales(page, true);
  await button(page, 'Customers').click();
  await button(page, 'New customer').click();
  const edit = page.getByRole('dialog', { name: 'New customer' });
  await expect(edit.getByLabel('Account number')).toHaveValue('C-000001');
  await edit.getByLabel('Customer name').fill('Pine Works');
  await edit.getByLabel('Payment terms').fill('Net 15');
  await button(edit, 'Add address').click();
  await edit.getByLabel('Address label').fill('Warehouse');
  await edit.getByLabel('Address type').selectOption('both');
  await edit.getByLabel('Address', { exact: true }).fill('101 Shop Road');
  await expect
    .poll(() => edit.evaluate((el) => el.scrollWidth - el.clientWidth))
    .toBeLessThanOrEqual(1);
  await button(edit, 'Save customer').click();
  await expect(page.getByText('Customer saved.')).toBeVisible();
  await button(page, 'Start order').click();
  const header = page.getByRole('group', { name: 'Customer and delivery' });
  await expect(header.getByLabel('Customer', { exact: true })).toHaveValue('Pine Works');
  await expect(header.getByLabel('Ship to')).toHaveValue('101 Shop Road');
  await expect(header.getByLabel('Bill to')).toHaveValue('101 Shop Road');
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({
    header: { account_number: 'C-000001', customer: 'Pine Works' },
    customer_id: null,
  });
});
