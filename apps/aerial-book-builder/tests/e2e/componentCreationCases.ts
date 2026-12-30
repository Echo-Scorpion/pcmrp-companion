import { expect, test, type Page } from '@playwright/test';
import type { WorkspaceCommand } from '../../src/service/generated/types.gen';
import { fixture, openEditor, catalog, pick } from './engineeringBomCases';

const proposal = '5ae790f3-f625-48fa-94b8-228709de0f80';
const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};

export async function replacement(page: Page, inPanel = false) {
  const commands: WorkspaceCommand['command'][] = [];
  let activeProposal = proposal;
  const setup = await fixture(page, 3, undefined, (path, body) => {
    if (path.endsWith('/workspace')) {
      const { query } = JSON.parse(body);
      if (query.action === 'ecn_queue' && commands.some((c) => c.action === 'submit_part')) {
        const item = {
          kind: 'part',
          part_number: '00071-PLATE',
          proposal_id: proposal,
          revision: 1,
          revision_label: '0.1',
          status: 'submitted',
          description: 'New steel plate',
          reason: 'New part needed',
          source_revision: '',
          submitted_by: 'Fixture engineer',
          submitted_at: '2026-12-10T14:00:00Z',
        };
        return {
          status: 200,
          data: {
            contract: 'companion-v1',
            context,
            result: {
              action: query.action,
              rows: [item],
              total: 1,
              submitted_count: 1,
              approved_count: 0,
              verified_count: 0,
            },
          },
        };
      }
      if (query.action !== 'part_detail') return;
      if (query.part_number === 'FAB-002' || query.part_number === 'FAB-004') {
        const parent = setup.doc(query.part_number);
        return {
          status: 200,
          data: {
            contract: 'companion-v1',
            context,
            result: {
              ...query,
              has_bom: parent.source_lines.length > 0,
              has_bom_draft: true,
              current: {
                description: parent.description,
                unit: parent.unit,
                part_kind: parent.part_kind,
                part_type: parent.part_category,
                location: '',
              },
              source_fingerprint: parent.source_fingerprint,
            },
          },
        };
      }
      if (setup.doc(query.part_number).new_design) {
        return {
          status: 200,
          data: {
            contract: 'companion-v1',
            context,
            result: {
              ...query,
              has_bom_draft: true,
              current: null,
              source_fingerprint: 'a'.repeat(64),
            },
          },
        };
      }
      const saved = commands.find((c) => c.action === 'save_part');
      if (!saved || saved.action !== 'save_part' || saved.part_number !== query.part_number) return;
      return {
        status: 200,
        data: {
          contract: 'companion-v1',
          context,
          result: {
            ...query,
            current: null,
            source_fingerprint: 'a'.repeat(64),
            draft: {
              part_number: query.part_number,
              mode: 'create',
              revision: 1,
              status: commands.some((c) => c.action === 'submit_part')
                ? 'submitted'
                : 'preliminary',
              proposal_id: activeProposal,
              reason: 'New part needed',
              proposed: saved.fields,
              actor_name: 'Fixture engineer',
              saved_at: '2026-12-10T14:00:00Z',
              before: null,
            },
          },
        },
      };
    }
    if (!path.endsWith('/command')) return;
    const { command } = JSON.parse(body) as WorkspaceCommand;
    commands.push(command);
    const ok = (parents: string[], status = 'preliminary') => ({
      status: 200,
      data: {
        contract: 'companion-v1',
        context,
        result: { action: command.action, parents, status, revision: 1, proposal_id: proposal },
      },
    });
    if (command.action === 'save_part') return ok([command.part_number]);
    if (command.action === 'submit_part') return ok([command.part_number], 'submitted');
    if (command.action === 'create_bom' || command.action === 'duplicate') {
      const next = setup.doc(command.new_part_number);
      const source = command.action === 'duplicate' ? setup.doc(command.parent_part_number) : null;
      Object.assign(next, {
        new_design: true,
        description: command.description,
        part_kind: 'A',
        draft: {
          revision: 1,
          revision_label: '0.1',
          source_fingerprint: next.source_fingerprint,
          saved_at: '2026-12-10T14:00:00Z',
          actor_sid: 'S-1-5-21-1-2-3-1001',
          header_comment: '',
          lines: source?.source_lines ?? [],
        },
      });
      return ok([command.new_part_number]);
    }
  });
  await openEditor(page);
  await catalog(page, 'FAB-001');
  const grid = page.getByLabel('BOM components', { exact: true });
  await expect
    .poll(() => grid.evaluate((node) => node.scrollWidth - node.clientWidth))
    .toBeLessThanOrEqual(1);
  const prior = page.getByRole('textbox', { name: 'Quantity for FAB-002 (line 1)', exact: true });
  await prior.fill('2.125');
  const row = page.getByRole('row', { name: 'Line 2, FAB-003', exact: true });
  const area = inPanel ? page.getByRole('complementary', { name: 'BOM line details' }) : row;
  if (inPanel) {
    await row.getByRole('cell', { name: 'EA', exact: true }).click();
    await area.getByRole('textbox', { name: 'Line instructions' }).fill('Only the second line');
    await area.getByRole('button', { name: 'Replace component' }).click();
  } else {
    await row.getByRole('button', { name: /Replace part number/ }).click();
  }
  return {
    ...setup,
    commands,
    area,
    prior,
    supersedePart: () => {
      activeProposal = '13218be1-a869-45b8-b2f4-dcf7b1280a60';
    },
  };
}

test('Use an existing BOM without dropping an inventory item’s first preliminary BOM approval @unattended', async ({
  page,
}) => {
  const { area, prior, saves, commands } = await replacement(page);
  async function choose(number: string, label: string) {
    await area.getByRole('button', { name: 'New BOM', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'New BOM', exact: true });
    await dialog.getByRole('radio', { name: 'Existing inventory item' }).check();
    await dialog.getByLabel('Existing part number').fill(number);
    await dialog.getByRole('button', { name: label, exact: true }).click();
    await area.getByRole('button', { name: 'Use 5 EA', exact: true }).click();
    await area.getByRole('button', { name: 'Apply replacement', exact: true }).click();
    await expect(prior).toHaveValue('2.125');
  }
  await choose('FAB-002', 'Use existing BOM');
  await expect(page.getByRole('region', { name: 'Component approvals' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await area.getByRole('button', { name: /Replace part number/ }).click();
  await choose('FAB-004', 'Use preliminary BOM');
  await expect(page.getByText(/Approve BOM FAB-004/)).toBeVisible();
  await page.getByRole('button', { name: 'Save Preliminary', exact: true }).click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0].component_requests).toEqual({ 'FAB-004': { kind: 'bom' } });
  expect(commands).toHaveLength(0);
});

for (const submit of [false, true]) {
  test(
    'Replace a BOM line with a new part and ' +
      (submit ? 'submit' : 'save') +
      ' its own ECN @unattended',
    async ({ page }, info) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      const { commands, area, saves, prior, supersedePart } = await replacement(page, submit);
      const create = area.getByRole('button', { name: 'New part', exact: true });
      await create.click();
      const modal = page.getByRole('dialog', { name: 'New part', exact: true });
      await modal.getByLabel('New part number').fill('00071-plate');
      await modal.getByLabel('Description', { exact: true }).fill('New steel plate');
      await modal.getByLabel('Stock unit').fill('FT');
      await modal.getByLabel('Part type').selectOption('CNC Plasma');
      await modal
        .getByRole('button', {
          name: submit ? 'Submit for review' : 'Save preliminary',
          exact: true,
        })
        .click();
      await expect(modal).toHaveCount(0);
      const usage = area.getByRole('textbox', { name: 'Usage per parent (FT)', exact: true });
      await expect(usage).toHaveValue('');
      if (!submit) {
        await usage.press('Escape');
        await area.getByRole('button', { name: /Replace part number/ }).click();
        const input = area.getByLabel('Replacement part', { exact: true });
        await input.fill('00071-plate');
        await input.press('Enter');
        await expect(usage).toHaveValue('');
      }
      await expect(area.getByRole('button', { name: /Use 5/ })).toHaveCount(0);
      await usage.fill('0.095');
      await page.screenshot({ path: info.outputPath('replacement.png') });
      await area.getByRole('button', { name: 'Apply replacement' }).click();
      await expect(prior).toHaveValue('2.125');
      await expect(
        page.getByRole('textbox', { name: 'Quantity for 00071-PLATE (line 2)' }),
      ).toHaveValue('0.095');
      await expect(
        page.getByRole('textbox', { name: 'Quantity for FAB-003 (line 3)' }),
      ).toHaveValue('-2');
      await expect(page.getByText(/Approve part 00071-PLATE/)).toBeVisible();
      const pending = page.getByRole('row', { name: 'Line 2, 00071-PLATE', exact: true });
      await expect(
        pending.getByRole('button', { name: 'Find 00071-PLATE in Inventory' }),
      ).toHaveCount(0);
      await expect(pending.getByRole('button', { name: 'Open BOM for 00071-PLATE' })).toHaveCount(
        0,
      );
      if (!submit) await page.screenshot({ path: info.outputPath('pending.png') });
      await page.getByRole('button', { name: 'Open 00071-PLATE', exact: true }).click();
      if (submit) {
        const selected = page.getByRole('article', { name: 'Selected proposal' });
        await expect(selected.getByRole('heading', { name: '00071-PLATE' })).toBeVisible();
        await expect(selected.getByText('New part needed').first()).toBeVisible();
      } else {
        const child = page.getByRole('dialog', { name: '00071-PLATE', exact: true });
        await expect(child.getByLabel('Description', { exact: true })).toHaveValue(
          'New steel plate',
        );
        await child.getByRole('button', { name: 'Close part' }).click();
      }
      await page.getByRole('button', { name: 'Back', exact: true }).click();
      await expect(prior).toHaveValue('2.125');
      await expect(
        page.getByRole('textbox', { name: 'Quantity for 00071-PLATE (line 2)' }),
      ).toHaveValue('0.095');
      expect(saves).toHaveLength(0);
      expect(commands.map((c) => c.action)).toEqual(
        submit ? ['save_part', 'submit_part'] : ['save_part'],
      );
      await page.getByRole('button', { name: 'BOM comments', exact: true }).click();
      const save = page.getByRole('button', { name: 'Save Preliminary', exact: true });
      await save.click();
      await expect.poll(() => saves.length).toBe(1);
      await expect(save).toBeDisabled();
      await page.getByRole('button', { name: 'Back', exact: true }).click();
      const undo = page.getByRole('button', { name: 'Undo', exact: true });
      await expect(undo).toBeDisabled();
      await prior.fill('2.25');
      await undo.click();
      await expect(prior).toHaveValue('2.125');
      await expect(
        page.getByRole('textbox', { name: 'Quantity for 00071-PLATE (line 2)' }),
      ).toHaveValue('0.095');
      expect(saves[0].component_requests).toEqual({
        '00071-PLATE': { kind: 'part', proposal_id: proposal },
      });
      expect(saves[0].unit_confirmations?.['2']).toEqual({
        from_unit: 'EA',
        to_unit: 'FT',
        quantity: 0.095,
      });
      if (submit) expect(saves[0].lines[1].reference).toBe('Only the second line');
      await page.getByRole('button', { name: 'Review', exact: true }).click();
      await expect(
        page.getByRole('button', { name: 'Submit for review', exact: true }),
      ).toBeDisabled();
      await expect(page.getByText(/Approve part 00071-PLATE/)).toBeVisible();
      if (!submit) {
        supersedePart();
        await page.getByRole('button', { name: 'Open 00071-PLATE', exact: true }).click();
        await expect(
          page.getByRole('alert').filter({ hasText: 'The ECN for 00071-PLATE changed' }),
        ).toBeVisible();
        expect(saves).toHaveLength(1);
      }
    },
  );
}

for (const duplicate of [false, true]) {
  test(
    'Replace a BOM line with ' +
      (duplicate ? 'a duplicate of another' : 'a new blank') +
      ' BOM and return to the same parent @unattended',
    async ({ page }, info) => {
      await page.setViewportSize({ width: 1366, height: 768 });
      const { commands, area, saves, prior } = await replacement(page);
      const title = duplicate ? 'Duplicate BOM' : 'New BOM';
      const start = area.getByRole('button', { name: title, exact: true });
      await start.click();
      const modal = page.getByRole('dialog', { name: title, exact: true });
      await modal.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(prior).toHaveValue('2.125');
      expect(commands).toHaveLength(0);
      await start.click();
      if (duplicate) {
        await pick(page, 'BOM to duplicate', 'FAB-002');
        await expect(modal.getByLabel('Assembly description')).toHaveValue(
          'Test engineering parent',
        );
      }
      await modal.getByLabel('New assembly part number').fill('00071-new');
      await modal.getByLabel('Assembly description').fill('New bracket assembly');
      const bottomGap = await modal.evaluate((node) => {
        const end = node.querySelector('form footer')!.getBoundingClientRect().bottom;
        return node.getBoundingClientRect().bottom - end;
      });
      expect(bottomGap).toBeGreaterThanOrEqual(0);
      expect(bottomGap).toBeLessThan(64);
      await page.screenshot({ path: info.outputPath('design.png') });
      await modal
        .getByRole('button', { name: duplicate ? 'Create duplicate' : 'Create preliminary BOM' })
        .click();
      await expect(modal).toHaveCount(0);
      const usage = area.getByRole('textbox', { name: 'Usage per parent (EA)', exact: true });
      await expect(usage).toHaveValue('');
      if (duplicate) {
        await area.getByRole('button', { name: 'Cancel replacement', exact: true }).click();
        await area.getByRole('button', { name: /Replace part number/ }).click();
        const input = area.getByLabel('Replacement part', { exact: true });
        await input.fill('00071-new');
        await input.press('Enter');
        await expect(usage).toHaveValue('');
      }
      await area.getByRole('button', { name: 'Use 5 EA', exact: true }).click();
      await expect(usage).toHaveValue('5');
      await usage.press('Enter');
      await expect(prior).toHaveValue('2.125');
      const child = page.getByRole('textbox', { name: 'Quantity for 00071-NEW (line 2)' });
      await expect(child).toHaveValue('5');
      await expect(page.getByText(/Approve BOM 00071-NEW/)).toBeVisible();
      await page.screenshot({ path: info.outputPath('child-pending.png') });
      expect(saves).toHaveLength(0);
      expect(commands).toHaveLength(1);
      expect(commands[0]).toMatchObject(
        duplicate
          ? { action: 'duplicate', new_part_number: '00071-NEW', parent_part_number: 'FAB-002' }
          : { action: 'create_bom', new_part_number: '00071-NEW' },
      );
      await page.getByRole('button', { name: 'Open BOM for 00071-NEW', exact: true }).click();
      await page.getByRole('button', { name: 'Save and open', exact: true }).click();
      await expect(page.getByRole('heading', { name: /00071-NEW/ })).toBeVisible();
      if (duplicate) {
        await page.getByRole('button', { name: 'BOM comments', exact: true }).click();
        await page.getByLabel('Companion revision note').fill('Keep these decal changes');
        await page.getByRole('button', { name: 'Back', exact: true }).click();
      }
      await page.getByRole('button', { name: 'Back', exact: true }).click();
      await expect(child).toHaveValue('5');
      await expect(prior).toHaveValue('2.125');
      expect(saves[0].component_requests).toEqual({ '00071-NEW': { kind: 'bom' } });
      if (duplicate) {
        await page.getByRole('button', { name: 'Resume 00071-NEW', exact: true }).click();
        await page.getByRole('button', { name: 'BOM comments', exact: true }).click();
        await expect(page.getByLabel('Companion revision note')).toHaveValue(
          'Keep these decal changes',
        );
        expect(saves).toHaveLength(1);
      }
    },
  );
}
