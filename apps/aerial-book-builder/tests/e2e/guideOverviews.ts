import { expect } from '@playwright/test';
import type { overviewCaptions } from '../../src/service/guides/overviews';
import { button, nav, home, type GuideStories } from './guideMovie';
import { catalog, loadCatalog } from './supplierTermsFixture';
import { recordedOrder } from '../fixtures/receiverEvidence';
import { mockPurchaseOrders } from './purchaseOrderCases';
import { openPlan, planningRows } from './purchasingMrpCases';
import { fixture } from './engineeringBomCases';
import { report } from './engineeringAnalysisCases';
import { partExample } from './engineeringPartCases';
import { queue } from './engineeringReviewQueueCases';
import { practiceVault } from './vaultCases';
import { bulkParent } from './guideEngineering';
import { shortageExample } from './guideProduction';

export const overviewStories: GuideStories<typeof overviewCaptions> = {
  async 'overview-basics'(film, page) {
    await home(page);
    await film.show(page.getByRole('status'));
    await film.show(page.getByRole('navigation', { name: 'Workflows' }));
    await film.click(button(page, 'Help for Inventory Lookup'));
    await film.click(
      button(page.getByRole('dialog', { name: 'Documentation & Tutorials' }), 'Overviews'),
    );
  },
  async 'overview-inventory'(film, page) {
    await home(page);
    const drawer = page.getByRole('complementary', { name: 'Part details' });
    await film.show(page.getByRole('textbox', { name: 'Search inventory' }));
    await film.click(button(page, 'Find FAB-001 in Inventory'));
    await film.click(button(drawer, 'Where this part is used'));
    await expect(drawer.getByText('ASSEMBLY-1', { exact: true })).toBeVisible();
    await film.show(drawer.getByRole('tablist', { name: 'Part information' }));
  },
  async 'overview-books'(film, page) {
    await home(page);
    await film.click(nav(page, 'Book Builder'));
    await film.click(page.getByLabel('Select Sales Order SO1', { exact: true }));
    const units = page.getByRole('region', { name: 'Reviewed units' });
    await expect(units).toContainText('Cut bracket');
    await film.show(units.getByText('Cut bracket', { exact: true }).first());
    await film.show(button(page, 'Build PDF'));
  },
  async 'overview-reports'(film, page) {
    await home(page);
    await film.click(nav(page, 'Production Reports'));
    await film.fill(page.getByRole('textbox', { name: 'Sales Orders', exact: true }), 'SO1');
    await expect(button(page, 'Generate PDF')).toBeEnabled();
    await film.show(page.getByText('Filtered totals', { exact: true }));
    await film.show(button(page, 'Generate PDF'));
  },
  async 'overview-work-orders'(film, page) {
    await home(page);
    await film.click(nav(page, 'Work Orders'));
    await film.click(button(page, 'Search assemblies'));
    await film.click(page.getByRole('option', { name: /UTLN-TEST/ }));
    await film.fill(page.getByRole('spinbutton', { name: 'Manual quantity', exact: true }), '3');
  },
  async 'overview-shortages'(film, page) {
    await shortageExample(page);
    await film.click(nav(page, 'Shortages'));
    await film.click(button(page.getByRole('group', { name: 'Part types' }), 'FAB'));
    await film.show(
      page.getByRole('region', { name: 'Shortage list' }).getByRole('row', { name: /FAB-001/ }),
    );
    await film.click(button(page, 'Open Work Orders for FAB-001'));
    await expect(page.getByRole('textbox', { name: 'Assembly part number' })).toHaveValue(
      'FAB-001',
    );
  },
  async 'overview-mrp'(film, page) {
    const rows = planningRows(12);
    const part = rows[0].partno;
    const table = await openPlan(page, rows);
    await loadCatalog(page, catalog(part));
    await film.show(page.getByRole('group', { name: 'Planning source' }));
    await film.fill(page.getByRole('searchbox', { name: 'Search shortages' }), part);
    await film.show(table.getByRole('button', { name: 'Why this quantity for ' + part + '?' }));
    await film.click(button(table, 'Suppliers for ' + part));
    await expect(page.getByRole('dialog', { name: 'Supplier terms' })).toBeVisible();
  },
  async 'overview-quotes'(film, page) {
    await mockPurchaseOrders(page);
    await home(page);
    await film.click(nav(page, 'Supplier Quotes'));
    await film.click(page.getByRole('button', { name: /RFQ 103/ }));
    await film.show(page.getByRole('table', { name: 'Supplier replies for COMP' }));
    await film.show(page.getByRole('table', { name: 'Quoted totals by supplier and currency' }));
  },
  async 'overview-purchase-orders'(film, page) {
    await mockPurchaseOrders(page, { initialOrder: recordedOrder() });
    await home(page);
    await film.click(nav(page, 'Purchase orders'));
    await film.show(page.getByRole('searchbox', { name: 'Find purchase orders' }));
    await film.show(page.getByRole('table', { name: 'Purchase order lines' }));
    await film.show(page.getByRole('table', { name: 'Receipt balances' }));
  },
  async 'overview-parts'(film, page) {
    await partExample(page);
    await home(page);
    await film.click(nav(page, 'Parts'));
    await film.fill(page.getByRole('searchbox', { name: 'Search inventory' }), 'FAB-001');
    await film.click(page.getByRole('option', { name: /FAB-001/ }).first());
    await film.show(page.getByRole('dialog', { name: 'FAB-001' }).getByLabel('Stock unit'));
  },
  async 'overview-bom-editor'(film, page) {
    await fixture(page, 3, report);
    await home(page);
    await film.click(nav(page, 'BOM Editor'));
    await film.click(button(page.getByRole('table', { name: 'BOM search results' }), 'FAB-001'));
    await film.show(page.getByRole('row', { name: 'Line 1, FAB-002', exact: true }));
    await film.show(button(page.getByRole('navigation', { name: 'BOM tasks' }), 'Where used'));
  },
  async 'overview-bom-bulk'(film, page) {
    await bulkParent(page);
    await film.click(nav(page, 'Bulk Changes'));
    await film.show(page.getByRole('textbox', { name: 'Replacement component', exact: true }));
    await film.click(button(page, 'Import a spreadsheet'));
    await film.show(page.getByLabel('Paste cells from Excel'));
  },
  async 'overview-ecns'(film, page) {
    await queue(page, { examplePart: 'FAB-010', destination: 'pc/MRP practice copy' });
    await home(page);
    const proposal = page.getByRole('article', { name: 'Selected proposal' });
    await film.click(nav(page, 'ECNs'));
    await film.show(proposal.getByText('Increase brackets for the new boom'));
    await film.show(proposal.getByRole('table', { name: 'Component changes' }));
    await film.show(proposal.getByText('pc/MRP practice copy', { exact: true }));
  },
  async 'overview-drawings'(film, page) {
    await home(page);
    await film.click(nav(page, 'Drawings'));
    await film.fill(page.getByRole('textbox', { name: 'Search drawing filenames' }), 'FAB-001');
    await film.click(button(page, 'FAB-001 Rev B.pdf 2 pages'));
    await expect(page.getByRole('img', { name: 'FAB-001 Rev B.pdf, page 1' })).toHaveAttribute(
      'data-rendered-page',
      '1',
    );
    await film.show(button(page, 'Keep offline'));
  },
  async 'overview-vault'(film, page) {
    await practiceVault(page);
    await home(page);
    const vault = page.getByRole('region', { name: 'Vault files' });
    await film.click(nav(page, 'Vault'));
    await film.click(button(vault, 'Use open Vault'));
    await film.show(vault.getByRole('group', { name: 'Search type' }));
    await button(vault, 'Controls').click();
    await film.click(button(vault, 'CAB VALVE.ipt'));
    await expect(vault.getByText('Version 7', { exact: true })).toBeVisible();
  },
  async 'overview-settings'(film, page) {
    await home(page);
    const sections = page.getByRole('navigation', { name: 'Settings sections' });
    await film.click(nav(page, 'Settings'));
    await film.click(button(sections, 'Part types'));
    await film.click(button(sections, 'Printing'));
    await film.click(button(sections, 'Navigation'));
  },
};
