import { expect, it, vi } from 'vitest';
import type { LeanOwner } from './leanClient';
import type { CardPage, CardQuery, ReleasedCard } from './kanbanClient';
import { cardProblem, patchCard } from './kanbanCards';
import { matchingCards, loadSelection, verifyReviewedCards } from './kanbanBatch';
import { cardDifferences } from './kanbanFields';

const owner = { supervise: true, valid: () => true } as LeanOwner;
const signal = new AbortController().signal;
const rows = Array.from({ length: 100 }, (_, i) => ({
  card: {
    card_id: 'BIN-' + (i + 1),
    part_number: '0041',
    stock_unit: 'EA',
    source_kind: 'buy',
    area: 'Stores',
    bin: 'A',
    source: 'Supplier',
    description: 'Threaded insert',
    trigger: '20',
    refill: '40',
    order_quantity: '4',
    order_unit: 'BOX',
    supplier: { email: 'contact@example.invalid' },
    design: { qr_target: 'supplier', item_code: 'OLD-0041', barcode: '0041', tags: ['Bay'] },
  },
  version: '1',
  has_supplier: true,
})) as unknown as ReleasedCard[];
const keys = rows.map(({ card, version }) => ({ key: card.card_id, version }));
const page = (
  items: ReleasedCard[],
  revision = '0',
  total = items.length,
  next_offset: number | null = null,
) =>
  ({
    items,
    total,
    next_offset,
    access: { revision, policy: { approval_required: true } },
  }) as unknown as CardPage;

it('previews switches between Buy, Make and Move without retaining a vendor number, terms, supplier code or purchase unit', () => {
  const old = rows[0].card;
  const after = patchCard(old, {
    source_kind: 'make',
    source: 'Bay 4',
    description: 'Turned insert',
  });
  expect(after).toMatchObject({
    part_number: '0041',
    description: 'Turned insert',
    source_kind: 'make',
    source: 'Bay 4',
    supplier: null,
    order_unit: null,
    order_quantity: null,
    design: { tags: ['Bay'], item_code: null, barcode: '0041', qr_target: 'refill' },
  });
  expect(cardProblem(after)).toBeFalsy();
  expect(old.supplier?.email).toBe('contact@example.invalid');
  expect(patchCard(old, { clear_description: true })).toMatchObject({
    description: null,
    supplier: old.supplier,
  });
  expect(
    patchCard(after, {
      source_kind: 'buy',
      source: 'Supplier 2',
      order_quantity: '2',
      order_unit: 'BOX',
    }),
  ).toMatchObject({ order_quantity: '2', order_unit: 'BOX' });
});

it('reads 100 exact versions in two bounded queries, preserving the selected order', async () => {
  const read = vi
    .fn()
    .mockResolvedValueOnce(page(rows.slice(0, 50).reverse()))
    .mockResolvedValueOnce(page(rows.slice(50).reverse()));
  const result = await loadSelection(owner, { selection: keys }, signal, read);
  expect(result.items).toEqual(rows);
  expect(read).toHaveBeenCalledTimes(2);
  expect(read.mock.calls.map((call) => call[1].card_ids.length)).toEqual([50, 50]);
  await expect(
    loadSelection(owner, { selection: [...keys, keys[0]] }, signal, read),
  ).rejects.toThrow();
  expect(read).toHaveBeenCalledTimes(2);
});

it('rejects stale cards, duplicate selections, partial policy changes and access loss between pages', async () => {
  for (const scenario of ['version', 'policy', 'role', 'missing', 'lost', 'cancel']) {
    const last = page(rows.slice(50));
    const controller = new AbortController();
    let live = true;
    if (scenario === 'version') last.items[49] = { ...last.items[49], version: '2' };
    if (scenario === 'policy') last.access!.revision = '1';
    if (scenario === 'role') last.access!.policy = null;
    if (scenario === 'missing') last.items.pop();
    const read = vi
      .fn()
      .mockResolvedValueOnce(page(rows.slice(0, 50)))
      .mockImplementationOnce(async () => {
        if (scenario === 'lost') live = false;
        if (scenario === 'cancel') controller.abort();
        return last;
      });
    await expect(
      loadSelection({ ...owner, valid: () => live }, { selection: keys }, controller.signal, read),
    ).rejects.toThrow();
  }
  const read = vi.fn();
  await expect(
    loadSelection(owner, { selection: [keys[0], keys[0]] }, signal, read),
  ).rejects.toThrow();
  expect(read).not.toHaveBeenCalled();
});

it('selects every matching active card across five pages and keeps the filters', async () => {
  const read = vi.fn(
    async (_owner: LeanOwner, { offset = 0 }: Omit<CardQuery, 'expected_context'>) =>
      page(rows.slice(offset, offset + 20), '0', 100, offset === 80 ? null : offset + 20),
  );
  expect(
    await matchingCards(owner, { search: '0041', tag: 'Bay', offset: 20 }, '0', signal, read),
  ).toEqual(keys);
  expect(read.mock.calls.map((item) => item[1].offset)).toEqual([0, 20, 40, 60, 80]);
  expect(read.mock.calls.every((item) => item[1].tag === 'Bay' && item[1].search === '0041')).toBe(
    true,
  );
  for (const first of [
    page(rows.slice(0, 20), '0', 101, 20),
    page(rows.slice(0, 20), '0', 100, 40),
    page([rows[0], rows[0]]),
    page(rows.slice(0, 20), '1', 100, 20),
    page(rows.slice(0, 20), '0', 100, null),
  ])
    await expect(matchingCards(owner, {}, '0', signal, async () => first)).rejects.toThrow();
});

it('rechecks live protections and the reviewed policy before one atomic publication', async () => {
  const manager = { ...owner, purchasing: true };
  const frozen = page(rows).access!;
  for (const scenario of ['ok', 'pending', 'policy', 'review', 'buyer', 'refill']) {
    const last = page(rows.slice(50));
    if (scenario === 'pending') last.items[49] = { ...last.items[49], pending: true };
    if (scenario === 'policy') last.access!.revision = '4';
    if (scenario === 'review') last.access!.policy!.approval_required = false;
    if (scenario === 'refill')
      last.items[49] = { ...last.items[49], refill: { state: 'requested' } } as ReleasedCard;
    const read = vi
      .fn()
      .mockResolvedValueOnce(page(rows.slice(0, 50)))
      .mockResolvedValueOnce(last);
    const work = verifyReviewedCards(
      scenario === 'buyer' ? owner : manager,
      keys,
      frozen,
      signal,
      read,
    );
    if (scenario === 'ok') await expect(work).resolves.toBeUndefined();
    else await expect(work).rejects.toThrow();
    expect(read).toHaveBeenCalledTimes(2);
  }
});

it('uses the same visible differences for the change list and write selection', () => {
  const before = rows[0].card;
  expect(cardDifferences(before, patchCard(before, { area: before.area })).fields).toEqual([]);
  const changed = patchCard(before, { source_kind: 'make', source: 'Assembly' });
  expect(cardDifferences(before, changed).fields).toEqual(
    expect.arrayContaining([
      'Method',
      'Source',
      'Supplier item',
      'Email',
      'Pull QR',
      'Purchase quantity',
      'Purchase unit',
    ]),
  );
});
