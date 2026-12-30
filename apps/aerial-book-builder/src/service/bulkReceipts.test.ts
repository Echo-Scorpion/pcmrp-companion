import { expect, it } from 'vitest';
import { matchesCardBatch, matchesDraft } from './bulkReceipts';

const cards = Array.from({ length: 100 }, (_, i) => ({
  key: 'CARD-' + i,
  version: String(i + 1),
}));
const published = {
  outcome: 'saved' as const,
  reference: '100',
  revision: '0',
  card_results: cards.map(({ key, version }, i) => ({
    key,
    previous: version,
    version: String(i + 2),
  })),
};
const pending = {
  outcome: 'kanban_submitted' as const,
  reference: '100',
  revision: '0',
  card_results: cards.map(({ key, version }, i) => ({
    key,
    previous: version,
    submission: String(i * 7 + 2),
  })),
};

it('binds every receipt to the exact ordered version, policy and intended result', () => {
  const direct = { cards, expected_review: false };
  const review = { cards, expected_review: true };
  expect(matchesCardBatch(published, direct)).toBe(true);
  expect(matchesCardBatch(pending, review)).toBe(true);
  expect(matchesCardBatch(pending, direct)).toBe(false);
  expect(matchesCardBatch(published, review)).toBe(false);
  for (const at of [0, 49, 50, 99]) {
    for (const patch of [
      { previous: '8' },
      { key: 'X' },
      { version: '0' },
      { version: '002' },
      { version: '203' },
      { submission: '1' },
    ]) {
      const rows = published.card_results.map((entry, i) =>
        i === at ? { ...entry, ...patch } : entry,
      );
      expect(matchesCardBatch({ ...published, card_results: rows }, direct)).toBe(false);
    }
  }
  const duplicate = pending.card_results.map((entry) => ({ ...entry, submission: '1' }));
  expect(matchesCardBatch({ ...pending, card_results: duplicate }, review)).toBe(false);
  expect(matchesCardBatch({ ...pending, card_results: duplicate.slice(1) }, review)).toBe(false);
  expect(
    matchesCardBatch({ ...pending, card_results: [...pending.card_results].reverse() }, review),
  ).toBe(false);
  const aggregate = { ...published, card_results: undefined };
  expect(matchesCardBatch(aggregate, direct)).toBe(false);
  expect(matchesCardBatch(aggregate, { cards })).toBe(true);
  expect(matchesCardBatch({ ...aggregate, revision: '1' }, { cards })).toBe(false);
});

it('requires the single-card top-level reference and version to agree with the row', () => {
  const direct = { cards: cards.slice(0, 1), expected_review: false };
  const one = {
    ...published,
    card_results: published.card_results.slice(0, 1),
    reference: 'CARD-0',
    revision: '2',
  };
  expect(matchesCardBatch(one, direct)).toBe(true);
  expect(matchesCardBatch({ ...one, reference: '1' }, direct)).toBe(false);
  expect(matchesCardBatch({ ...one, revision: '5' }, direct)).toBe(false);
  const reviewed = {
    ...pending,
    card_results: pending.card_results.slice(0, 1),
    reference: 'CARD-0',
    revision: '9',
  };
  expect(matchesCardBatch(reviewed, { ...direct, expected_review: true })).toBe(false);
});

it('accepts only the expected next draft, including numbers above JavaScript safe integers', () => {
  const draft = { content: { procedure_id: 'TEST' }, expected_revision: '9007199254740992' };
  const receipt = { outcome: 'draft' as const, reference: 'TEST', revision: '9007199254740993' };
  expect(matchesDraft(receipt, draft)).toBe(true);
  for (const change of [
    { outcome: 'approved' as const },
    { reference: 'A' },
    { revision: '9007199254740992' },
    { revision: '09007199254740993' },
  ])
    expect(matchesDraft({ ...receipt, ...change }, draft)).toBe(false);
});
