import { expect, type Page } from '@playwright/test';
import type { ConfirmLabels } from '../../src/service/generated/types.gen';
import type {
  Card,
  CardPage,
  KanbanHeadings,
  PrintRecord,
  ReleasedCard,
} from '../../src/service/kanbanClient';
import { home, nav } from './guideMovie';
import { capturePracticeLabels, leanGuideHandler, practiceBin } from './leanGuideFixture';
import { pilotFor } from './pilotFixture';

// Local scan_grid modules for the other synthetic bin and the two explicit actions.
const [otherGrid, workGrid, buyerGrid] = [
  [
    '111111101110101111111',
    '100000101011001000001',
    '101110101100001011101',
    '101110100111101011101',
    '101110101110101011101',
    '100000100011101000001',
    '111111101010101111111',
    '000000000011100000000',
    '100111111000110010111',
    '111100011010111011010',
    '011001111110001100010',
    '010010010101000011100',
    '011101110010011000010',
    '000000001011100001100',
    '111111101000111110111',
    '100000101011110111011',
    '101110101111101110111',
    '101110101011100101100',
    '101110100110001101111',
    '100000100000011101110',
    '111111101111000101010',
  ],
  [
    '111111100000101111111',
    '100000100100001000001',
    '101110100101001011101',
    '101110100000101011101',
    '101110100010101011101',
    '100000101101101000001',
    '111111101010101111111',
    '000000000001100000000',
    '100101101100010100000',
    '011110000100010000101',
    '101000101000111001000',
    '101011010101010010011',
    '001101101000110101000',
    '000000001101010010011',
    '111111100110000101101',
    '100000101011110100101',
    '101110100101001011101',
    '101110101010011010011',
    '101110100100111000101',
    '100000100011001010001',
    '111111101101110000000',
  ],
  [
    '111111100010001111111',
    '100000101001101000001',
    '101110101011001011101',
    '101110101011001011101',
    '101110100110101011101',
    '100000100110101000001',
    '111111101010101111111',
    '000000001010000000000',
    '100000101110111001110',
    '000011001110001111010',
    '011110101100100101011',
    '001001010011101110100',
    '010101111110100000010',
    '000000001101010101111',
    '111111100000100010100',
    '100000100000101011000',
    '101110100111001111101',
    '101110100101001110100',
    '101110100111110101111',
    '100000100011000101101',
    '111111101101011111000',
  ],
];
// Signed print fields for the new BIN-25/1, from scan_grid and Standard39('W25', checksum=False).
const designerCodes = {
  grid: otherGrid,
  barcode_pattern: 'bSbsBsBsbiBSBsbsbsbibsBSbsbsBiBsbSBsbsbibSbsBsBsb',
  supplier_grid: [
    '111111101100101111111',
    '100000101110101000001',
    '101110101101001011101',
    '101110100101101011101',
    '101110101111101011101',
    '100000100111101000001',
    '111111101010101111111',
    '000000000000000000000',
    '100111111010110010111',
    '101010001010000011010',
    '001111111111110100010',
    '101101001100100011100',
    '010011101010101000010',
    '000000001101001001100',
    '111111101100110110110',
    '100000101010101111000',
    '101110101110000110100',
    '101110101100001101100',
    '101110100101110101111',
    '100000100011011101110',
    '111111101011001101010',
  ],
  procedure_grid: [
    '111111101100001111111',
    '100000100100101000001',
    '101110100101101011101',
    '101110101100001011101',
    '101110101010101011101',
    '100000101011001000001',
    '111111101010101111111',
    '000000001011100000000',
    '100010111001011111001',
    '011010001101110001000',
    '001111101101011110111',
    '010111010010000111000',
    '011001101110101111010',
    '000000001010101001100',
    '111111101100100111001',
    '100000100011100010111',
    '101110101101001011101',
    '101110100100111110111',
    '101110100011010101000',
    '100000100011001010001',
    '111111101010101011011',
  ],
};

const stamp = '2026-12-10T17:15:00Z';
const person = { actor: 'S-1-5-21-1-2-3-1001', actor_name: 'Drew Chen' };
const orders = {
  price: '9.25',
  carriage: '2.50',
  currency: 'USD',
  email: 'orders@example.invalid',
  links: ['https://one.example.invalid/part', 'https://two.example.invalid/part'],
};

export async function floor(
  page: Page,
  mode:
    | 'paper'
    | 'buy'
    | 'scan'
    | 'bins'
    | 'settings'
    | 'designer'
    | 'appearance'
    | 'barcode'
    | 'secondSop'
    | 'secondMail',
) {
  await pilotFor(page, ['kanban', 'procedures']);
  await capturePracticeLabels(page);
  const fixture = leanGuideHandler();
  const state = {
    changed: false,
    withdrawn: false,
    saved: undefined as Card | undefined,
    missingProcedure: false,
    reads: [] as string[],
    writes: [] as string[],
    events: [] as PrintRecord[],
    commands: [] as ConfirmLabels[],
    policy: undefined as KanbanHeadings | undefined,
    revision: '0',
    statuses: { first: 'due', second: 'due' } as Record<
      'first' | 'second',
      'due' | 'printed' | 'placed'
    >,
    opened: [] as { procedure_id: string; revision?: string }[],
  };
  await page.exposeFunction('__leanService', (path: string, raw: string, command?: string) => {
    const body = JSON.parse(raw);
    const reply = (data: object) => ({
      status: 200,
      data: { ...data, contract: 'companion-v1', context: body.expected_context },
    });
    if (command) state.writes.push(path);
    const seed = fixture('/lean/cards', JSON.stringify({ expected_context: body.expected_context }))
      .data as CardPage;
    const access = { ...seed.access!, can_configure: true, revision: state.revision };
    if (state.policy) access.policy = { ...access.policy!, headings: state.policy };
    const row: ReleasedCard = seed.items[0];
    const card = row.card;
    row.print_id = String(state.events.length);
    row.first_bin_status = state.statuses.first;
    row.second_bin_status = state.statuses.second;
    const both = Object.values(state.statuses);
    row.print_status = both.includes('printed')
      ? 'printed'
      : both.includes('due')
        ? 'due'
        : 'placed';
    row.needs_label = row.print_status !== 'placed';
    row.procedure_grid = workGrid;
    if (mode === 'secondSop') {
      card.procedure_id = 'INS-11';
      card.second_procedure_id = state.missingProcedure ? 'INS-12' : 'INS-10';
      row.second_procedure_grid = [
        '111111101111001111111',
        '100000100111001000001',
        '101110101101101011101',
        '101110100010001011101',
        '101110100110101011101',
        '100000101010001000001',
        '111111101010101111111',
        '000000000011000000000',
        '101000110001100100101',
        '010010001000000101111',
        '100000110010011110000',
        '001111011110101110000',
        '100101111100000000010',
        '000000001000010101011',
        '111111101011111001111',
        '100000100000000001100',
        '101110100111101100110',
        '101110100100000110000',
        '101110101011010101111',
        '100000100111100101001',
        '111111101101100100011',
      ];
    }
    if (mode === 'appearance') {
      card.design = {
        print_language: 'es',
        header_color: '#CDEFBC',
        header_text_color: 'black',
        custom_field_1: 'Jig 193',
        custom_field_2: '0012',
        headings: { ...access.policy!.headings, custom_1: 'Fixture', custom_2: 'Lot' },
      };
    }
    if (mode === 'barcode') {
      card.design = { code128: 'BRKT/a-5.01', barcode_on_bins: true };
      row.barcode_pattern =
        'BaAbAdAcAaBcBcAaCaAaBcCaBaCcAaAaCbBbAbAaBdAbBaCbBaCbAbAbBbCaAbCaBbAbCbBaBaCbAbBcCaAaB';
    }
    if (mode === 'buy' || mode === 'scan' || mode === 'secondMail') {
      row.has_supplier = true;
      row.supplier_grid = buyerGrid;
      card.supplier = orders;
      if (mode === 'secondMail') {
        row.second_supplier_grid = [
          '1111111011101000001111111',
          '1000001001110000101000001',
          '1011101001011101101011101',
          '1011101011001011101011101',
          '1011101010100110101011101',
          '1000001010101111001000001',
          '1111111010101010101111111',
          '0000000010101010000000000',
          '1000101111101111011111001',
          '1100110101001000000111010',
          '1001101100001111111001110',
          '1100110111110101111100001',
          '0100001001111100101001010',
          '1101110010000110010100010',
          '0011101000100001101001101',
          '0000110000101010101000110',
          '1100011100010110111111100',
          '0000000010101000100010110',
          '1111111010011110101010111',
          '1000001000110101100011011',
          '1011101011101100111111100',
          '1011101000000111001010101',
          '1011101001100000101001110',
          '1000001001101010001110011',
          '1111111010010110001001001',
        ];
        card.supplier = {
          ...orders,
          second_email: {
            email: 'west@example.invalid',
            to_more: ['shop@example.invalid'],
            bcc: ['private@example.invalid'],
            subject: 'New pack',
            message: 'Please include freight.',
          },
        };
      }
      card.order_quantity = '3';
      card.order_unit = 'PACK';
      card.lead_days = 4;
      card.design = {
        template: 'write_on',
        item_code: 'WEST7',
        headings: {
          ...access.policy!.headings,
          source: 'Vendor',
          description: 'Component',
          purchase: 'Packs',
        },
      };
    }
    if (state.changed) row.version = '3';
    if (mode === 'designer' && command && path === '/lean/save-cards') {
      const submitted = body.rows?.[0];
      if (
        state.saved ||
        body.rows.length !== 1 ||
        submitted.expected_version !== '0' ||
        body.expected_policy !== state.revision ||
        submitted.card.card_id !== 'BIN-25' ||
        submitted.card.design.barcode !== 'W25' ||
        submitted.card.procedure_id !== 'INS-10' ||
        submitted.card.source_kind !== 'buy' ||
        !submitted.card.supplier?.email
      )
        throw Error('Unexpected card, print codes, version or policy');
      state.saved = submitted.card;
      return reply({ reference: 'BIN-25', outcome: 'saved', revision: '1' });
    }
    if (path === '/lean/cards') {
      state.reads.push((body.card_ids ?? []).join(',') + (body.summary_only ? ' summary' : ''));
      const rows = [row];
      if (mode === 'designer' && state.saved) {
        rows.push({
          ...row,
          ...designerCodes,
          card: state.saved,
          version: '1',
          has_supplier: true,
          procedure_grid: state.missingProcedure ? null : designerCodes.procedure_grid,
        });
      }
      if (mode === 'paper')
        rows.push({
          ...row,
          card: { ...practiceBin },
          version: '1',
          grid: otherGrid,
          procedure_grid: null,
          second_bin_status: undefined,
        });
      const items = state.withdrawn
        ? []
        : rows.filter((r) => !body.card_ids?.length || body.card_ids.includes(r.card.card_id));
      return reply({ items, history: [], access, total: items.length, next_offset: null });
    }
    if (path === '/lean/kanban-settings' && command) {
      if (body.expected_revision !== state.revision) throw Error('Wrong settings revision');
      state.policy = body.policy.headings;
      state.revision = String(Number(state.revision) + 1);
      return reply({ reference: 'Kanban', outcome: 'kanban_configured', revision: state.revision });
    }
    if (path === '/lean/confirm-labels' && command && mode === 'bins') {
      const { cards, action, expected_prints, size, layout } = body as ConfirmLabels;
      if (
        cards.length !== 1 ||
        cards[0].key !== card.card_id ||
        cards[0].version !== row.version ||
        expected_prints?.[0] !== row.print_id ||
        (action !== 'place' && action !== 'printed') ||
        (layout !== 'first' && layout !== 'second')
      )
        throw Error('Unexpected label action or version');
      if (action === 'place' && state.statuses[layout] !== 'printed')
        throw Error('Cannot post an unprinted label');
      state.commands.push(body);
      state.statuses[layout] = action === 'printed' ? 'printed' : 'placed';
      state.events.unshift({
        version: row.version,
        action,
        size: size ?? null,
        layout,
        ...person,
        recorded_at: stamp,
      });
      return reply({
        reference: '1',
        outcome: action === 'printed' ? 'kanban_printed' : 'labels_confirmed',
        revision: '0',
      });
    }
    if (path === '/lean/kanban-desk' && body.view === 'history') {
      const prior: Card = {
        ...card,
        source: 'East',
        order_quantity: '2',
        order_unit: 'BOX',
        area: 'Old aisle',
        bin: 'L1',
        second_bin: 'L2',
      };
      const current = {
        version: '2',
        card,
        author: person.actor,
        author_name: person.actor_name,
        reviewer: null,
        reviewer_name: null,
        review_note: null,
        has_supplier: false,
        note: 'Move the pair to Stores',
        changed_at: stamp,
      };
      return reply({
        access,
        versions: [current],
        prior_card: prior,
        prints: state.events,
        submissions: [],
        supply: [],
        next_offset: null,
      });
    }
    if (path === '/lean/procedure') state.opened.push(body);
    if (command) throw Error('Unexpected write during a read-only step');
    return fixture(path, raw, command);
  });
  await home(page);
  await nav(page, 'Kanban').click();
  const area = page.locator('.kb-workspace');
  await expect(area.getByRole('button', { name: 'BIN-24', exact: true })).toBeVisible();
  return { area, state };
}
