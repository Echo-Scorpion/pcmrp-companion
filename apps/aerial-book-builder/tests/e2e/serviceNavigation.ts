import { expect, type Page } from '@playwright/test';

const groups = {
  Inventory: null,
  'Book Builder': 'Production',
  'Production Reports': 'Production',
  'Work Orders': 'Production',
  Shortages: 'Production',
  MRP: 'Purchasing',
  Quotes: 'Purchasing',
  'Purchase orders': 'Purchasing',
  'Lead Times': 'Purchasing',
  Drawings: 'Engineering',
  'BOM Editor': 'Engineering',
  Parts: 'Engineering',
  ECNs: 'Engineering',
  Vault: 'Engineering',
  'Bulk Changes': 'Engineering',
  Settings: null,
} as const;

export async function openServiceWorkflow(page: Page, workflow: keyof typeof groups) {
  const navigation = page.getByRole('navigation', { name: 'Workflows' });
  await navigation.waitFor();
  await expect(navigation).not.toHaveAttribute('data-navigation', 'pending');
  const layout = await navigation.getAttribute('data-navigation');
  if (layout && layout !== 'top') {
    const name =
      workflow === 'MRP' ? 'Purchasing MRP' : workflow === 'Quotes' ? 'Supplier Quotes' : workflow;
    const button = navigation.getByRole('button', { name, exact: true });
    if (layout === 'drawer' && !(await button.isVisible())) {
      await navigation.getByRole('button', { name: 'Open side menu' }).click();
    }
    await button.click();
    return;
  }
  const group = groups[workflow];
  if (group) await navigation.getByRole('button', { name: group, exact: true }).click();
  if (workflow === 'BOM Editor' || workflow === 'Bulk Changes') {
    await navigation.getByRole('button', { name: 'BOMs', exact: true }).click();
  }
  await navigation.getByRole('button', { name: workflow, exact: true }).click();
}
