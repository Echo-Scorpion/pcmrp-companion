import { expect, test, type Page } from '@playwright/test';
import { catalog, fixture, openEditor, pick } from './engineeringBomCases';
import { openServiceWorkflow } from './serviceNavigation';
import type {
  CopyDelivery,
  CopyDetail,
  CopySource,
  SaveCopy,
  SavedCopy,
  WorkspaceQuery,
  WorkspaceCommand,
  EngineeringBomDisplayLine,
} from '../../src/service/generated/types.gen';

const proposalId = 'eeeeeeee-7777-4777-8777-777777777777';
const submissionId = 'eeeeeeee-8888-4888-8888-888888888888';
const serial = 'UJI99000001';
const id = (position: number) => 's-' + String(position).repeat(64);
const at = '2026-12-01T14:00:00Z';
const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const reply = (result: unknown) => ({
  status: 200,
  data: { contract: 'companion-v1', context, result },
});
const occurrence = (
  position: number,
  part: string,
  description: string,
): EngineeringBomDisplayLine => ({
  part_number: part,
  description,
  unit: 'EA',
  line_id: id(position),
  item_number: '4',
  quantity: position === 3 ? -2.25 : 1,
  reference: position === 3 ? 'Read both labels' : '',
  part_kind: part === 'SUB' ? 'A' : 'P',
  effective_from: position === 2 ? '2099-01-01' : null,
  effective_to: null,
  has_children: part === 'SUB',
});
const source: CopySource = {
  action: 'copy_source',
  source_fingerprint: 'a'.repeat(64),
  serial_eligible: true,
  occurrence_count: 6,
  assemblies: [
    {
      part_number: serial,
      description: 'Platform assembly',
      part_type: 'Assembly',
      revision: 'R4',
      unit: 'EA',
      model: 'M9',
      lines: [occurrence(1, 'SUB', 'Control panel'), occurrence(2, 'SUB', 'Control panel')],
      parents: [],
      comments: [],
    },
    {
      part_number: 'SUB',
      description: 'Control panel',
      part_type: 'FAB',
      revision: 'B',
      unit: 'EA',
      model: 'M9',
      lines: [occurrence(3, 'LABEL', 'English label'), occurrence(4, 'LABEL', 'English label')],
      parents: [serial, 'UJI99000002'],
      comments: ['Check instructions', ...Array<string>(18).fill(''), 'Last comment'],
    },
  ],
};

function savedCopy(request: SaveCopy): SavedCopy {
  const [parent, sub] = request.branches;
  const [root, child] = source.assemblies;
  return {
    mode: request.mode,
    serial_number: request.serial_number ?? null,
    source,
    serial_link: null,
    source_part_number: serial,
    source_revision: 'R4',
    description: parent.description,
    branch_count: 2,
    root_part_number: parent.new_part_number,
    saved_at: at,
    saved_by: 'Designer',
    revision: 1,
    content_hash: 'c'.repeat(64),
    status: 'preliminary',
    proposal_id: proposalId,
    changes: request.changes,
    branches: [
      {
        ...sub,
        source_part_number: 'SUB',
        unit: 'EA',
        lines: [
          { ...child.lines[0], part_number: 'FAB-008', description: 'Spanish label' },
          child.lines[1],
        ],
      },
      {
        ...parent,
        source_part_number: serial,
        unit: 'EA',
        lines: [
          root.lines[0],
          { ...root.lines[1], part_number: sub.new_part_number, description: sub.description },
        ],
      },
    ],
  };
}

function copyQueue(
  saved: SavedCopy,
  query: Extract<WorkspaceQuery['query'], { action: 'ecn_queue' }>,
) {
  const visible = saved.status === 'submitted' || query.kind === 'copy' || !!saved.delivery;
  const status = saved.delivery?.status === 'verified' ? 'verified' : saved.status;
  const rows =
    visible && query.stage === status
      ? [
          {
            ...saved,
            kind: 'copy',
            status,
            verified_at: status === 'verified' ? saved.delivery?.recorded_at : null,
            part_number: saved.root_part_number,
            copy_submission_id: saved.submission_id,
            revision_label: '1',
            serial_scope: saved.serial_number ?? '',
          },
        ]
      : [];
  return reply({
    action: query.action,
    total: rows.length,
    rows,
    submitted_count: +(status === 'submitted'),
    approved_count: +(visible && status === 'approved'),
    verified_count: +(status === 'verified'),
  });
}

export async function assemblyCopyExample(
  page: Page,
  mode: 'serial' | 'design',
  loseFirstReply = false,
) {
  let saved: SavedCopy | undefined;
  let submitted: SaveCopy | undefined;
  const keys: string[] = [];
  const actions: string[] = [];
  await fixture(page, 3, undefined, (path, body, key) => {
    if (path.endsWith('/workspace')) {
      const { query } = JSON.parse(body) as WorkspaceQuery;
      if (query.action === 'copy_source') return reply(source);
      if (query.action === 'assembly_copies')
        return reply({ action: query.action, total: +!!saved, rows: saved ? [saved] : [] });
      if (query.action === 'part_detail')
        return reply({
          ...query,
          source_fingerprint: 'd'.repeat(64),
          current: {
            description: 'Spanish label',
            part_kind: 'P',
            part_type: 'Purchased',
            unit: 'EA',
            location: '',
          },
        });
      if (query.action === 'copy_detail')
        return reply({
          action: query.action,
          proposal: saved,
          source_changed: false,
          conflicts: [],
        });
      if (query.action === 'ecn_queue' && saved) return copyQueue(saved, query);
    }
    if (path.endsWith('/command')) {
      const { command } = JSON.parse(body) as WorkspaceCommand;
      actions.push(command.action);
      if (command.action === 'save_copy') {
        submitted = command;
        saved = savedCopy(command);
        keys.push(key);
        if (loseFirstReply && keys.length === 1)
          return { status: 503, data: { error: 'unavailable' } };
      } else if (command.action === 'submit_copy' && saved) {
        saved = {
          ...saved,
          status: 'submitted',
          reason: command.reason,
          submission_id: submissionId,
          submitted_at: at,
          submitted_by: 'Designer',
        };
      } else if (
        command.action === 'approve_copy' &&
        saved &&
        command.submission_id === submissionId &&
        command.content_hash === saved.content_hash
      ) {
        saved = {
          ...saved,
          status: 'approved',
          serial_link:
            mode === 'serial' ? { serial_number: serial, root_part_number: 'COPY-ROOT' } : null,
        };
      } else return { status: 409, data: { error: 'stale_bom' } };
      return reply({
        action: command.action,
        parents: ['COPY-SUB', 'COPY-ROOT'],
        proposal_id: proposalId,
        status: saved.status,
        revision: 1,
      });
    }
  });
  return {
    serial,
    keys,
    actions,
    get saved() {
      return saved;
    },
    get submitted() {
      return submitted;
    },
  };
}

for (const mode of ['serial', 'design'] as const) {
  test(`Assembly copy keeps repeated paths, reopens and reviews one ${mode} ECN @unattended`, async ({
    page,
  }) => {
    const example = await assemblyCopyExample(page, mode, true);
    const { keys, actions } = example;
    await openEditor(page);
    await page.getByRole('button', { name: 'Copy assembly', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Copy assembly' });
    await pick(page, 'Source assembly or serial', serial);
    await expect(dialog.getByText('M9', { exact: true })).toBeVisible();
    if (mode === 'serial') await dialog.getByRole('radio', { name: 'Only ' + serial }).check();
    await dialog.getByRole('searchbox', { name: 'Find a component' }).fill('LABEL');
    await expect(dialog.getByRole('button', { name: /Edit position/ })).toHaveCount(4);
    await dialog.getByRole('button', { name: 'Edit position 2.1 LABEL' }).click();
    await expect(dialog.getByText(/UJI99000002/).first()).toBeVisible();
    await pick(page, 'Replacement part', 'FAB-008');
    await expect(dialog.getByText('Spanish label', { exact: true }).first()).toBeVisible();
    await expect(dialog.getByText(/2 new BOMs.*3 shared parts.*5 placements/)).toBeVisible();
    await dialog.getByRole('button', { name: 'Number assemblies', exact: true }).click();
    await dialog.getByRole('textbox', { name: 'New root number' }).fill('COPY-ROOT');
    await dialog.getByRole('textbox', { name: 'New number for SUB at 2' }).fill('COPY-SUB');
    await dialog
      .getByRole('textbox', { name: 'Description for SUB at 2' })
      .fill('Panel with Spanish label');
    await dialog.getByRole('button', { name: 'Review copy', exact: true }).click();
    const scope = dialog.getByRole('region', { name: 'Copy plan' });
    await expect(scope.getByText('COPY-ROOT › COPY-SUB › FAB-008')).toBeVisible();
    await expect(scope.getByText(/3 placements still use the original/)).toBeVisible();
    await scope.getByText(/3 placements still use the original/).click();
    await expect(scope.getByText(/1\.1 · COPY-ROOT › SUB › LABEL/)).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('copy-impact.png') });
    await scope.getByText(/3 placements still use the original/).click();
    await expect(dialog.getByText(/Read both labels/).first()).toBeVisible();
    await dialog
      .getByText(/1 unchanged line/)
      .first()
      .click();
    await expect(dialog.getByText('Position 1 · Item 4', { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: 'Save draft', exact: true }).click();
    await expect(dialog.getByRole('alert')).toContainText('could not confirm');
    await dialog.getByRole('button', { name: 'Save draft', exact: true }).click();
    await expect(dialog.getByRole('button', { name: 'Submit one ECN' })).toBeVisible();
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    const { submitted } = example;
    expect(submitted?.mode).toBe(mode);
    expect(submitted?.serial_number).toBe(mode === 'serial' ? serial : null);
    expect(submitted?.branches.map((b) => b.occurrence_path)).toEqual([[], [id(2)]]);
    expect(submitted?.changes).toEqual([
      {
        occurrence_path: [id(2), id(3)],
        replacement: 'FAB-008',
        replacement_fingerprint: 'd'.repeat(64),
      },
    ]);
    await dialog.getByRole('button', { name: 'Close assembly copy' }).click();
    await page.getByRole('button', { name: 'Copy assembly', exact: true }).click();
    await dialog.getByRole('button', { name: /Open copy COPY-ROOT/ }).click();
    await expect(
      dialog.getByText('Panel with Spanish label', { exact: true }).first(),
    ).toBeVisible();
    await dialog
      .getByRole('textbox', { name: 'Reason for this copy' })
      .fill('Translate selected label');
    await dialog.getByRole('button', { name: 'Submit one ECN' }).click();
    await expect(dialog.getByText(/Submitted for review/).first()).toBeVisible();
    await dialog.getByRole('button', { name: 'Close assembly copy' }).click();
    await openServiceWorkflow(page, 'ECNs');
    const review = page.getByRole('article', { name: 'Selected proposal' });
    await expect(review.getByText('COPY-ROOT › COPY-SUB › FAB-008')).toBeVisible();
    await expect(
      review.getByText('Panel with Spanish label', { exact: true }).first(),
    ).toBeVisible();
    await expect(review.getByRole('button', { name: /Release to pc/ })).toHaveCount(0);
    await review.getByRole('textbox', { name: 'Review note' }).fill('Checked all placements');
    await review.getByRole('button', { name: 'Approve copy' }).click();
    await expect(page.getByText(/COPY-ROOT approved in Companion/).first()).toBeVisible();
    await expect(page.getByRole('button', { name: /^Awaiting pc\/MRP 0$/ })).toBeVisible();
    await page.getByRole('combobox', { name: 'ECN record type' }).selectOption('copy');
    await page.getByRole('button', { name: 'Approved in Companion 1' }).click();
    await expect(review.getByText('Approved in Companion', { exact: true })).toBeVisible();
    await expect(review.getByRole('button', { name: /Release to pc|Approve copy/ })).toHaveCount(0);
    expect(actions).toEqual(['save_copy', 'save_copy', 'submit_copy', 'approve_copy']);
    expect(example.saved?.serial_link?.serial_number ?? null).toBe(
      mode === 'serial' ? serial : null,
    );
  });
}

test('Assembly copy requires an explicit existing match and confirmed units on a smaller display @unattended', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 700 });
  const choices: string[] = [];
  const edits: SaveCopy[] = [];
  let resolveChoice!: () => void;
  const waitForInventory = new Promise<void>((resolve) => {
    resolveChoice = resolve;
  });
  const single: CopySource = {
    ...source,
    serial_eligible: false,
    occurrence_count: 1,
    assemblies: [
      {
        ...source.assemblies[0],
        part_number: 'FAB-001',
        comments: null,
        lines: [occurrence(3, 'LABEL', 'English label')],
      },
    ],
  };
  await fixture(page, 3, undefined, async (path, body) => {
    if (path.endsWith('/workspace')) {
      const { query } = JSON.parse(body) as WorkspaceQuery;
      if (query.action === 'copy_source' && query.source_part_number === 'FAB-001')
        return reply(single);
      if (query.action === 'copy_numbers')
        return reply({ action: query.action, conflicts: ['NEW-X'] });
      if (query.action === 'part_detail') {
        expect(query.for_copy).toBe(true);
        choices.push(query.part_number);
        await waitForInventory;
        return reply({
          ...query,
          source_fingerprint: 'd'.repeat(64),
          current: {
            description: 'Spanish roll',
            part_kind: 'P',
            part_type: 'Purchased',
            unit: 'FT',
            location: '',
          },
        });
      }
    }
    if (path.endsWith('/command')) {
      const { command } = JSON.parse(body) as WorkspaceCommand;
      if (command.action === 'save_copy') edits.push(command);
      return { status: 409, data: { error: 'bom_number_exists' } };
    }
  });
  await openEditor(page);
  await catalog(page, 'FAB-001');
  // The catalog has a Copy assembly button too. Wait for this source to open.
  await expect(page.getByRole('heading', { name: /Find FAB-001 in Inventory/ })).toBeVisible();
  await page.getByRole('button', { name: 'Copy assembly', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Copy assembly' });
  await expect(dialog.getByText('M9', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('radio', { name: /^Only/ })).toHaveCount(0);
  await pick(page, 'Replacement part', 'MISSING-LABEL');
  const search = page.getByRole('dialog', { name: 'Search inventory' });
  await expect(search.getByText('No matching parts.')).toBeVisible();
  await search.getByRole('searchbox', { name: 'Part number or description' }).fill('FAB-00');
  await expect(search.getByRole('option', { name: /FAB-001/ })).toBeVisible();
  await expect(search.getByRole('option', { name: /FAB-002/ })).toBeVisible();
  expect(choices).toEqual([]);
  await search.getByRole('option', { name: /FAB-009/ }).click();
  try {
    await expect(dialog.getByText('Checking part…')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Number assemblies' })).toBeDisabled();
  } finally {
    resolveChoice();
  }
  await expect(dialog.getByText('Spanish roll', { exact: true })).toBeVisible();
  expect(choices).toEqual(['FAB-009']);
  const usage = dialog.getByRole('textbox', { name: /Usage per FAB-001/ });
  await expect(usage).toHaveValue('');
  await expect(usage).toBeFocused();
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expect(dialog.getByText(/Stock unit changed/)).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Number assemblies' })).toBeDisabled();
  await usage.fill('2.125');
  await dialog.getByRole('textbox', { name: 'Component reference' }).fill('New label');
  await dialog.getByRole('button', { name: 'Number assemblies' }).click();
  await dialog.getByRole('textbox', { name: 'New root number' }).fill('NEW-X');
  await dialog
    .getByRole('textbox', { name: 'Root description' })
    .fill('Revision for Spanish decals');
  await dialog.getByRole('combobox', { name: 'Part type' }).selectOption('FAB');
  await dialog.getByRole('button', { name: 'Review copy', exact: true }).click();
  await expect(dialog.getByText(/BOM comments were unavailable in this capture/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Save draft' }).click();
  await expect(dialog.getByRole('alert')).toContainText('already in use');
  expect(edits[0].branches[0]).toMatchObject({
    description: 'Revision for Spanish decals',
    part_type: 'FAB',
  });
  expect(edits[0].changes[0]).toMatchObject({
    replacement: 'FAB-009',
    reference: 'New label',
    quantity: 2.125,
    unit_confirmation: { from_unit: 'EA', to_unit: 'FT', quantity: 2.125 },
  });
  expect(edits[0].serial_number).toBeNull();
  const newNumber = dialog.getByRole('textbox', { name: 'New root number' });
  await expect(newNumber).toHaveValue('NEW-X');
  await expect(newNumber).toHaveAttribute('aria-invalid', 'true');
  await expect(newNumber).toBeFocused();
  await expect(newNumber).toHaveAccessibleDescription(/in use/i);
  await newNumber.fill('NEW-Y');
  await expect(newNumber).toHaveAttribute('aria-invalid', 'false');
  await expect(dialog.getByRole('button', { name: 'Save draft' })).toBeEnabled();
  await dialog.getByRole('button', { name: 'Close assembly copy' }).click();
  await dialog.getByRole('button', { name: 'Keep editing' }).click();
  await expect(dialog.getByRole('textbox', { name: 'Root description' })).toHaveValue(
    'Revision for Spanish decals',
  );
  await dialog.getByRole('button', { name: 'Close assembly copy' }).click();
  await dialog.getByRole('button', { name: 'Discard unsaved edits' }).click();
  await expect(dialog).toHaveCount(0);
  const first = page.getByRole('textbox', { name: 'Quantity for FAB-002 (line 1)', exact: true });
  await first.fill('8');
  await expect(page.getByRole('button', { name: 'Copy assembly', exact: true })).toBeDisabled();
});

export { reply as copyFixtureReply };

test('Assembly copy can start with no lines and select one repeated position without a save @unattended', async ({
  page,
}) => {
  const { doc, saves } = await fixture(page);
  const originals = structuredClone(doc('FAB-001').source_lines);
  await openEditor(page);
  await page.getByRole('combobox', { name: 'Show', exact: true }).selectOption('inventory');
  await catalog(page, 'FAB-007');
  await page.getByRole('button', { name: 'Copy from BOM', exact: true }).click();
  await pick(page, 'Copy component lines from', 'FAB-001');
  const picker = page.getByRole('group', { name: 'Copy component lines' });
  await picker.getByRole('button', { name: 'Choose individual lines' }).click();
  const all = picker.getByRole('button', { name: 'Select all lines' });
  const clear = picker.getByRole('button', { name: 'Clear selection' });
  await expect(all).toBeDisabled();
  await clear.click();
  await expect(picker.getByText(/Select at least one line/)).toBeVisible();
  await expect(picker.getByRole('button', { name: 'Copy lines to draft' })).toHaveCount(0);
  await expect(clear).toBeDisabled();
  await all.click();
  await expect(picker.getByRole('checkbox', { checked: true })).toHaveCount(3);
  await clear.click();
  await picker.getByRole('checkbox', { name: /3\. FAB-003/ }).check();
  await expect(picker.getByText('1 shared part in 1 placement', { exact: true })).toBeVisible();
  await picker.getByRole('button', { name: 'Copy lines to draft', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Remove FAB-003 (line 1)', exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: /Remove FAB-003 \(line / })).toHaveCount(1);
  expect(doc('FAB-001').source_lines).toEqual(originals);
  expect(saves).toHaveLength(0);
});

export function markedDuplicateSource(): CopySource {
  const captured = structuredClone(source);
  captured.serial_eligible = false;
  captured.assemblies[0].part_number = 'FAB-001';
  captured.assemblies[0].revision = 'A';
  return captured;
}

test('Assembly copy carries a marked duplicate position and manual root into the captured family @unattended', async ({
  page,
}) => {
  const captured = markedDuplicateSource();
  const commands: string[] = [];
  const { doc } = await fixture(page, 3, undefined, (path, body) => {
    if (path.endsWith('/workspace') && JSON.parse(body).query.action === 'copy_source')
      return reply(captured);
    if (path.endsWith('/command')) commands.push(JSON.parse(body).command.action);
  });
  doc('FAB-001').source_lines = captured.assemblies[0].lines;
  await openEditor(page);
  await page.getByRole('button', { name: 'Duplicate BOM FAB-001', exact: true }).click();
  const duplicate = page.getByRole('dialog', { name: 'Duplicate BOM', exact: true });
  const number = duplicate.getByLabel('New assembly part number');
  await expect(number).toBeFocused();
  for (const existing of ['fab-001', ' sub ']) {
    await number.fill(existing);
    await expect(number).toHaveAccessibleDescription(/already in this design/i);
    await expect(duplicate.getByRole('button', { name: 'Create duplicate' })).toBeDisabled();
  }
  await number.fill('new-frame');
  await duplicate.getByLabel('Assembly description').fill('Right panel variant');
  await duplicate.getByText('1 shared part in 2 placements').click();
  await duplicate.getByRole('button', { name: 'Separate SUB at position 2' }).click();
  await expect(duplicate.getByRole('button', { name: 'Create duplicate' })).toBeDisabled();
  await duplicate.getByRole('button', { name: 'Continue in Copy assembly' }).click();
  const editor = page.getByRole('dialog', { name: 'Copy assembly' });
  const search = editor.getByRole('searchbox', { name: 'Find a component' });
  await expect(search).toBeFocused();
  await expect(editor.getByRole('button', { name: 'Edit position 2.1 LABEL' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(
    editor.getByRole('button', { name: 'Number assemblies', exact: true }),
  ).toBeDisabled();
  await editor.getByRole('textbox', { name: 'Component reference' }).fill('Right hand panel only');
  await editor.getByRole('button', { name: 'Edited (1)' }).click();
  await search.fill('no matching positions');
  await editor.getByRole('button', { name: 'Show all positions' }).click();
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('');
  await expect(editor.getByRole('button', { name: /Edit position/ })).toHaveCount(6);
  await search.fill('right hand');
  const changed = editor.getByRole('button', { name: 'Edit position 2.1 LABEL' });
  await expect(changed).toHaveAccessibleDescription(/Right hand panel only/);
  await expect(editor.getByRole('button', { name: /Edit position/ })).toHaveCount(1);
  await expect(editor.getByRole('textbox', { name: 'Component reference' })).toHaveValue(
    'Right hand panel only',
  );
  await editor.getByRole('button', { name: 'Number assemblies', exact: true }).click();
  await expect(editor.getByLabel('New root number')).toHaveValue('NEW-FRAME');
  await expect(editor.getByLabel('Root description')).toHaveValue('Right panel variant');
  const branch = editor.getByLabel('New number for SUB at 2');
  await expect(branch).toBeVisible();
  await expect(branch).toBeFocused();
  await branch.fill('NEW-FRAME');
  await expect(branch).toHaveAccessibleDescription(/already in this design/i);
  await expect(editor.getByRole('button', { name: 'Review copy', exact: true })).toBeDisabled();
  await branch.fill('NEW-RIGHT');
  const description = editor.getByLabel('Description for SUB at 2');
  await description.fill('Right ☃');
  await expect(description).toHaveAccessibleDescription(/unsupported characters/i);
  await expect(editor.getByRole('button', { name: 'Review copy', exact: true })).toBeDisabled();
  await description.fill('Right panel');
  await expect(editor.getByRole('button', { name: 'Review copy', exact: true })).toBeEnabled();
  await expect(editor.getByLabel('New number for SUB at 1')).toHaveCount(0);
  expect(commands).toEqual([]);
});

function submittedCopy(mode: SavedCopy['mode'] = 'design'): SavedCopy {
  return {
    ...savedCopy({
      action: 'save_copy',
      mode,
      source_part_number: serial,
      source_fingerprint: source.source_fingerprint,
      serial_number: mode === 'serial' ? serial : null,
      expected_revision: 0,
      branches: [
        {
          occurrence_path: [],
          new_part_number: 'COPY-ROOT',
          description: 'Spanish assembly',
          part_type: 'FAB',
        },
        { occurrence_path: [id(2)], new_part_number: 'COPY-SUB', description: 'New panel' },
      ],
      changes: [
        {
          occurrence_path: [id(2), id(3)],
          replacement: 'FAB-008',
          replacement_fingerprint: 'd'.repeat(64),
        },
      ],
    }),
    status: 'submitted',
    submission_id: submissionId,
    submitted_by: 'Designer',
    submitted_at: at,
    reason: 'Review this package',
  };
}

test('Assembly copy rejects an old submission, returns a stale ECN and rebuilds with new source choices @unattended', async ({
  page,
}) => {
  let previousSubmission = true;
  let saved = submittedCopy();
  const fresh: CopySource = {
    ...source,
    source_fingerprint: 'f'.repeat(64),
    assemblies: [{ ...source.assemblies[0], revision: 'R5' }, source.assemblies[1]],
  };
  const commands: WorkspaceCommand['command'][] = [];
  await fixture(page, 3, undefined, (path, body) => {
    if (path.endsWith('/workspace')) {
      const { query } = JSON.parse(body) as WorkspaceQuery;
      if (query.action === 'copy_source') return reply(fresh);
      if (query.action === 'copy_detail')
        return reply({
          action: query.action,
          proposal: saved,
          source_changed: true,
          conflicts: [],
        });
      if (query.action === 'assembly_copies')
        return reply({ action: query.action, rows: [saved], total: 1 });
      if (query.action === 'ecn_queue') {
        const rows =
          saved.status === 'submitted'
            ? [
                {
                  ...saved,
                  kind: 'copy',
                  part_number: 'COPY-ROOT',
                  copy_submission_id: previousSubmission ? proposalId : submissionId,
                  revision_label: '1',
                  serial_scope: '',
                },
              ]
            : [];
        return reply({
          action: query.action,
          rows,
          total: rows.length,
          submitted_count: rows.length,
          approved_count: 0,
          verified_count: 0,
        });
      }
    }
    if (path.endsWith('/command')) {
      const { command } = JSON.parse(body) as WorkspaceCommand;
      commands.push(command);
      if (command.action === 'return_copy') {
        saved = {
          ...saved,
          status: 'preliminary',
          reviewed_by: 'Reviewer',
          review_note: command.reason,
          submission_id: null,
        };
        return reply({
          action: command.action,
          parents: ['COPY-SUB', 'COPY-ROOT'],
          proposal_id: proposalId,
          revision: 1,
          status: 'preliminary',
        });
      }
      return { status: 409, data: { error: 'stale_bom' } };
    }
  });
  await openEditor(page);
  await openServiceWorkflow(page, 'ECNs');
  const article = page.getByRole('article', { name: 'Selected proposal' });
  await expect(article.getByRole('alert')).toContainText('Refresh the ECN list');
  await expect(article.getByRole('button', { name: 'Approve copy' })).toHaveCount(0);
  previousSubmission = false;
  await page.getByRole('button', { name: 'Refresh queue' }).click();
  await expect(article.getByRole('alert')).toContainText('Return this copy');
  await article.getByText('Copied BOM comments (2)').click();
  await expect(article.getByText('20. Last comment')).toBeVisible();
  await article.getByRole('textbox', { name: 'Review note' }).fill('Check revised source');
  await expect(article.getByRole('button', { name: 'Approve copy' })).toBeDisabled();
  await article.getByRole('button', { name: 'Return for changes' }).click();
  await expect(page.getByText(/COPY-ROOT returned to/)).toBeVisible();
  expect(commands).toEqual([
    {
      action: 'return_copy',
      submission_id: submissionId,
      proposal_id: proposalId,
      content_hash: saved.content_hash,
      expected_revision: 1,
      reason: 'Check revised source',
    },
  ]);
  await openServiceWorkflow(page, 'BOM Editor');
  await page.getByRole('button', { name: 'Copy assembly', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Copy assembly' });
  await dialog.getByRole('button', { name: 'Open copy COPY-ROOT' }).click();
  await expect(dialog.getByText(/Check revised source/)).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Submit one ECN' })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Use current source' }).click();
  await dialog.getByRole('button', { name: 'Rebuild copy' }).click();
  await expect(dialog.getByText('R5', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Edited (0)' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Number assemblies' }).click();
  await expect(dialog.getByRole('textbox', { name: 'New root number' })).toHaveValue('COPY-ROOT');
  await expect(dialog.getByRole('textbox', { name: 'Root description' })).toHaveValue(
    'Spanish assembly',
  );
  await expect(dialog.getByRole('combobox', { name: 'Part type' })).toHaveValue('FAB');
  await expect(dialog.getByRole('textbox', { name: /New number for/ })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Save draft' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Reopen');
  expect(commands[1]).toMatchObject({
    action: 'save_copy',
    source_fingerprint: fresh.source_fingerprint,
    changes: [],
    expected_revision: 1,
    proposal_id: proposalId,
    serial_number: null,
    mode: 'design',
  });
  expect(commands).toHaveLength(2);
});

const target = 'eeeeeeee-9999-4999-8999-999999999999';
const operation = 'eeeeeeee-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const delivered = (status: CopyDelivery['status'], attempt = 1): CopyDelivery => ({
  operation_id: operation,
  target_id: target,
  attempt,
  status,
  recorded_at: at,
  recorded_by: 'Reviewer',
});
const practiceDetail = (
  proposal: SavedCopy = { ...submittedCopy(), status: 'approved' },
): CopyDetail => ({
  action: 'copy_detail',
  practice_target: target,
  proposal,
  source_changed: false,
  conflicts: [],
});
const receipt = (action: string, status: string) =>
  reply({
    proposal_id: proposalId,
    action,
    revision: 1,
    parents: ['COPY-SUB', 'COPY-ROOT'],
    status,
    operation_id: action === 'approve_copy' ? null : operation,
  });
type Response = { status: number; data: unknown };

async function openPracticeReview(
  page: Page,
  detail: CopyDetail,
  respond: (action: string) => Response | Promise<Response>,
  operator = false,
) {
  const commands: WorkspaceCommand['command'][] = [];
  const keys: string[] = [];
  const calls: string[] = [];
  await fixture(page, 3, undefined, (path, body, key) => {
    if (path.endsWith('/workspace')) {
      const { query } = JSON.parse(body) as WorkspaceQuery;
      if (query.action === 'ecn_queue') return copyQueue(detail.proposal, query);
      if (query.action === 'copy_detail') {
        calls.push(query.action);
        return reply(detail);
      }
    }
    if (path.endsWith('/command')) {
      const { command } = JSON.parse(body) as WorkspaceCommand;
      commands.push(command);
      keys.push(key);
      calls.push(command.action);
      return respond(command.action);
    }
  });
  if (operator) {
    await page.goto('/');
    await expect(page.getByText('Connected', { exact: true }).first()).toBeVisible();
  } else await openEditor(page);
  await openServiceWorkflow(page, 'ECNs');
  if (detail.proposal.status === 'approved') {
    await page.getByRole('combobox', { name: 'ECN record type' }).selectOption('copy');
    await page
      .getByRole('button', {
        name:
          detail.proposal.delivery?.status === 'verified'
            ? 'Released 1'
            : 'Approved in Companion 1',
      })
      .click();
  }
  const article = page.getByRole('article', { name: 'Selected proposal' });
  await expect(article.getByText('New panel', { exact: true }).first()).toBeVisible();
  return { article, commands, calls, keys };
}

test('Assembly copy highlights the exact changed occurrence above the review actions @unattended', async ({
  page,
}, info) => {
  const detail = practiceDetail(submittedCopy());
  const { article, commands } = await openPracticeReview(page, detail, () => ({
    status: 403,
    data: { error: 'forbidden' },
  }));
  const jump = article.getByRole('button', { name: 'Go to change at position 2.1' });
  await expect(jump).toBeVisible();
  await expect(jump).toContainText('LABEL');
  await expect(jump).toContainText('FAB-008');
  await jump.click();
  const change = article
    .getByRole('listitem')
    .filter({ hasText: 'English label' })
    .filter({ hasText: 'Spanish label' });
  await expect(change).toBeFocused();
  await expect(change).toContainText('Position 2.1');
  await expect(change).toBeInViewport();
  expect(
    await change.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return element.contains(
        document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2),
      );
    }),
  ).toBe(true);
  await page.screenshot({ path: info.outputPath('selected-change.png') });
  expect(commands).toHaveLength(0);
});

test('Assembly copy approves one serial and sends exactly once to pc/MRP practice @unattended', async ({
  page,
}, info) => {
  const detail = practiceDetail(submittedCopy('serial'));
  let complete!: () => void;
  const pending = new Promise<void>((resolve) => {
    complete = resolve;
  });
  const { article, commands, calls, keys } = await openPracticeReview(
    page,
    detail,
    async (action) => {
      if (action === 'approve_copy') {
        detail.proposal.status = 'approved';
        detail.proposal.serial_link = { serial_number: serial, root_part_number: 'COPY-ROOT' };
        return receipt(action, 'approved');
      }
      await pending;
      detail.proposal.delivery = delivered('verified');
      return receipt(action, 'verified');
    },
  );
  const send = article.getByRole('button', { name: 'Approve and send to pc/MRP practice' });
  await expect(send).toBeDisabled();
  await article.getByRole('textbox', { name: 'Review note' }).fill('Checked both assemblies');
  await expect(article.getByRole('button', { name: 'Approve only' })).toBeEnabled();
  await expect(
    article.getByText(/Original BOMs and pc\/MRP serial assignments stay unchanged/),
  ).toBeVisible();
  await page.screenshot({ path: info.outputPath('practice.png') });
  try {
    await send.dblclick();
    await expect.poll(() => commands.length).toBe(2);
    await expect(page.getByRole('button', { name: 'Refresh queue' })).toBeDisabled();
  } finally {
    complete();
  }
  await expect(article.getByText('Verified in pc/MRP practice', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Released 1' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(
    page.getByRole('button', { name: /COPY-ROOT.*Released to pc\/MRP practice/ }),
  ).toBeVisible();
  await page.getByRole('combobox', { name: 'ECN record type' }).selectOption('all');
  await expect(article.getByText('Verified in pc/MRP practice', { exact: true })).toBeVisible();
  await expect(article.getByText('Companion serial ' + serial + ' → COPY-ROOT')).toBeVisible();
  await expect(article.getByRole('button', { name: /send|verify/i })).toHaveCount(0);
  expect(commands.map((c) => c.action)).toEqual(['approve_copy', 'release_copy']);
  expect(commands[1]).toEqual({
    action: 'release_copy',
    expected_revision: 1,
    proposal_id: proposalId,
    submission_id: submissionId,
    content_hash: detail.proposal.content_hash,
    target_id: target,
    expected_attempt: 0,
  });
  expect(calls.slice(calls.indexOf('approve_copy'), calls.indexOf('approve_copy') + 4)).toEqual([
    'approve_copy',
    'copy_detail',
    'release_copy',
    'copy_detail',
  ]);
  expect(new Set(keys).size).toBe(2);
  for (const key of keys) expect(key).toMatch(/^[0-9a-f-]{36}$/);
});

test('Assembly copy checks a lost practice send after source drift without ever sending again @unattended', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1024, height: 700 });
  const detail = practiceDetail();
  const { article, commands, calls } = await openPracticeReview(page, detail, (action) => {
    if (action === 'release_copy') {
      detail.proposal.delivery = delivered('not_confirmed');
      detail.source_changed = true;
      detail.conflicts = ['COPY-SUB'];
      return { status: 503, data: { error: 'unavailable' } };
    }
    const status =
      detail.proposal.delivery?.status === 'not_confirmed' ? 'readback_mismatch' : 'verified';
    detail.proposal.delivery = delivered(status);
    return receipt(action, status);
  });
  const send = article.getByRole('button', { name: 'Send to pc/MRP practice', exact: true });
  const verify = article.getByRole('button', { name: 'Verify in pc/MRP practice' });
  await send.click();
  await expect(article.getByText('Practice result unconfirmed')).toBeVisible();
  await expect(send).toHaveCount(0);
  await expect(verify).toBeEnabled();
  await page.screenshot({ path: info.outputPath('verification.png') });
  await verify.click();
  await expect(article.getByText('Practice records differ from the approved copy')).toBeVisible();
  await expect(send).toHaveCount(0);
  await verify.click();
  await expect(article.getByText('Verified in pc/MRP practice')).toBeVisible();
  await expect(verify).toHaveCount(0);
  await expect(send).toHaveCount(0);
  expect(commands).toEqual([
    expect.objectContaining({ action: 'release_copy', target_id: target, expected_attempt: 0 }),
    expect.objectContaining({ action: 'verify_copy', target_id: target, expected_attempt: 1 }),
    expect.objectContaining({ action: 'verify_copy', target_id: target, expected_attempt: 1 }),
  ]);
  expect(calls.slice(calls.indexOf('release_copy'), calls.indexOf('release_copy') + 6)).toEqual([
    'release_copy',
    'copy_detail',
    'verify_copy',
    'copy_detail',
    'verify_copy',
    'copy_detail',
  ]);
});

test('Assembly copy requires a recorded rollback at the same practice destination before a new send @unattended', async ({
  page,
}) => {
  const detail = practiceDetail();
  const { article, commands } = await openPracticeReview(page, detail, (action) => {
    if (!detail.proposal.delivery) {
      detail.proposal.delivery = delivered('rolled_back');
      return receipt(action, 'rolled_back');
    }
    detail.proposal.delivery = delivered('conflict', 2);
    return receipt(action, 'conflict');
  });
  const send = article.getByRole('button', { name: 'Send to pc/MRP practice' });
  const refresh = page.getByRole('button', { name: 'Refresh queue' });
  await send.click();
  await expect(article.getByText('Practice changes rolled back')).toBeVisible();
  expect(commands).toHaveLength(1);
  detail.practice_target = submissionId;
  await refresh.click();
  await expect(article.getByText(/different practice destination/)).toBeVisible();
  await expect(send).toHaveCount(0);
  detail.practice_target = target;
  detail.source_changed = true;
  await refresh.click();
  await expect(article.getByText(/source or replacement changed/)).toBeVisible();
  await expect(send).toHaveCount(0);
  detail.source_changed = false;
  await refresh.click();
  await send.click();
  await expect(article.getByText('Practice conflict', { exact: true })).toBeVisible();
  await expect(article.getByRole('button', { name: /Send|Verify/ })).toHaveCount(0);
  expect(commands).toEqual([
    expect.objectContaining({ action: 'release_copy', expected_attempt: 0 }),
    expect.objectContaining({ action: 'release_copy', expected_attempt: 1 }),
  ]);
});

test('Assembly copy recovers a missing practice result by reading after reopening @unattended', async ({
  page,
}) => {
  const detail = practiceDetail();
  const { article, commands } = await openPracticeReview(page, detail, () => ({
    status: 503,
    data: { error: 'unavailable' },
  }));
  const send = article.getByRole('button', { name: 'Send to pc/MRP practice' });
  const check = article.getByRole('button', { name: 'Refresh copy status' });
  await send.click();
  await expect(check).toBeVisible();
  await expect(send).toHaveCount(0);
  await page.getByRole('button', { name: 'Refresh queue' }).click();
  await expect(check).toBeVisible();
  await expect(send).toHaveCount(0);
  detail.proposal.delivery = delivered('verified');
  await check.click();
  await expect(article.getByText('Verified in pc/MRP practice')).toBeVisible();
  expect(commands.map((c) => c.action)).toEqual(['release_copy']);
});

test('Assembly copy retries an unrecorded request only on explicit action with the original ID @unattended', async ({
  page,
}) => {
  const detail = practiceDetail();
  let requests = 0;
  const { article, commands, keys } = await openPracticeReview(page, detail, (action) => {
    if (!requests++) return { status: 503, data: { error: 'unavailable' } };
    detail.proposal.delivery = delivered('verified');
    return receipt(action, 'verified');
  });
  await article.getByRole('button', { name: 'Send to pc/MRP practice' }).click();
  await expect(article.getByRole('button', { name: 'Retry same request' })).toHaveCount(0);
  await article.getByRole('button', { name: 'Refresh copy status' }).click();
  const retry = article.getByRole('button', { name: 'Retry same request' });
  await expect(retry).toBeVisible();
  expect(commands).toHaveLength(1);
  await retry.click();
  await expect(article.getByText('Verified in pc/MRP practice')).toBeVisible();
  expect(commands).toHaveLength(2);
  expect(commands[0]).toEqual(commands[1]);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
});

test(
  'Assembly copy offers delivery without type permission when it assigns no types @unattended',
  { annotation: { type: 'release-boms' } },
  async ({ page }) => {
    const detail = practiceDetail();
    for (const branch of detail.proposal.branches) branch.part_type = null;
    const { article, commands } = await openPracticeReview(
      page,
      detail,
      (action) => {
        detail.proposal.delivery = delivered('verified');
        return receipt(action, 'verified');
      },
      true,
    );
    await article.getByRole('button', { name: 'Send to pc/MRP practice' }).click();
    await expect(article.getByText('Verified in pc/MRP practice')).toBeVisible();
    expect(commands.map((c) => c.action)).toEqual(['release_copy']);
  },
);

test(
  'Assembly copy tells a release-only reviewer why a typed proposal requires a different approver @unattended',
  { annotation: { type: 'release-boms' } },
  async ({ page }) => {
    const detail = practiceDetail(submittedCopy());
    delete detail.practice_target;
    const { article, commands } = await openPracticeReview(
      page,
      detail,
      () => ({ status: 403, data: { error: 'forbidden' } }),
      true,
    );
    await expect(article.getByText(/permission to assign part types/)).toBeVisible();
    await expect(article.getByRole('button', { name: /Approve|Send|Verify/ })).toHaveCount(0);
    await expect(article.getByRole('button', { name: 'Return for changes' })).toBeVisible();
    expect(commands).toHaveLength(0);
  },
);

test('Assembly copy keeps approval only available when a practice destination is offered @unattended', async ({
  page,
}) => {
  const detail = practiceDetail(submittedCopy());
  const { article, commands } = await openPracticeReview(page, detail, (action) => {
    detail.proposal.status = 'approved';
    return receipt(action, 'approved');
  });
  await article.getByRole('textbox', { name: 'Review note' }).fill('Design approved');
  await article.getByRole('button', { name: 'Approve only' }).click();
  await expect(page.getByText(/No pc\/MRP release was sent/)).toBeVisible();
  expect(commands.map((c) => c.action)).toEqual(['approve_copy']);
});

test('Assembly copy cannot send or approve as a viewer even with a cached practice destination @unattended', async ({
  page,
}) => {
  const detail = practiceDetail(submittedCopy());
  const { article, commands } = await openPracticeReview(
    page,
    detail,
    () => ({
      status: 403,
      data: { error: 'forbidden' },
    }),
    true,
  );
  await expect(article.getByText(/Practice delivery is unavailable/)).toBeVisible();
  await expect(article.getByRole('button', { name: /Approve|Send|Return|Verify/ })).toHaveCount(0);
  expect(commands).toHaveLength(0);
});

test('Assembly copy stops when practice is disabled while the approval is saved @unattended', async ({
  page,
}) => {
  const detail = practiceDetail(submittedCopy());
  const { article, commands } = await openPracticeReview(page, detail, (action) => {
    detail.proposal.status = 'approved';
    detail.practice_target = null;
    return receipt(action, 'approved');
  });
  await article.getByRole('textbox', { name: 'Review note' }).fill('Checked panel');
  await article.getByRole('button', { name: 'Approve and send to pc/MRP practice' }).click();
  await expect(page.getByText(/Nothing was sent from this review/)).toBeVisible();
  await expect(article.getByText(/Practice delivery is unavailable/)).toBeVisible();
  await expect(article.getByRole('button', { name: /Send|Verify/ })).toHaveCount(0);
  expect(commands.map((c) => c.action)).toEqual(['approve_copy']);
});

test('Decline a copy reuses the same decision after a lost reply and never sends it @unattended', async ({
  page,
}) => {
  const proposal = submittedCopy();
  const keys: string[] = [];
  const commands: WorkspaceCommand['command'][] = [];
  let closed = false;
  await fixture(page, 3, undefined, (path, body, key) => {
    if (path.endsWith('/workspace')) {
      const { query } = JSON.parse(body) as WorkspaceQuery;
      if (query.action === 'copy_detail') return reply(practiceDetail(proposal));
      if (query.action === 'ecn_queue') {
        const visible = !closed && query.stage === 'submitted';
        return reply({
          action: query.action,
          supports_decline: true,
          declined_count: +closed,
          submitted_count: +!closed,
          approved_count: 0,
          verified_count: 0,
          total: +visible,
          rows: visible
            ? [
                {
                  ...proposal,
                  kind: 'copy',
                  part_number: proposal.root_part_number,
                  copy_submission_id: proposal.submission_id,
                  revision_label: '1',
                  serial_scope: proposal.serial_number ?? '',
                },
              ]
            : [],
        });
      }
    }
    if (path.endsWith('/command')) {
      const { command } = JSON.parse(body) as WorkspaceCommand;
      commands.push(command);
      keys.push(key);
      if (commands.length === 1) return { status: 503, data: { error: 'unavailable' } };
      closed = true;
      return reply({
        action: 'decline_copy',
        status: 'declined',
        parents: ['COPY-SUB', 'COPY-ROOT'],
        revision: proposal.revision,
        proposal_id: proposal.proposal_id,
      });
    }
  });
  await openEditor(page);
  await openServiceWorkflow(page, 'ECNs');
  const article = page.getByRole('article', { name: 'Selected proposal' });
  await article.getByRole('button', { name: 'Decline ECN' }).click();
  const dialog = page.getByRole('dialog', { name: 'Decline ECN' });
  const reason = dialog.getByLabel('Reason for declining');
  const confirm = dialog.getByRole('button', { name: 'Confirm decline' });
  await reason.fill('Cancel the serial build');
  await confirm.click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await expect(reason).toHaveValue('Cancel the serial build');
  await confirm.click();
  await expect(page.getByText(/COPY-ROOT declined/)).toBeVisible();
  await expect(page.getByText('No changes awaiting approval.')).toBeVisible();
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[0]).toBe(keys[1]);
  expect(commands[0]).toEqual({
    action: 'decline_copy',
    proposal_id: proposal.proposal_id,
    submission_id: proposal.submission_id,
    content_hash: proposal.content_hash,
    expected_revision: proposal.revision,
    reason: 'Cancel the serial build',
  });
  expect(commands[1]).toEqual(commands[0]);
});
