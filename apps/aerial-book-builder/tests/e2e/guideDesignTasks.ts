import type { designCaptions } from '../../src/service/guides/designTutorials';
import { expect } from '@playwright/test';
import { button, type GuideStories } from './guideMovie';
import { catalog, fixture, openEditor } from './engineeringBomCases';
import { assemblyCopyExample } from './assemblyCopyCases';
import { materialImpactExample } from './engineeringAnalysisCases';
import { partRequestExample } from './engineeringWorkflowCases';
import { connectedVault } from './guideEngineering';

export const designStories: GuideStories<typeof designCaptions> = {
  async 'copy-assembly'(film, page) {
    const { serial } = await assemblyCopyExample(page, 'serial');
    await openEditor(page);
    await film.click(button(page, 'Copy assembly'));
    const dialog = page.getByRole('dialog', { name: 'Copy assembly' });
    const source = dialog.getByRole('textbox', { name: 'Source assembly or serial', exact: true });
    await film.fill(source, serial);
    await source.press('Enter');
    await expect(dialog.getByText('M9', { exact: true })).toBeVisible();
    await film.click(dialog.getByRole('radio', { name: 'Only ' + serial }));
    await film.fill(dialog.getByRole('searchbox', { name: 'Find a component' }), 'LABEL');
    await expect(dialog.getByRole('button', { name: /Edit position/ })).toHaveCount(4);
    await film.click(button(dialog, 'Edit position 2.1 LABEL'));
    const replacement = dialog.getByRole('textbox', { name: 'Replacement part', exact: true });
    await film.fill(replacement, 'FAB-008');
    await replacement.press('Enter');
    await expect(dialog.getByText('Spanish label', { exact: true }).first()).toBeVisible();
    await film.click(button(dialog, 'Number assemblies'));
    await film.fill(dialog.getByRole('textbox', { name: 'New root number' }), 'COPY-ROOT');
    await film.fill(dialog.getByRole('textbox', { name: 'New number for SUB at 2' }), 'COPY-SUB');
    await dialog
      .getByRole('textbox', { name: 'Description for SUB at 2' })
      .fill('Panel with Spanish label');
    await film.click(button(dialog, 'Review copy'));
    await expect(dialog.getByText(/Read both labels/).first()).toBeVisible();
    await film.click(dialog.getByText(/1 unchanged line/).first());
    await expect(dialog.getByText('Position 1 · Item 4', { exact: true })).toBeVisible();
    await film.click(button(dialog, 'Save draft'));
    await film.fill(
      dialog.getByRole('textbox', { name: 'Reason for this copy' }),
      'Translate selected label',
    );
    await film.click(button(dialog, 'Submit one ECN'));
    await film.show(dialog.getByText(/Submitted for review/).first());
  },
  async 'bom-comments'(film, page) {
    const { doc, saves } = await fixture(page);
    const slots = Array<string>(20).fill('');
    slots[0] = 'Set the base';
    slots[6] = 'Check alignment';
    doc('FAB-001').source_routing = {
      state: 'available',
      fingerprint: 'd'.repeat(64),
      records: [[...slots]],
    };
    await openEditor(page);
    await catalog(page, 'FAB-001');
    await film.click(button(page, 'BOM comments'));
    const comment = page.getByRole('textbox', { name: 'pc/MRP BOM comments', exact: true });
    await expect(comment).toHaveValue(slots.slice(0, 7).join('\n'));
    await film.show(comment);
    slots[1] = 'Check the part label';
    await film.fill(comment, slots.slice(0, 7).join('\n'));
    await film.fill(
      page.getByRole('textbox', { name: 'Companion revision note' }),
      'Clarify the label check',
    );
    await film.click(button(page, 'Save Preliminary'));
    await expect.poll(() => saves.length).toBe(1);
    expect(saves[0].routing_edit?.slots).toEqual(slots);
  },
  async 'external-part'(film, page) {
    const { saves } = await partRequestExample(page);
    await openEditor(page);
    await catalog(page, 'FAB-001');
    await film.click(button(page, 'Manage part numbers'));
    const form = page
      .locator('section')
      .filter({ has: page.getByRole('heading', { name: 'Part identity requests', exact: true }) })
      .last();
    await film.fill(form.getByLabel('Part number', { exact: true }), 'FAB-007');
    await film.fill(form.getByLabel('Description'), 'Replacement handle');
    await film.fill(form.getByLabel('Reason'), 'Add to this assembly');
    await film.click(button(form, 'Submit part request'));
    await film.click(button(form, 'Check Inventory and resume'));
    await film.click(button(page, 'Save Preliminary'));
    await expect.poll(() => saves.length).toBe(1);
    expect(saves[0].lines.some((line) => line.part_number === 'FAB-007')).toBe(true);
  },
  async 'material-impact'(film, page) {
    await materialImpactExample(page);
    await openEditor(page);
    await catalog(page, 'FAB-001');
    const tasks = page.getByRole('navigation', { name: 'BOM tasks' });
    await film.click(button(tasks, 'Material impact'));
    const panel = page.getByRole('region', { name: 'Material requirements comparison' });
    await expect(panel.getByRole('heading', { name: '2 affected parts' })).toBeVisible();
    await film.click(panel.getByRole('button', { name: /Shortage decreased/ }));
    await expect(panel.getByText('Boom fastener')).toBeVisible();
    await film.click(panel.getByRole('button', { name: /All changes/ }));
    await film.fill(panel.getByRole('searchbox'), '*Spanish* & *stripe*');
    await film.click(button(panel, 'Quantity breakdown for DECAL'));
    const detail = panel.getByRole('table', { name: 'Quantity breakdown for DECAL' });
    await film.show(detail.getByRole('row', { name: /Eligible stock/ }));
    await film.show(detail.getByRole('row', { name: /Net shortage/ }));
    await film.show(detail.getByText('Make 4 EA'));
  },
  async 'vault-versions'(film, page) {
    const view = await connectedVault(page);
    await button(view.getByRole('group', { name: 'Search type' }), 'Items').click();
    await film.fill(view.getByRole('searchbox', { name: 'Search Vault items' }), 'DEMO-010');
    await button(view, 'DEMO-010').click();
    const panel = view.getByRole('complementary', { name: 'Item details' });
    await film.click(panel.getByRole('tab', { name: 'Where used' }));
    await expect(panel.getByText('Qty 3 ea')).toBeVisible();
    await film.click(panel.getByRole('button', { name: /DEMO-500/ }));
    await page.evaluate(() => {
      window.__directChildren = 'linked';
    });
    await film.click(panel.getByRole('tab', { name: 'Uses (BOM)' }));
    const views = panel.getByRole('group', { name: 'Vault BOM view' });
    await expect(button(views, 'Current')).toHaveAttribute('aria-pressed', 'true');
    const row = panel.getByRole('listitem').filter({ hasText: 'DEMO-010' });
    await film.show(row.getByText('Position 10'));
    await film.click(button(views, 'As saved'));
    await expect(panel.getByText(/No direct BOM components/)).toBeVisible();
    await film.click(panel.getByRole('tab', { name: 'Versions' }));
    await panel.getByRole('button', { name: /DEMO-500/ }).click();
    await panel.getByRole('tab', { name: 'Uses (BOM)' }).click();
    await film.show(panel.getByText(/Earlier version · Showing relationships as saved/));
  },
};
