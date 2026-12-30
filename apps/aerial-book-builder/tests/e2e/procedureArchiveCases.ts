import { expect, test, type Page } from '@playwright/test';
import type {
  SopLifecycleItem,
  SopSetArchived,
  ProceduresResponse,
} from '../../src/service/generated/types.gen';
import { button, home, nav } from './guideMovie';
import { leanGuideHandler } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';

async function fixture(page: Page) {
  await pilotFor(page, ['procedures']);
  const writes: SopSetArchived[] = [];
  const base = leanGuideHandler();
  const record: SopLifecycleItem = {
    procedure_id: 'INS-10',
    version: '0',
    revision: '3',
    title: 'Verify clip spacing',
    station: 'Bay 4',
    archived: false,
    reason: null,
    decided_at: null,
    decided_by: null,
    blockers: [],
  };
  await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
    const value = JSON.parse(raw);
    const reply = (fields: object) => ({
      status: 200,
      data: { ...fields, context: value.expected_context, contract: 'companion-v1' },
    });
    if (path === '/lean/sop-lifecycle')
      return reply({
        items: value.procedure_id
          ? [{ ...record }]
          : record.archived && value.search !== 'missing'
            ? [{ ...record }]
            : [],
        next_offset: null,
      });
    if (path === '/lean/sop-set-archived') {
      writes.push(value);
      if (
        !command ||
        record.procedure_id !== value.procedure_id ||
        record.version !== value.expected_version ||
        record.revision !== value.revision ||
        record.archived === value.archived ||
        record.blockers.length
      )
        return { status: 409, data: { error: 'stale_lean' } };
      record.archived = value.archived;
      record.reason = value.reason;
      record.version = String(Number(record.version) + 1);
      record.decided_by = 'Sam';
      record.decided_at = '2031-03-10T10:00:00Z';
      return reply({
        outcome: 'recorded',
        revision: record.version,
        reference: record.procedure_id,
      });
    }
    const original = base(path, raw, command);
    if (path === '/lean/procedures' && record.archived) {
      const data = original.data as unknown as ProceduresResponse;
      return reply({
        ...data,
        items: data.items.filter((item) => item.procedure_id !== record.procedure_id),
      });
    }
    return original;
  });
  await home(page);
  await nav(page, 'Procedures').click();
  const area = page.locator('.lean-area');
  await button(area, 'Verify clip spacing').click();
  await button(area, 'Archive procedure').click();
  return { area, writes, record };
}

test('Procedure archive · a reviewed release disappears and returns under the same number @unattended', async ({
  page,
}) => {
  const { area, writes } = await fixture(page);
  const archive = button(area, 'Confirm archive');
  await expect(archive).toBeDisabled();
  expect(writes).toEqual([]);
  await area.getByLabel('Reason for archiving').fill('  Fixture in storage  ');
  await archive.click();
  await expect(area.getByRole('status')).toContainText('INS-10');
  await button(area, 'Back to Procedures').click();
  await expect(button(area, 'Verify clip spacing')).toHaveCount(0);
  await button(area, 'Archived procedures').click();
  await area.getByLabel('Search archived procedures').fill('missing');
  await expect(area.getByText('No archived procedures match.')).toBeVisible();
  await area.getByLabel('Search archived procedures').fill('INS-10');
  const tile = area.getByRole('button', { name: /INS-10.*Verify clip spacing/ });
  await expect(tile).toContainText('Fixture in storage');
  await tile.click();
  await expect(area.getByText('Fixture in storage', { exact: true })).toBeVisible();
  await area.getByLabel('Reason for restoring').fill('Fixture returned');
  await button(area, 'Confirm restore').click();
  await button(area, 'Open restored procedure').click();
  await expect(area.getByText('INS-10 · Revision 3 · approved', { exact: true })).toBeVisible();
  expect(writes).toMatchObject([
    {
      procedure_id: 'INS-10',
      revision: '3',
      expected_version: '0',
      archived: true,
      reason: 'Fixture in storage',
    },
    {
      procedure_id: 'INS-10',
      revision: '3',
      expected_version: '1',
      archived: false,
      reason: 'Fixture returned',
    },
  ]);
});

test('Procedure archive · hidden work and a lost race prevent a stale decision @unattended', async ({
  page,
}) => {
  const { area, writes, record } = await fixture(page);
  await area.getByLabel('Reason for archiving').fill('Old fixture');
  record.blockers = ['run', 'task'];
  await button(area, 'Confirm archive').click();
  await expect(area.getByRole('alert')).toContainText('changed');
  await button(area, 'Check dependencies again').click();
  await expect(area.getByText('Finish the open run.')).toBeVisible();
  await expect(area.getByText('Finish or cancel the scheduled check.')).toBeVisible();
  await expect(button(area, 'Confirm archive')).toBeDisabled();
  expect(writes).toHaveLength(1);
  expect(record.archived).toBe(false);
  record.blockers = [];
  record.revision = '4';
  await button(area, 'Check dependencies again').click();
  await expect(area.getByRole('alert')).toContainText('Open the current version');
  await expect(button(area, 'Confirm archive')).toHaveCount(0);
});
