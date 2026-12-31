import { expect, test, type Page } from '@playwright/test';
import { catalog, fixture, openEditor } from './engineeringBomCases';
import { openServiceWorkflow } from './serviceNavigation';
import type {
  PartEcn,
  WorkspaceCommand,
  WorkspaceQuery,
} from '../../src/service/generated/types.gen';

const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const reply = (result: unknown) => ({
  status: 200,
  data: { contract: 'companion-v1', context, result },
});

test('New BOM finds an existing inventory item, preserves its master fields and blocks occupied BOMs @unattended', async ({
  page,
}) => {
  const commands: WorkspaceCommand['command'][] = [];
  const digest = 'd'.repeat(64);
  const supported = 'FAB-003';
  const bom = await fixture(page, 3, undefined, (path, body) => {
    if (path.endsWith('/workspace')) {
      const { query } = JSON.parse(body);
      if (query.action === 'part_detail')
        return reply({
          action: 'part_detail',
          part_number: query.part_number,
          current: {
            description: '',
            unit: 'ea',
            location: 'S2',
            part_kind: 'P',
            part_type: 'CNC Plasma',
          },
          source_fingerprint: digest,
          has_bom: query.part_number === 'FAB-001',
          has_bom_draft: query.part_number === 'FAB-002',
          draft: null,
        });
    }
    if (!path.endsWith('/command')) return;
    const { command } = JSON.parse(body) as WorkspaceCommand;
    commands.push(command);
    if (command.action !== 'create_bom') return;
    const doc = bom.doc(command.new_part_number);
    doc.part_kind = 'P';
    doc.description = 'Existing inventory first preliminary';
    return reply({
      action: command.action,
      status: 'preliminary',
      parents: [command.new_part_number],
      revision: 1,
    });
  });
  await openEditor(page);
  await page.getByRole('button', { name: 'New BOM', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'New BOM', exact: true });
  const submit = dialog.getByRole('button', { name: 'Create preliminary BOM' });
  await dialog.getByLabel('New assembly part number').fill('NEW-44');
  await dialog.getByLabel('Assembly description').fill('Brand-new BOM');
  await dialog.getByRole('radio', { name: 'Existing inventory item' }).check();
  for (const number of ['FAB-001', 'FAB-002']) {
    await dialog.getByLabel('Existing part number').fill(number);
    await expect(dialog.getByRole('button', { name: 'Open existing BOM' })).toBeVisible();
    await expect(submit).toBeDisabled();
  }
  await dialog.getByRole('radio', { name: 'New number' }).check();
  await expect(dialog.getByLabel('New assembly part number')).toHaveValue('NEW-44');
  await expect(dialog.getByLabel('Assembly description')).toHaveValue('Brand-new BOM');
  await dialog.getByRole('radio', { name: 'Existing inventory item' }).check();
  await dialog.getByRole('button', { name: 'Search inventory' }).click();
  const picker = page.getByRole('dialog', { name: 'Search inventory' });
  await picker.getByRole('searchbox').fill(supported);
  await picker.getByRole('option', { name: /FAB-003/ }).click();
  await expect(dialog.getByLabel('Stock unit')).toHaveValue('ea');
  await expect(dialog.getByLabel('Assembly description')).toHaveAttribute('readonly', '');
  await expect(dialog.getByLabel('Assembly description')).toHaveValue('');
  await expect(dialog.getByLabel('Part type')).toHaveValue('CNC Plasma');
  await expect(dialog.getByText(/changes the item to Assembly/)).toBeVisible();
  await submit.click();
  await expect(dialog).toHaveCount(0);
  expect(commands).toEqual([
    {
      action: 'create_bom',
      new_part_number: supported,
      description: '',
      unit: 'ea',
      part_type: 'CNC Plasma',
      existing_source_fingerprint: digest,
    },
  ]);
});

test('A declined first BOM needs a new Part to Assembly decision before editing @unattended', async ({
  page,
}) => {
  const part = 'FAB-009';
  const { doc, saves } = await fixture(page, 3, undefined, (path, body) => {
    if (path.endsWith('/workspace')) {
      const { query } = JSON.parse(body) as WorkspaceQuery;
      if (query.action === 'part_detail' && query.part_number === part)
        return reply({
          action: query.action,
          part_number: part,
          current: {
            description: doc(part).description,
            unit: 'FT',
            part_kind: 'P',
            part_type: '',
          },
          source_fingerprint: 'd'.repeat(64),
          has_bom: false,
          has_bom_draft: false,
          draft: null,
        });
    }
    if (!path.endsWith('/command')) return;
    const { command } = JSON.parse(body) as WorkspaceCommand;
    if (command.action !== 'create_bom' || command.new_part_number !== part) return;
    const bom = doc(part);
    delete bom.declined_through;
    bom.draft = {
      revision: 3,
      revision_label: '0.3',
      source_fingerprint: bom.source_fingerprint,
      saved_at: '2026-12-09T14:00:00Z',
      actor_sid: context.actor_sid,
      header_comment: '',
      lines: [],
    };
    return reply({ action: command.action, status: 'preliminary', parents: [part], revision: 3 });
  });
  doc(part).declined_through = 2;
  await openEditor(page);
  await page.getByRole('combobox', { name: 'Show', exact: true }).selectOption('inventory');
  await catalog(page, part);
  const add = page.getByRole('textbox', { name: 'Add a component', exact: true });
  const notice = page.getByText(/review the change from Part to Assembly/);
  await expect(add).toBeDisabled({ timeout: 5000 });
  await expect(notice).toBeVisible();
  await page.getByRole('button', { name: 'Find BOMs', exact: true }).click();
  await page.getByRole('button', { name: 'New BOM', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'New BOM', exact: true });
  await dialog.getByRole('radio', { name: 'Existing inventory item' }).check();
  await dialog.getByLabel('Existing part number').fill(part);
  await expect(dialog.getByText(/changes the item to Assembly/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Create preliminary BOM' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(add).toBeEnabled({ timeout: 5000 });
  await expect(notice).toHaveCount(0);
  expect(doc(part).draft?.revision).toBe(3);
  expect(saves).toEqual([]);
});

export async function emptyBomExample(page: Page) {
  const commands: WorkspaceCommand['command'][] = [];
  const bom = await fixture(page, 3, undefined, (path, body) => {
    if (!path.endsWith('/command')) return;
    const { command } = JSON.parse(body) as WorkspaceCommand;
    commands.push(command);
    if (command.action !== 'create_bom') return;
    const saved = bom.doc(command.new_part_number);
    Object.assign(saved, {
      description: command.description,
      part_kind: 'A',
      part_category: command.part_type,
      unit: command.unit,
      draft: {
        revision: 1,
        revision_label: '0.1',
        source_fingerprint: saved.source_fingerprint,
        saved_at: '2026-12-09T14:00:00Z',
        actor_sid: context.actor_sid,
        header_comment: '',
        lines: [],
      },
    });
    return reply({
      action: command.action,
      parents: [command.new_part_number],
      status: 'preliminary',
      revision: 1,
    });
  });
  return commands;
}

test('New BOM creates an empty preliminary with a Settings part type and opens the editor @unattended', async ({
  page,
}) => {
  const commands = await emptyBomExample(page);
  await openEditor(page);
  await page.getByRole('button', { name: 'New BOM', exact: true }).click();
  const modal = page.getByRole('dialog', { name: 'New BOM', exact: true });
  await expect(modal.getByLabel('Stock unit')).toHaveValue('EA');
  await expect(modal.getByRole('button', { name: 'Create preliminary BOM' })).toBeDisabled();
  await modal.getByLabel('New assembly part number').fill('00019-B');
  await modal.getByLabel('Assembly description').fill('New plate assembly');
  await modal.getByLabel('Part type').selectOption('CNC Plasma');
  await modal.getByRole('button', { name: 'Create preliminary BOM' }).click();
  await expect(modal).toHaveCount(0);
  await expect(page.getByText('New plate assembly', { exact: true }).first()).toBeVisible();
  expect(commands).toEqual([
    {
      action: 'create_bom',
      new_part_number: '00019-B',
      description: 'New plate assembly',
      unit: 'EA',
      part_type: 'CNC Plasma',
    },
  ]);
});

test('Engineering Parts compares draft references and released units before creating a new number @unattended', async ({
  page,
}) => {
  const commands: WorkspaceCommand['command'][] = [];
  const digest = '1'.repeat(64);
  await fixture(page, 3, undefined, (path, body) => {
    if (path.endsWith('/workspace')) {
      const { query } = JSON.parse(body) as WorkspaceQuery;
      if (query.action === 'part_review')
        return reply({
          action: query.action,
          part_number: query.part_number,
          documents: {},
          reference_available: true,
          review: {
            digest,
            total_matches: 2,
            matches: [
              {
                part_number: 'SEAL-DRAFT',
                description: 'Seal ring',
                unit: 'PK',
                match: 'reference',
                status: 'preliminary',
              },
              {
                part_number: 'SEAL-OLD',
                description: 'Pump seal',
                unit: 'EA',
                match: 'description',
                status: 'released',
              },
            ],
            impacts: [],
            complete: false,
          },
        });
    }
    if (!path.endsWith('/command')) return;
    const { command } = JSON.parse(body) as WorkspaceCommand;
    commands.push(command);
    return reply({
      action: command.action,
      parents: ['SEAL-NEW'],
      status: 'preliminary',
      revision: 1,
      proposal_id: '66666666-6666-4666-8666-666666666666',
    });
  });
  await openEditor(page);
  await openServiceWorkflow(page, 'Parts');
  await page.getByRole('button', { name: 'New part', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'New part', exact: true });
  await expect(dialog.getByLabel('New part number')).toBeFocused();
  await dialog.getByLabel('New part number').fill('SEAL-NEW');
  await dialog.getByLabel('Description').fill('Pump seal');
  await dialog.getByLabel(/Supplier reference for matching/).fill('V-003');
  const matches = dialog.getByRole('list', { name: 'Matching parts' });
  await expect(matches).toContainText('SEAL-DRAFT · Seal ring · PK');
  await expect(matches).toContainText('SEAL-OLD · Pump seal · EA');
  const save = dialog.getByRole('button', { name: 'Save preliminary' });
  await expect(save).toBeDisabled();
  await expect(save).toHaveAccessibleDescription(/how this part differs/);
  await dialog.getByLabel(/Why is this a distinct part/).fill('Different material');
  await save.click();
  await expect(dialog).toHaveCount(0);
  expect(commands).toMatchObject([
    {
      action: 'save_part',
      part_number: 'SEAL-NEW',
      supplier_reference: 'V-003',
      decision: { digest, distinction: 'Different material' },
    },
  ]);
});

test('Engineering Parts confirms each exposed quantity in its original unit and can defer missing evidence @unattended', async ({
  page,
}) => {
  const commands: WorkspaceCommand['command'][] = [];
  const id = '66666666-6666-4666-8666-666666666666';
  const digest = '6'.repeat(64);
  await fixture(page, 3, undefined, (path, body) => {
    if (path.endsWith('/workspace')) {
      const { query } = JSON.parse(body) as WorkspaceQuery;
      if (query.action === 'part_detail')
        return reply({
          action: query.action,
          part_number: query.part_number,
          source_fingerprint: digest,
          current: { description: 'Seal', unit: 'EA', part_kind: 'P' },
          draft: null,
        });
      if (query.action === 'part_review') {
        const missing = query.fields.unit === 'CASE';
        return reply({
          action: query.action,
          part_number: query.part_number,
          documents: {},
          reference_available: false,
          review: {
            digest: missing ? '4'.repeat(64) : digest,
            total_matches: 0,
            matches: [],
            complete: false,
            impacts: [
              {
                id: 'a'.repeat(64),
                kind: 'balance',
                quantity: '24',
                unit: 'EA',
                label: 'Stores on hand',
                unresolved: '',
              },
              {
                id: 'b'.repeat(64),
                kind: 'supply',
                quantity: '3',
                unit: 'PK',
                label: 'Supply line 1',
                stock_quantity: '18',
                unresolved: missing ? 'Missing factor' : '',
              },
              {
                id: 'c'.repeat(64),
                kind: 'parent',
                quantity: '2',
                unit: 'EA',
                label: 'PUMP · position 2',
                unresolved: '',
              },
            ],
          },
        });
      }
    }
    if (!path.endsWith('/command')) return;
    const { command } = JSON.parse(body) as WorkspaceCommand;
    commands.push(command);
    return reply({
      action: command.action,
      parents: ['FAB-001'],
      status: command.action === 'save_part' ? 'preliminary' : 'submitted',
      revision: 1,
      proposal_id: id,
    });
  });
  await openEditor(page);
  await openServiceWorkflow(page, 'Parts');
  await page
    .getByRole('option', { name: /FAB-001/ })
    .first()
    .click();
  const dialog = page.getByRole('dialog', { name: 'FAB-001' });
  await dialog.getByLabel(/Reason for change/).fill('Correct the unit label');
  await dialog.getByLabel('Stock unit').fill('CASE');
  await expect(dialog.getByText(/Missing factor/)).toBeVisible();
  const submit = dialog.getByRole('button', { name: 'Submit for review' });
  await expect(submit).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Save preliminary' })).toBeEnabled();
  await dialog.getByLabel('Stock unit').fill('EACH');
  const impacts = dialog.getByRole('list', { name: 'Affected quantities' });
  await expect(impacts).toContainText('24 EA');
  await expect(impacts).toContainText('3 PK · 18 EA');
  await dialog
    .getByLabel(/How were the affected quantities checked/)
    .fill('EA and EACH label the same individual seal');
  await impacts.getByRole('checkbox', { name: /Stores/ }).check();
  await impacts.getByRole('checkbox', { name: /Supply/ }).check();
  await expect(submit).toBeDisabled();
  await impacts.getByRole('checkbox', { name: /PUMP/ }).check();
  await submit.click();
  await expect(dialog).toHaveCount(0);
  expect(commands).toMatchObject([
    {
      action: 'save_part',
      decision: { digest, confirmed: ['a', 'b', 'c'].map((s) => s.repeat(64)) },
    },
    { action: 'submit_part', proposal_id: id },
  ]);
});

test('Engineering Parts keeps long reviews keyboard accessible and rejects another submission receipt @unattended', async ({
  page,
}) => {
  const actions: string[] = [];
  const saved = '33333333-3333-4333-8333-333333333333';
  const other = '44444444-4444-4444-8444-444444444444';
  await fixture(page, 3, undefined, (path, body) => {
    if (path.endsWith('/workspace')) {
      const { query } = JSON.parse(body) as WorkspaceQuery;
      if (query.action === 'part_detail')
        return reply({
          action: query.action,
          part_number: 'FAB-001',
          source_fingerprint: 'a'.repeat(64),
          current: { description: 'Seal', unit: 'EA', part_kind: 'P' },
          draft: null,
        });
      if (query.action === 'part_review')
        return reply({
          action: query.action,
          part_number: 'FAB-001',
          documents: {},
          reference_available: false,
          review: {
            digest: 'd'.repeat(64),
            matches: [],
            total_matches: 0,
            complete: false,
            impacts: Array.from({ length: 6 }, (_, i) => ({
              id: String(i + 1).repeat(64),
              kind: 'parent',
              quantity: String(i + 1),
              unit: 'EA',
              label: 'PUMP position ' + (i + 1),
              unresolved: '',
            })),
          },
        });
    }
    if (!path.endsWith('/command')) return;
    const { command } = JSON.parse(body) as WorkspaceCommand;
    actions.push(command.action);
    return reply({
      action: command.action,
      parents: ['FAB-001'],
      revision: 1,
      status: command.action === 'save_part' ? 'preliminary' : 'submitted',
      proposal_id: command.action === 'save_part' ? saved : other,
    });
  });
  await openEditor(page);
  await openServiceWorkflow(page, 'Parts');
  await page
    .getByRole('option', { name: /FAB-001/ })
    .first()
    .click();
  const dialog = page.getByRole('dialog', { name: 'FAB-001' });
  await expect(dialog.getByLabel('Description')).toBeFocused();
  await dialog.getByLabel('Stock unit').fill('EACH');
  const only = dialog.getByRole('button', { name: 'Show remaining only' });
  await only.click();
  await expect(only).toHaveAttribute('aria-pressed', 'true');
  const amounts = dialog.getByRole('list', { name: 'Affected quantities' });
  const boxes = amounts.getByRole('checkbox');
  await boxes.first().focus();
  for (let i = 1; i <= 6; i++) {
    await expect(boxes.first()).toBeFocused();
    await expect(boxes.first()).toHaveAccessibleDescription(i + ' EA');
    await page.keyboard.press('Space');
    await expect(boxes).toHaveCount(6 - i);
  }
  const explanation = dialog.getByLabel(/How were the affected quantities checked/);
  await expect(explanation).toBeFocused();
  await explanation.fill('Each position counted separately.');
  await only.click();
  await expect(boxes).toHaveCount(6);
  await expect(amounts.getByRole('checkbox', { checked: true })).toHaveCount(6);
  await dialog.getByLabel(/Reason for change/).fill('Clarify the stock unit');
  await dialog.getByRole('button', { name: 'Submit for review' }).click();
  await expect(dialog.getByRole('alert')).toContainText('could not confirm');
  await expect(dialog).toBeVisible();
  expect(actions).toEqual(['save_part', 'submit_part']);
});

test('Engineering Parts reviews a moved master and new receipt without inheriting old confirmations @unattended', async ({
  page,
}) => {
  const commands: WorkspaceCommand['command'][] = [];
  const previous = '77777777-7777-4777-8777-777777777777';
  const updated = '88888888-8888-4888-8888-888888888888';
  const before = {
    description: 'Stop',
    unit: 'EA',
    part_kind: 'P' as const,
    part_type: 'CNC Plasma',
    location: 'A1',
  };
  const proposed = { ...before, location: 'C3', unit: 'EACH' };
  const current = { ...before, location: 'B2' };
  const evidence = (received: number) => ({
    digest: String(received).repeat(64),
    matches: [],
    total_matches: 0,
    complete: received === 2,
    impacts: [
      {
        id: 'a'.repeat(64),
        kind: 'balance' as const,
        quantity: String(22 + received),
        unit: 'EA',
        label: 'Stores on hand',
        unresolved: '',
      },
      {
        id: 'b'.repeat(64),
        kind: 'supply' as const,
        quantity: String(7 - received),
        unit: 'EA',
        label: 'Supply line 1',
        unresolved: '',
      },
    ],
  });
  const draft: PartEcn = {
    mode: 'edit',
    part_number: 'FAB-001',
    status: 'preliminary',
    source_part_number: 'FAB-001',
    source_fingerprint: 'a'.repeat(64),
    before,
    proposed,
    actor_name: 'Design office',
    saved_at: '2026-12-01T09:00:00Z',
    revision: 4,
    proposal_id: previous,
    reason: 'Correct the unit',
    review: {
      ...evidence(2),
      confirmed: ['a'.repeat(64), 'b'.repeat(64)],
      resolution: 'Reviewed the original stock.',
    },
  };
  let received = 3;
  await fixture(page, 3, undefined, (path, body) => {
    if (path.endsWith('/workspace')) {
      const { query } = JSON.parse(body) as WorkspaceQuery;
      if (query.action === 'part_detail')
        return reply({
          action: query.action,
          part_number: 'FAB-001',
          current,
          source_fingerprint: 'b'.repeat(64),
          draft,
        });
      if (query.action === 'part_review')
        return reply({
          action: query.action,
          part_number: 'FAB-001',
          documents: {},
          reference_available: false,
          review: evidence(received),
        });
    }
    if (!path.endsWith('/command')) return;
    const { command } = JSON.parse(body) as WorkspaceCommand;
    commands.push(command);
    return reply({
      action: command.action,
      parents: ['FAB-001'],
      revision: 5,
      proposal_id: updated,
      status: command.action === 'save_part' ? 'preliminary' : 'submitted',
    });
  });
  await openEditor(page);
  await openServiceWorkflow(page, 'Parts');
  await page
    .getByRole('option', { name: /FAB-001/ })
    .first()
    .click();
  const dialog = page.getByRole('dialog', { name: 'FAB-001' });
  const master = dialog.getByRole('region', { name: 'Master comparison' });
  const submit = dialog.getByRole('button', { name: 'Submit for review' });
  const save = dialog.getByRole('button', { name: 'Save preliminary' });
  await expect(master.getByRole('row', { name: /Location A1 C3 B2/ })).toBeVisible();
  await expect(master).toContainText('Both records changed Location');
  await expect(dialog.getByLabel('Location', { exact: true })).toBeDisabled();
  await expect(submit).toBeDisabled();
  await expect(save).toBeDisabled();
  await master.getByText('Original review and quantities').click();
  await expect(master).toContainText('Reviewed the original stock.');
  await master.getByText('Original review and quantities').click();
  await master.getByRole('button', { name: 'Review current master' }).click();
  await expect(dialog.getByLabel('Location', { exact: true })).toHaveValue('B2');
  await expect(dialog.getByLabel('Stock unit', { exact: true })).toHaveValue('EACH');
  const exposure = dialog.getByRole('list', { name: 'Affected quantities' });
  await expect(exposure).toContainText('25 EA');
  await expect(exposure).toContainText('4 EA');
  await expect(exposure.getByRole('checkbox', { name: /Stores/ })).not.toBeChecked();
  await expect(save).toBeEnabled();
  await exposure.getByRole('checkbox', { name: /Stores/ }).check();
  received = 4;
  await dialog.getByRole('button', { name: 'Refresh comparison' }).click();
  await expect(exposure).toContainText('26 EA');
  await expect(exposure).toContainText('3 EA');
  await expect(exposure.getByRole('checkbox', { name: /Stores/ })).not.toBeChecked();
  await expect(submit).toBeDisabled();
  await exposure.getByRole('checkbox', { name: /Stores/ }).check();
  await exposure.getByRole('checkbox', { name: /Supply/ }).check();
  await dialog
    .getByLabel(/How were the affected quantities checked/)
    .fill('Verified the new receipt and stock in eaches.');
  await submit.click();
  await expect(dialog).toHaveCount(0);
  expect(commands).toMatchObject([
    {
      action: 'save_part',
      expected_revision: 4,
      rebase_from: previous,
      source_fingerprint: 'b'.repeat(64),
      fields: { ...current, unit: 'EACH' },
      decision: { digest: '4'.repeat(64), confirmed: ['a'.repeat(64), 'b'.repeat(64)] },
    },
    { action: 'submit_part', expected_revision: 5, proposal_id: updated },
  ]);
});

export async function partExample(page: Page) {
  const commands: WorkspaceCommand['command'][] = [];
  let record: PartEcn | undefined;
  const current = {
    part_kind: 'P' as const,
    part_type: 'CNC Plasma',
    description: 'Fixture bracket',
    location: 'A1',
    unit: 'EA',
  };
  const digest = 'b'.repeat(64);
  const id = '66666666-6666-4666-8666-666666666666';
  await fixture(page, 3, undefined, (path, body) => {
    if (path.endsWith('/workspace')) {
      const { query } = JSON.parse(body) as WorkspaceQuery;
      if (query.action === 'part_detail')
        return reply({
          action: query.action,
          part_number: query.part_number,
          current: query.part_number === 'FAB-001' ? current : null,
          source_fingerprint: digest,
          draft: record?.part_number === query.part_number ? record : null,
        });
      if (query.action === 'part_ecns')
        return reply({ action: query.action, total: record ? 1 : 0, rows: record ? [record] : [] });
    }
    if (!path.endsWith('/command')) return;
    const { command } = JSON.parse(body) as WorkspaceCommand;
    commands.push(command);
    if (command.action === 'save_part')
      record = {
        part_number: command.part_number,
        mode: command.mode,
        source_part_number: command.source_part_number,
        source_fingerprint: digest,
        revision: 1,
        status: 'preliminary',
        proposal_id: id,
        before: null,
        proposed: command.fields,
        reason: '',
        actor_name: 'Shop designer',
        saved_at: '2026-12-09T14:00:00Z',
      };
    if (command.action === 'submit_part' && record)
      record = { ...record, status: 'submitted', reason: command.reason };
    if (record)
      return reply({
        action: command.action,
        parents: [record.part_number],
        status: record.status,
        revision: record.revision,
        proposal_id: record.proposal_id,
      });
  });
  return { commands, current, digest, id };
}

test('Engineering Parts duplicates an inventory item, reopens a preliminary and submits its exact revision @unattended', async ({
  page,
}) => {
  const { commands, current, digest, id } = await partExample(page);
  await openEditor(page);
  await openServiceWorkflow(page, 'Parts');
  await page.getByRole('searchbox', { name: 'Search inventory' }).fill('FAB-001');
  await page
    .getByRole('option', { name: /FAB-001/ })
    .first()
    .click();
  const original = page.getByRole('dialog', { name: 'FAB-001' });
  await expect(original.getByLabel('Stock unit')).toBeEnabled();
  await expect(original.getByLabel('pc/MRP class')).toBeEnabled();
  await original.getByRole('button', { name: 'Duplicate part' }).click();
  const copy = page.getByRole('dialog', { name: 'Duplicate part' });
  await expect(copy.getByLabel('New part number')).toBeFocused();
  await copy.getByLabel('New part number').fill('00060-ES');
  await expect(copy.getByLabel('Location')).toHaveValue('A1');
  await expect(copy.getByLabel('Part type')).toHaveValue('CNC Plasma');
  await copy.getByLabel('Description').fill('Spanish fixture');
  await copy.getByRole('button', { name: 'Save preliminary' }).click();
  await expect(copy).toHaveCount(0);
  await page.getByRole('button', { name: 'Preliminary parts', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Find preliminary parts' }).fill('00060');
  await page.getByRole('cell').getByRole('button', { name: '00060-ES' }).click();
  const draft = page.getByRole('dialog', { name: '00060-ES' });
  await expect(draft.getByRole('button', { name: 'Save preliminary' })).toBeDisabled();
  await expect(draft.getByLabel('Reason for change', { exact: false })).toHaveValue(
    'New part needed',
  );
  await expect(draft.getByRole('button', { name: 'Submit for review' })).toBeEnabled();
  await draft.getByLabel('Reason for change', { exact: false }).fill('Add Spanish variant');
  await draft.getByRole('button', { name: 'Submit for review' }).click();
  await expect(draft).toHaveCount(0);
  expect(commands).toEqual([
    {
      action: 'save_part',
      part_number: '00060-ES',
      mode: 'duplicate',
      source_part_number: 'FAB-001',
      source_fingerprint: digest,
      expected_revision: 0,
      fields: { ...current, description: 'Spanish fixture' },
    },
    {
      action: 'submit_part',
      part_number: '00060-ES',
      proposal_id: id,
      expected_revision: 1,
      reason: 'Add Spanish variant',
    },
  ]);
});

test('Engineering Parts creates with defaults and binds an official edit to its latest verified revision @unattended', async ({
  page,
}) => {
  const commands: WorkspaceCommand['command'][] = [];
  const current = {
    part_kind: 'A' as const,
    part_type: 'FAB',
    description: 'Existing weldment',
    unit: 'ea',
    location: 'B4',
  };
  const digest = 'c'.repeat(64);
  const id = '22222222-2222-4222-8222-222222222222';
  await fixture(page, 3, undefined, (path, body) => {
    if (path.endsWith('/workspace')) {
      const { query } = JSON.parse(body) as WorkspaceQuery;
      if (query.action === 'part_detail')
        return reply({
          action: query.action,
          part_number: query.part_number,
          current,
          source_fingerprint: digest,
          draft: {
            part_number: query.part_number,
            mode: 'edit',
            source_fingerprint: digest,
            revision: 7,
            status: 'verified',
            proposal_id: '11111111-1111-4111-8111-111111111111',
            before: current,
            proposed: current,
            reason: 'Previous release',
            actor_name: 'Shop designer',
            saved_at: '2026-12-09T14:00:00Z',
          },
        });
    }
    if (!path.endsWith('/command')) return;
    const { command } = JSON.parse(body) as WorkspaceCommand;
    commands.push(command);
    if (command.action === 'save_part')
      return reply({
        action: command.action,
        status: 'preliminary',
        revision: (command.expected_revision ?? 0) + 1,
        proposal_id: id,
        parents: [command.part_number],
      });
    if (command.action === 'submit_part')
      return reply({
        action: command.action,
        status: 'submitted',
        revision: command.expected_revision,
        proposal_id: id,
        parents: [command.part_number],
      });
  });
  await openEditor(page);
  await openServiceWorkflow(page, 'Parts');
  await page.getByRole('button', { name: 'New part', exact: true }).click();
  const fresh = page.getByRole('dialog', { name: 'New part', exact: true });
  await fresh.getByLabel('New part number').fill('04500');
  await fresh.getByLabel('Description').fill('Spare collar');
  const creationReason = fresh.getByLabel('Reason for change', { exact: false });
  await expect(creationReason).toHaveValue('New part needed');
  await creationReason.fill('  ');
  await fresh.getByRole('button', { name: 'Submit for review' }).click();
  await expect(fresh).toHaveCount(0);
  await openServiceWorkflow(page, 'Parts');
  await page
    .getByRole('option', { name: /FAB-001/ })
    .first()
    .click();
  const existing = page.getByRole('dialog', { name: 'FAB-001' });
  await expect(existing.getByRole('button', { name: 'Save preliminary' })).toBeDisabled();
  await existing.getByLabel('Location').fill('B5');
  await existing.getByLabel('Stock unit').fill('ft');
  await existing.getByLabel('pc/MRP class').selectOption('P');
  await expect(existing.getByRole('button', { name: 'Submit for review' })).toBeDisabled();
  await existing.getByLabel('Reason for change', { exact: false }).fill('Change the stock unit');
  await expect(existing.getByRole('button', { name: 'Submit for review' })).toBeEnabled();
  await existing.getByRole('button', { name: 'Save preliminary' }).click();
  await expect(existing).toHaveCount(0);
  expect(commands).toEqual([
    {
      action: 'save_part',
      part_number: '04500',
      mode: 'create',
      expected_revision: 0,
      fields: {
        description: 'Spare collar',
        part_kind: 'P',
        part_type: '',
        unit: 'EA',
        location: '',
      },
    },
    {
      action: 'submit_part',
      part_number: '04500',
      expected_revision: 1,
      proposal_id: id,
      reason: 'New part needed',
    },
    {
      action: 'save_part',
      part_number: 'FAB-001',
      mode: 'edit',
      source_part_number: 'FAB-001',
      source_fingerprint: digest,
      expected_revision: 7,
      fields: { ...current, location: 'B5', unit: 'FT', part_kind: 'P' },
    },
  ]);
});
