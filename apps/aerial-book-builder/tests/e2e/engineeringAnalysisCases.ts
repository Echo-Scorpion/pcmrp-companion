import { expect, test, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { catalog, fixture, openEditor } from './engineeringBomCases';
import type {
  BomAnalysis,
  BomAnalysisQuery,
  StructuralLine,
} from '../../src/service/generated/types.gen';

test('Engineering saves the exact approved file and rejects altered receipts @unattended', async ({
  page,
}) => {
  const context = {
    instance_id: '11111111-1111-4111-8111-111111111111',
    actor_sid: 'S-1-5-21-1-2-3-1001',
  };
  const content = Buffer.from(
    '"ASSYPART","PARTNO","QTY"\r\n"FAB-001","000012","-2.25"\r\n',
    'latin1',
  );
  const fingerprint = 'a'.repeat(64);
  const approval = {
    revision: 1,
    source_revision: 'A',
    source_fingerprint: fingerprint,
    part_kind: 'A',
    line_count: 1,
    status: 'approved',
    effective_date: '2026-12-07',
    serial_scope: '',
  };
  const reply = (result: unknown) => ({
    status: 200,
    data: { contract: 'companion-v1', context, result },
  });
  let correct = false;
  const { doc } = await fixture(page, 3, report, (path, body) => {
    if (!path.endsWith('/workspace')) return;
    const { query } = JSON.parse(body);
    if (query.action === 'history')
      return reply({ action: 'history', total: 1, rows: [], active_approval: approval });
    if (query.action !== 'release_file') return;
    expect(query.expected_revision).toBe(1);
    expect(query.source_fingerprint).toBe(fingerprint);
    return reply({
      action: 'release_file',
      parent_part_number: 'FAB-001',
      revision: 1,
      source_fingerprint: fingerprint,
      line_count: 1,
      file_base64: content.toString('base64'),
      sha256: correct ? createHash('sha256').update(content).digest('hex') : '0'.repeat(64),
    });
  });
  const bom = doc('FAB-001');
  bom.draft = {
    revision: 2,
    source_fingerprint: bom.source_fingerprint,
    actor_sid: context.actor_sid,
    saved_at: '2026-12-07T19:00:00Z',
    lines: bom.source_lines,
  };
  await openEditor(page);
  await catalog(page, 'FAB-001');
  await page.getByRole('button', { name: 'Revision history', exact: true }).click();
  await page
    .getByRole('group', { name: 'Approved revision', exact: true })
    .locator('summary')
    .first()
    .click();
  await page.getByText('Approved component file', { exact: true }).click();
  const save = page.getByRole('button', { name: 'Download approved component file' });
  const nativeRequests = () =>
    page.evaluate(() =>
      window.__inventoryRequests.filter((r) => r.method === 'service.engineering.save-release'),
    );
  await save.click();
  await expect(
    page.getByText('The file differs from the approved BOM. Reopen Engineering.'),
  ).toBeVisible();
  expect(await nativeRequests()).toHaveLength(0);
  correct = true;
  await save.click();
  await expect(page.getByText('Saved 1 approved occurrences for FAB-001.')).toBeVisible();
  expect(await nativeRequests()).toEqual([
    {
      method: 'service.engineering.save-release',
      params: { encoded: content.toString('base64'), part: 'FAB-001', revision: 1 },
    },
  ]);
});

export function report(q: BomAnalysisQuery): BomAnalysis {
  const root = q.parent_part_number,
    scale = q.build_quantity ?? 1;
  const line: StructuralLine = {
    part_number: 'FAB-002',
    position: 1,
    position_path: [1],
    description: 'Pedestal',
    item_number: '010',
    path: [root, 'FAB-002'],
    occurrence_path: ['a'],
    quantity: 2,
    extended: 2 * scale,
    unit: 'EA',
    category: 'SUB ASSEMBLY',
    reference: '',
    effective_from: null,
    effective_to: null,
    revision: 'B',
  };
  const nested: StructuralLine = {
    ...line,
    position_path: [1, 2],
    quantity: -2,
    extended: -4 * scale,
    path: [...line.path, 'DECAL'],
    occurrence_path: ['a', 'b'],
    part_number: 'DECAL',
    category: 'DECAL',
    description: 'Stripe',
    reference: 'S/O installation',
  };
  const before = {
    method: 'make',
    shelf_demand: 2,
    order_demand: 4,
    planning_eligible_on_hand: 3,
    open_purchase_supply: 1,
    to_make: 2,
  };
  return {
    parent_part_number: root,
    as_of: q.as_of ?? '2026-12-07',
    build_quantity: scale,
    mode: q.mode,
    rows: [line, nested],
    changes: [
      {
        change: 'edited',
        before: { ...nested, quantity: -1, extended: -2 * scale },
        after: nested,
        fields: ['quantity', 'extended'],
      },
    ],
    totals: [{ part_number: 'DECAL', unit: 'EA', before: -2 * scale, after: -4 * scale }],
    parents: [
      {
        part_number: 'PED',
        line_id: 'p',
        quantity: 1,
        unit: 'EA',
        reference: 'Weld',
        item_number: '005',
      },
    ],
    paths: [{ path: ['UVI10002', 'PED', root], aerial: true, sales_orders: ['016366'] }],
    part_descriptions: { PED: 'Pedestal assembly', UVI10002: 'Completed aerial' },
    materials: [
      { part_number: 'DECAL', before, after: { ...before, order_demand: 6, to_make: 4 } },
    ],
  };
}

test('Engineering analysis finds unopened components and prints and exports the reviewed report @unattended', async ({
  page,
}, info) => {
  await fixture(page, 3, report);
  await openEditor(page);
  await catalog(page, 'FAB-001');
  const panel = page.getByRole('region', { name: 'BOM analysis' });
  await page
    .getByRole('navigation', { name: 'BOM tasks' })
    .getByRole('button', { name: 'Find in entire BOM' })
    .click();
  await panel.getByRole('searchbox').fill('S/O');
  await expect(panel.getByText(/1 matching occurrence/)).toBeVisible();
  await expect(panel.getByText(/S\/O installation/)).toBeVisible();
  await panel.getByLabel('Assembly level').selectOption('direct');
  await expect(
    panel.getByText('No components match this search and assembly level.'),
  ).toBeVisible();
  await panel.getByLabel('Assembly level').selectOption('nested');
  await expect(panel.getByRole('button', { name: 'Open parent BOM FAB-002' })).toBeVisible();
  await page
    .getByRole('navigation', { name: 'BOM tasks' })
    .getByRole('button', { name: 'Where used' })
    .click();
  const parents = panel.getByRole('table', { name: 'Immediate parent occurrences' });
  await expect(parents.getByRole('columnheader')).toHaveText([
    'Parent BOM',
    'Item number',
    'Qty per parent',
    'Reference / instructions',
  ]);
  const parent = parents
    .getByRole('row')
    .filter({ has: page.getByRole('button', { name: 'Open BOM PED', exact: true }) });
  await expect(parent.getByRole('cell')).toHaveText(['005', '1 EA', 'Weld']);
  await expect(parent.getByText('Pedestal assembly')).toBeVisible();
  await panel.getByRole('button', { name: /^Assembly paths/ }).click();
  await panel.getByRole('searchbox', { name: 'Filter usage results' }).fill('Completed & aerial');
  const route = panel.locator('details').filter({ hasText: 'UVI10002' });
  await route.locator('summary').click();
  await expect(route.getByText('UVI10002 › PED › FAB-001')).toBeVisible();
  await panel.getByRole('button', { name: /^Open sales orders/ }).click();
  await expect(panel.getByText('S/O 016366')).toBeVisible();
  await page
    .getByRole('navigation', { name: 'BOM tasks' })
    .getByRole('button', { name: 'Material impact' })
    .click();
  await expect(panel.getByRole('cell', { name: '2 → 4' })).toBeVisible();
  await page
    .getByRole('navigation', { name: 'BOM tasks' })
    .getByRole('button', { name: 'Quantities & reports' })
    .click();
  await panel.getByLabel('Build quantity').fill('2');
  const form = panel.getByRole('combobox', { name: 'Report', exact: true });
  await expect(form).toBeVisible();
  await expect(panel.getByRole('table').getByText('Pedestal')).toBeVisible();
  await expect(panel.getByRole('table').getByText('Stripe')).toHaveCount(0);
  await form.selectOption('exploded');
  await expect(panel.getByRole('table').getByText('Stripe')).toBeVisible();
  await panel.getByRole('button', { name: 'Save PDF' }).click();
  await expect(panel.getByRole('status')).toHaveText('Engineering PDF saved.');
  expect(
    await page.evaluate(
      () =>
        window.__inventoryRequests.find((r) => r.method === 'service.engineering.export-pdf')
          ?.params,
    ),
  ).toEqual({ part: 'FAB-001', form: 'exploded' });
  await panel.getByRole('button', { name: 'Export CSV' }).click();
  await expect(panel.getByText('Engineering CSV saved.')).toBeVisible();
  const csv = await page.evaluate(
    () =>
      window.__inventoryRequests.find((r) => r.method === 'service.engineering.export-csv')?.params
        .csv,
  );
  expect(csv).toContain('Exploded BOM');
  expect(csv).toContain('S/O installation');
  expect(csv).toContain(',-8,');
  await form.selectOption('comparison');
  await expect(panel.getByRole('cell', { name: 'Qty per parent' })).toBeVisible();
  await panel.getByRole('button', { name: 'Print', exact: true }).click();
  expect(
    await page.evaluate(
      () =>
        window.__inventoryRequests.find((r) => r.method === 'service.engineering.print')?.params,
    ),
  ).toEqual({ part: 'FAB-001', form: 'comparison' });
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('.ea-print h1')).toHaveText('BOM comparison');
  await expect(page.locator('#root')).toBeHidden();
  await page.pdf({
    path: info.outputPath('engineering-comparison.pdf'),
    preferCSSPageSize: true,
    printBackground: true,
  });
  await page.emulateMedia({ media: 'screen' });
  await form.selectOption('consolidated');
  await expect(panel.getByRole('cell', { name: '-8', exact: true })).toBeVisible();
});

test('Engineering analysis keeps long search and usage lists inside the workspace @unattended', async ({
  page,
}, info) => {
  await fixture(page, 3, (q) => {
    const result = report(q);
    result.rows = Array.from({ length: 155 }, (_, i) => ({
      ...result.rows![1],
      part_number: 'CHECK-' + String(i + 1).padStart(3, '0'),
      occurrence_path: ['a', String(i)],
      position_path: [1, i + 1],
    }));
    result.parents = Array.from({ length: 120 }, (_, i) => ({
      ...result.parents![0],
      part_number: 'PARENT-' + i,
      line_id: String(i),
    }));
    return result;
  });
  await openEditor(page);
  await catalog(page, 'FAB-001');
  const panel = page.getByRole('region', { name: 'BOM analysis' });
  for (const width of [1024, 1366]) {
    await page.setViewportSize({ width, height: 768 });
    await page.getByRole('button', { name: 'Find in entire BOM', exact: true }).click();
    const grid = panel.getByRole('region', { name: 'Matching components' });
    await expect(grid.getByText('CHECK-001')).toBeVisible();
    await grid.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(grid.getByText('CHECK-155')).toBeVisible();
    await panel.getByRole('searchbox').fill('CHECK-155 & Stripe');
    await expect(panel.getByText(/1 matching occurrence/)).toBeVisible();
    await page.screenshot({ path: info.outputPath('find-' + width + '.png') });
    await page.getByRole('button', { name: 'Where used', exact: true }).click();
    const usage = panel.getByRole('region', { name: 'Direct parent list' });
    await expect(usage).toBeVisible();
    expect(
      await usage.evaluate(
        (el) =>
          el.scrollHeight > el.clientHeight &&
          el.getBoundingClientRect().right <= window.innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({ path: info.outputPath('where-used-' + width + '.png') });
    await page.getByRole('button', { name: 'Quantities & reports', exact: true }).click();
    await panel.getByRole('combobox', { name: 'Report', exact: true }).selectOption('exploded');
    await expect(panel.getByRole('rowheader').filter({ hasText: 'CHECK-155' })).toHaveCount(1);
    await page.screenshot({ path: info.outputPath('report-' + width + '.png') });
  }
});

test('Engineering branch and release keep parent usage collapsed until requested @unattended', async ({
  page,
}) => {
  let lookups = 0;
  await fixture(page, 3, (q) => {
    if (q.mode === 'where_used') lookups++;
    return report(q);
  });
  await openEditor(page);
  await catalog(page, 'FAB-001');
  for (const task of ['Review', 'Copy a BOM branch']) {
    await page.getByRole('button', { name: task, exact: true }).click();
    if (task === 'Copy a BOM branch')
      await page.getByLabel('Assembly occurrence in FAB-001').selectOption('1');
    const usage = page
      .locator('details.ea-disclosure')
      .filter({ has: page.locator('summary').filter({ hasText: /Where .* is used/ }) });
    await expect(usage).not.toHaveAttribute('open', '');
    await expect(usage.getByRole('table')).toHaveCount(0);
    const before = lookups;
    await usage.locator('summary').first().click();
    await expect(usage.getByRole('table', { name: 'Immediate parent occurrences' })).toBeVisible();
    expect(lookups).toBe(before + 1);
    await usage.locator('summary').first().click();
    await expect(usage.getByRole('table')).toHaveCount(0);
  }
});

export async function materialImpactExample(page: Page) {
  await fixture(page, 3, (query) => {
    const base = report(query);
    const changed = base.materials![0];
    return {
      ...base,
      materials: [
        {
          ...changed,
          description: 'Spanish stripe',
          category: 'DECAL',
          unit: 'EA',
          after: { ...changed.after, recommendation: 'Make 4 EA' },
        },
        {
          part_number: 'BOLT',
          description: 'Boom fastener',
          unit: 'EA',
          before: changed.after,
          after: changed.before,
        },
      ],
    };
  });
}

test('Material Impact separates increased and reduced shortages and explains the quantities @unattended', async ({
  page,
}) => {
  await materialImpactExample(page);
  await openEditor(page);
  await catalog(page, 'FAB-001');
  await page
    .getByRole('navigation', { name: 'BOM tasks' })
    .getByRole('button', { name: 'Material impact' })
    .click();
  const panel = page.getByRole('region', { name: 'Material requirements comparison' });
  await expect(panel.getByRole('heading', { name: '2 affected parts' })).toBeVisible();
  await panel.getByRole('button', { name: /Shortage decreased/ }).click();
  await expect(panel.getByText('Boom fastener')).toBeVisible();
  await expect(panel.getByText('Spanish stripe')).toHaveCount(0);
  await panel.getByRole('button', { name: /All changes/ }).click();
  await panel.getByRole('searchbox').fill('*Spanish* & *stripe*');
  await expect(panel.getByText('Boom fastener')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Quantity breakdown for DECAL' }).click();
  const detail = panel.getByRole('table', { name: 'Quantity breakdown for DECAL' });
  await expect(detail.getByRole('row', { name: /Eligible stock/ }).getByRole('cell')).toHaveText([
    '3 EA',
    '3 EA',
  ]);
  await expect(detail.getByRole('row', { name: /Net shortage/ }).getByRole('cell')).toHaveText([
    '2 EA',
    '4 EA',
  ]);
  await expect(
    detail
      .getByRole('row', { name: /Recommended action/ })
      .getByRole('cell')
      .last(),
  ).toHaveText('Make 4 EA');
  await panel.getByRole('button', { name: 'Quantity breakdown for DECAL' }).click();
  await expect(detail).toHaveCount(0);
});
