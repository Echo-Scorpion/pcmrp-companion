import type {
  ConfirmLabels,
  RefillCommand,
  ServiceContext,
} from '../../src/service/generated/types.gen';
import type {
  CardPage,
  CardQuery,
  KanbanChange,
  KanbanLayout,
  KanbanPrintAction,
  KanbanSize,
  ReleasedCard,
} from '../../src/service/kanbanClient';
import { leanGuideHandler } from '../e2e/leanGuideFixture';

// The same QR modules as scan_grid('KB/PAIR-7/1'). The print portal and
// both physical labels in this example must identify the same release.
const pairedGrid = [
  '111111101101101111111',
  '100000100110101000001',
  '101110100010001011101',
  '101110101110001011101',
  '101110101111101011101',
  '100000101100101000001',
  '111111101010101111111',
  '000000001100000000000',
  '100010111000111111001',
  '110001010000101001000',
  '111110110100100110111',
  '011110000001100100000',
  '000111101101011101110',
  '000000001011100010100',
  '111111101011001011001',
  '100000100100011010010',
  '101110101100111001001',
  '101110100010111001111',
  '101110100100110010000',
  '100000100111100001001',
  '111111101101001100011',
];

type LabelCommand = ConfirmLabels & {
  action: KanbanPrintAction;
  size?: KanbanSize;
  layout?: KanbanLayout;
  expected_prints: string[];
};

// Reuse the quick lesson's released BIN-24 and site rules. Only PAIR-7
// can change here. Its labels and history exist for one practice run.
export function clipRefillScenario({ losePlacementReply = false } = {}) {
  const practice = leanGuideHandler();
  const history: CardPage['history'] = [];
  const writes: string[] = [];
  const placements: { id: string; raw: string }[] = [];
  let firstReceipt: { status: number; data: unknown } | undefined;
  let pair: ReleasedCard | undefined;
  const conflict = { status: 409, data: { error: 'stale_lean' } };

  function reply(path: string, raw: string, commandId?: string) {
    const { expected_context: context } = JSON.parse(raw) as { expected_context: ServiceContext };
    const receipt = (outcome: string, revision: string, reference: string) => {
      writes.push(outcome);
      return {
        status: 200,
        data: { contract: 'companion-v1', context, outcome, revision, reference },
      };
    };
    if (path === '/lean/cards') {
      const query = JSON.parse(raw) as CardQuery;
      const page = practice(path, raw).data as CardPage;
      const items = pair ? [...page.items, pair] : page.items;
      const selected = items.filter(({ card, refill }) => {
        if (query.card_ids?.length && !query.card_ids.includes(card.card_id)) return false;
        if (query.show === 'open' && refill?.state !== 'requested' && refill?.state !== 'reordered')
          return false;
        const text = [
          card.card_id,
          card.part_number,
          card.area,
          card.bin,
          card.second_bin,
          card.source,
        ].join(' ');
        return text.toUpperCase().includes(query.search?.toUpperCase() ?? '');
      });
      return {
        status: 200,
        data: structuredClone({
          ...page,
          items: selected,
          total: selected.length,
          history: query.card_ids?.length === 1 && pair && selected.includes(pair) ? history : [],
        }),
      };
    }
    if (!commandId) return conflict;
    if (path === '/lean/save-cards') {
      const { rows, expected_policy, note } = JSON.parse(raw) as {
        rows: KanbanChange[];
        expected_policy: string;
        note: string;
      };
      const { card, expected_version } = rows[0];
      if (
        pair ||
        rows.length !== 1 ||
        expected_version !== '0' ||
        expected_policy !== '0' ||
        !note ||
        card.card_id !== 'PAIR-7' ||
        card.part_number !== 'CLIP-25' ||
        card.area !== 'Assembly' ||
        card.bin !== 'B3' ||
        card.second_bin !== 'B4' ||
        card.source_kind !== 'move' ||
        card.source !== 'Stores' ||
        card.lead_days !== 2 ||
        card.trigger !== '20' ||
        card.refill !== '20' ||
        card.stock_unit !== 'EA' ||
        card.design?.template !== 'write_on' ||
        card.design.color !== 'violet'
      )
        return conflict;
      pair = {
        card,
        version: '1',
        changed_at: '2026-12-24T17:00:00Z',
        grid: pairedGrid,
        print_id: '0',
        print_status: 'due',
        needs_label: true,
        refill: null,
        event_at: null,
      };
      return receipt('saved', pair.version, card.card_id);
    }
    if (!pair) return conflict;
    if (path === '/lean/confirm-labels') {
      const { action, cards, expected_prints, size, layout } = JSON.parse(raw) as LabelCommand;
      if (
        cards.length !== 1 ||
        cards[0].key !== pair.card.card_id ||
        cards[0].version !== pair.version ||
        expected_prints?.length !== 1 ||
        expected_prints[0] !== pair.print_id
      )
        return conflict;
      if (
        action === 'printed' &&
        pair.print_status === 'due' &&
        size === 'standard' &&
        layout === 'both'
      ) {
        pair.print_status = 'printed';
        pair.print_id = '1';
        return receipt('kanban_printed', '0', '1');
      }
      if (action === 'place' && pair.print_status === 'printed') {
        pair.print_status = 'placed';
        pair.print_id = '2';
        pair.needs_label = false;
        return receipt('labels_confirmed', '0', '1');
      }
      return conflict;
    }
    if (path !== '/lean/refill') return { status: 404, data: { error: 'unknown_route' } };
    const command = JSON.parse(raw) as RefillCommand;
    if (command.action === 'refill') {
      placements.push({ id: commandId, raw });
      // The first placement already advanced the event. Replay only its exact receipt.
      if (firstReceipt && commandId === placements[0].id)
        return raw === placements[0].raw ? firstReceipt : conflict;
    }
    if (
      command.card_id !== pair.card.card_id ||
      command.version !== pair.version ||
      command.expected_event !== (pair.refill?.event ?? '0') ||
      pair.needs_label ||
      command.reference ||
      command.expected_date
    )
      return conflict;
    // Each row is one measured step of this worked example. The last two
    // receipts belong to one move, even when the second bin is scanned.
    const step = [
      {
        action: 'request',
        state: 'requested',
        placed: undefined,
        total: '0',
        remaining: '20',
        at: '2026-12-28T15:00:00Z',
      },
      {
        action: 'reorder',
        state: 'reordered',
        placed: undefined,
        total: '0',
        remaining: '20',
        at: '2026-12-28T15:20:00Z',
      },
      {
        action: 'refill',
        state: 'reordered',
        placed: '18',
        total: '18',
        remaining: '2',
        at: '2026-12-30T15:00:00Z',
      },
      {
        action: 'refill',
        state: 'refilled',
        placed: '2',
        total: '20',
        remaining: '0',
        at: '2026-12-30T17:00:00Z',
      },
    ] as const;
    const expected = step[history.length];
    if (
      !expected ||
      command.action !== expected.action ||
      command.placed_quantity !== expected.placed ||
      command.stock_unit !== (expected.placed ? 'EA' : undefined)
    )
      return conflict;
    const { state, at, placed, total, remaining } = expected;
    const event = String(history.length + 1);
    pair.refill = {
      event,
      state,
      requested_quantity: '20',
      placed_quantity: placed,
      placed_total: total,
      remaining_quantity: remaining,
      stock_unit: 'EA',
      request: '1',
      reference: null,
      expected_date: null,
      reason: null,
    };
    pair.requested_at ??= at;
    pair.event_at = at;
    history.unshift({
      version: pair.version,
      refill: pair.refill,
      recorded_at: at,
      recorded_by: context.actor_sid,
      recorded_by_name: 'Sam Penn',
    });
    const outcome = placed && remaining !== '0' ? 'partly_refilled' : state;
    const saved = receipt(outcome, event, 'PAIR-7/1/1');
    if (losePlacementReply && placed === '18') {
      firstReceipt = saved;
      return { status: 503, data: { error: 'unavailable' } };
    }
    return saved;
  }
  return { reply, writes, placements };
}
