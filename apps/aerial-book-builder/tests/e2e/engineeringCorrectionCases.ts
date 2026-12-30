import { expect, test, type Page } from '@playwright/test';
import type {
  EcnCorrection,
  EcnQueueItem,
  WorkspaceCommand,
  WorkspaceQuery,
} from '../../src/service/generated/types.gen';
import { fixture, openEditor } from './engineeringBomCases';
import { openServiceWorkflow } from './serviceNavigation';

const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const reply = (result: unknown) => ({
  status: 200,
  data: { contract: 'companion-v1', context, result },
});
const id = 'dddddddd-3333-4333-8333-333333333333';
const earlier = 'eeeeeeee-3333-4333-8333-333333333333';
const key = 'ffffffff-3333-4333-8333-333333333333';
const digest = 'c'.repeat(64);
const at = '2026-12-09T18:10:00Z';

async function review(page: Page, kind: 'part' | 'bom', revised: boolean) {
  const commands: WorkspaceCommand['command'][] = [];
  const part = kind === 'part';
  const item: EcnQueueItem = {
    kind,
    part_number: 'FAB-001',
    source_revision: part ? '' : 'A',
    revision: 4,
    revision_label: '0.4',
    status: 'submitted',
    proposal_id: id,
    description: 'Lift frame',
    reason: 'Check mounting',
    submitted_at: at,
    submitted_by: 'Designer',
  };
  const original = part
    ? { part_number: 'FAB-001', value: 'EA' }
    : { part_number: 'BRACKET', position: 2, item_number: '010', value: '1' };
  const current = part
    ? { part_number: 'FAB-001', value: 'FT' }
    : { part_number: 'BRACKET', position: 1, item_number: '010', value: '2' };
  const question: EcnCorrection = {
    id: key,
    field: part ? 'unit' : 'quantity',
    line_id: part ? null : 'right',
    note: part ? 'Check stock unit' : 'Check right quantity',
    original_parent: 'FAB-001',
    source_revision: item.source_revision,
    revision: 3,
    proposal_id: earlier,
    original,
    current,
    change: part ? 'changed' : 'moved',
    open: true,
    requested_at: at,
    requested_by: 'Reviewer',
    decisions: [],
  };
  const corrections = revised ? [question] : [];
  await fixture(page, 3, undefined, (path, body) => {
    if (path.endsWith('/workspace')) {
      const { query } = JSON.parse(body) as WorkspaceQuery;
      if (query.action === 'ecn_queue')
        return reply({
          action: query.action,
          total: 1,
          rows: [item],
          submitted_count: 1,
          verified_count: 0,
          approved_count: 0,
        });
      if (query.action === 'part_detail')
        return reply({
          action: query.action,
          part_number: item.part_number,
          source_fingerprint: digest,
          draft: {
            ...item,
            mode: 'edit',
            proposed: { description: 'Lift frame', unit: 'FT' },
            before: { description: 'Lift frame', unit: 'EA' },
            corrections,
          },
        });
      if (query.action === 'review_detail')
        return reply({
          action: query.action,
          entry: {
            ...item,
            parent_part_number: item.part_number,
            submission_id: id,
            source_fingerprint: digest,
            release_due: true,
            effective_date: '2026-12-09',
          },
          baseline_label: 'Original',
          source_changed: false,
          after_description: item.description,
          before_description: item.description,
          line_count: 2,
          comparison: { action: 'compare', rows: [], before_comment: '', after_comment: '' },
          corrections,
          occurrences: ['left', 'right'].map((line_id, i) => ({
            line_id,
            part_number: 'BRACKET',
            position: i + 1,
            item_number: '010',
            quantity: '1',
            reference: line_id,
          })),
        });
    }
    if (!path.endsWith('/command')) return;
    const { command } = JSON.parse(body) as WorkspaceCommand;
    commands.push(command);
    if (command.action === 'resolve_correction') {
      question.open = false;
      question.decisions.push({
        reason: command.reason,
        actor: 'Reviewer',
        at,
        proposal_id: id,
        point: current,
      });
      return reply({
        action: command.action,
        parents: [item.part_number],
        status: 'submitted',
        revision: 4,
        proposal_id: id,
      });
    }
    if (command.action === 'return_bom' || command.action === 'return_part')
      return reply({
        action: command.action,
        parents: [item.part_number],
        status: 'preliminary',
        revision: part ? 5 : 4,
        proposal_id: part ? key : id,
      });
  });
  await openEditor(page);
  await openServiceWorkflow(page, 'ECNs');
  return { commands, detail: page.getByRole('article', { name: 'Selected proposal' }) };
}

for (const kind of ['part', 'bom'] as const) {
  test(
    'Targeted correction returns the exact ' + kind + ' revision and field @unattended',
    async ({ page }) => {
      const { detail, commands } = await review(page, kind, false);
      await detail.getByText('Return for correction', { exact: true }).click();
      await detail.getByLabel('Reason for returning').fill('Compare to drawing');
      if (kind === 'bom')
        await detail
          .getByRole('combobox', { name: 'Occurrence', exact: true })
          .selectOption('right');
      else await detail.getByRole('button', { name: 'Add field correction' }).click();
      await detail
        .getByLabel('Field to correct')
        .selectOption(kind === 'bom' ? 'quantity' : 'unit');
      await detail.getByLabel('Correction requested').fill('Confirm against drawing');
      await detail.getByRole('button', { name: 'Return to preliminary' }).click();
      await expect.poll(() => commands.length).toBe(1);
      expect(commands[0]).toMatchObject({
        action: kind === 'bom' ? 'return_bom' : 'return_part',
        expected_revision: 4,
        source_fingerprint: digest,
        corrections: [
          {
            field: kind === 'bom' ? 'quantity' : 'unit',
            note: 'Confirm against drawing',
            ...(kind === 'bom' ? { line_id: 'right' } : {}),
          },
        ],
        ...(kind === 'bom' ? { submission_id: id } : { proposal_id: id }),
      });
    },
  );
  test(
    'Targeted correction on a revised ' +
      kind +
      ' needs an individual resolution before approval @unattended',
    async ({ page }) => {
      const { detail, commands } = await review(page, kind, true);
      const history = detail.getByRole('region', { name: 'Correction history' });
      await expect(history).toContainText('1 open');
      if (kind === 'bom') {
        await expect(history).toContainText('Original · BRACKET · position 2');
        await expect(history).toContainText(
          'Current · BRACKET · position 1 · item 010 · 2 · moved',
        );
        await expect(detail.getByRole('button', { name: /^Approve/ })).toHaveCount(0);
      } else
        await expect(detail.getByRole('button', { name: 'Approve', exact: true })).toBeDisabled();
      await history.getByLabel(/Resolution for/).fill('Checked drawing B');
      await history.getByRole('button', { name: 'Resolve correction' }).click();
      await expect(history).toContainText('0 open');
      await expect(history).toContainText('Checked drawing B');
      await expect(detail.getByRole('button', { name: /^Approve/ })).toBeEnabled();
      expect(commands).toMatchObject([
        {
          action: 'resolve_correction',
          proposal_id: id,
          correction_id: key,
          kind,
          expected_revision: 4,
          reason: 'Checked drawing B',
        },
      ]);
    },
  );
}
