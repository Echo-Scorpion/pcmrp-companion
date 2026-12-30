import { expect, test } from '@playwright/test';
import { button, home, nav } from './guideMovie';
import { leanGuideHandler } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';

test('Shared tags · protect one group in both areas, choose eligible readers and tag a card @unattended', async ({
  page,
}) => {
  const fixture = leanGuideHandler();
  const dual = { name: 'Morgan Park', sid: 'S-1-5-21-1-2-3-2015' };
  const card = { name: 'Stores reader', sid: 'S-1-5-21-1-2-3-2016' };
  const instruction = { name: 'Procedure reader', sid: 'S-1-5-21-1-2-3-2017' };
  const digest = 'c'.repeat(64);
  const writes: unknown[] = [];
  let state = { revision: '0', policy: { groups: [], reader_print: true }, reason: null };
  await pilotFor(page, ['procedures', 'kanban']);
  await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
    const { expected_context, ...body } = JSON.parse(raw);
    const reply = (data: object) => ({
      status: 200,
      data: { contract: 'companion-v1', context: expected_context, ...data },
    });
    if (path === '/lean/procedures')
      return reply({ ...(fixture(path, raw).data as object), manage_access: true });
    if (path === '/lean/sop-access')
      return reply({
        ...state,
        reviewers: [],
        people: [dual, instruction],
        kanban_people: [dual, card],
        tags: ['Inspection'],
        kanban_tags: ['Stockroom'],
        folders: [],
        changed_by: null,
        changed_at: null,
        preview: body.proposed
          ? {
              digest,
              restricted: 1,
              linked: 0,
              examples: ['INS-20'],
              outstanding: 0,
              unmatched: [],
              kanban_changed: true,
              kanban_cards: 3,
              kanban_open: 1,
            }
          : null,
      });
    if (path === '/lean/sop-set-access') {
      writes.push({ command, body });
      state = { revision: '1', policy: body.proposed, reason: body.reason };
      return reply({ outcome: 'sop_configured', reference: 'Procedures', revision: '1' });
    }
    const result = fixture(path, raw, command);
    if (path === '/lean/cards' && state.revision === '1') {
      const data = result.data as { access: Record<string, unknown> };
      data.access.restricted_tags = ['Stockroom'];
    }
    return result;
  });
  await home(page);
  await nav(page, 'Procedures').click();
  const area = page.locator('.lean-area');
  await button(area, 'Access and approval').click();
  await button(area, 'Add group').click();
  await area.getByLabel('Group name').fill('Stores');
  await area.getByRole('checkbox', { name: /Use this group’s tags on Kanban/ }).check();
  await area.getByRole('checkbox', { name: 'Stockroom', exact: true }).check();
  const readers = area.getByRole('group', { name: 'Readers', exact: true });
  const cards = area.getByRole('group', { name: 'Kanban readers', exact: true });
  await readers.getByRole('checkbox', { name: dual.name }).check();
  await readers.getByRole('checkbox', { name: instruction.name }).check();
  await expect(cards.getByRole('checkbox', { name: instruction.name })).toHaveCount(0);
  await expect(readers.getByRole('checkbox', { name: card.name })).toHaveCount(0);
  await expect(cards.getByRole('checkbox', { name: dual.name })).not.toBeChecked();
  await button(area, 'Add eligible procedure readers (1)').click();
  await expect(cards.getByRole('checkbox', { name: dual.name })).toBeChecked();
  await cards.getByRole('checkbox', { name: card.name }).check();
  await button(area, 'Review changes').click();
  await expect(area.getByText(/Cards covered by shared tags/)).toContainText(
    'Open refills on those cards · 1',
  );
  await area
    .getByLabel('Reason for this change')
    .fill('Keep stockroom cards with the receiving team.');
  const save = button(area, 'Save rules');
  await expect(save).toBeDisabled();
  await area.getByRole('checkbox', { name: /I checked which cards/ }).check();
  await button(area, 'Back to rules').click();
  await button(area, 'Review changes').click();
  await expect(save).toBeDisabled();
  await area.getByRole('checkbox', { name: /I checked which cards/ }).check();
  expect(writes).toEqual([]);
  await save.click();
  await expect(area.getByText('Procedure rules saved.')).toBeVisible();
  expect(writes).toEqual([
    {
      command: expect.any(String),
      body: expect.objectContaining({
        expected_revision: '0',
        reviewed: digest,
        reviewed_kanban: true,
        proposed: {
          reader_print: true,
          groups: [
            {
              name: 'Stores',
              folders: [],
              tags: ['Stockroom'],
              kanban: true,
              members: [dual.sid, instruction.sid],
              kanban_members: [dual.sid, card.sid],
            },
          ],
        },
      }),
    },
  ]);
  await nav(page, 'Kanban').click();
  await button(area, 'New card').click();
  const tags = area.getByLabel('Tags (comma separated)', { exact: true });
  await tags.fill('Purchased parts');
  await area.getByRole('combobox', { name: /Add a restricted tag/ }).selectOption('Stockroom');
  await expect(tags).toHaveValue('Purchased parts,Stockroom');
  expect(writes).toHaveLength(1);
});
