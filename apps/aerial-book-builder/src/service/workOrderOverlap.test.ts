import { it, expect } from 'vitest';
import { context, preparedIndividual, generatedIndividual } from './individualTestFixtures';
import {
  readIndividualJob,
  matchesIndividualIntent,
  validIndividualIntent,
} from './individualProtocol';
import { readBookOverlap, recentBookIds, overlapWarning } from './workOrderOverlap';
import type { BookOverlap, BookOverlapBuild } from './generated/types.gen';

const job = preparedIndividual();
job.reviewed!.packets[0].root.rev_level = 'R1';
const build: BookOverlapBuild = {
  packet_number: 1,
  sales_order: 'SO1',
  unit_parts: ['KIT1', 'KIT2'],
  lines: [
    {
      part_number: 'UTLN-TEST',
      revision: 'R1',
      match: 'same_revision',
      quantity: '2',
      occurrences: 1,
    },
  ],
};
const book: BookOverlap = {
  job_id: '6'.repeat(32),
  preparation_id: '5'.repeat(32),
  generated: true,
  business_date: '2026-12-23',
  builds: [build],
};

it('looks up only local Book identities for this service and Windows caller', () => {
  const key = 'pcmrp-service:v1:' + context.instance_id + ':' + context.actor_sid + ':recent-books';
  const storage = {
    getItem: (name: string) =>
      name === key ? JSON.stringify([book.job_id, 'bad', book.job_id, book.preparation_id]) : null,
  };
  expect(recentBookIds(storage, context)).toEqual([book.job_id, book.preparation_id]);
  expect(recentBookIds(storage, { ...context, actor_sid: 'OTHER' })).toEqual([]);
  expect(
    recentBookIds(
      {
        getItem: () => {
          throw Error('Unavailable');
        },
      },
      context,
    ),
  ).toEqual([]);
});

it('only calls it an overlap when the selected build, usable quantity and revision match', () => {
  expect(readBookOverlap({ ...job, overlap: book }, job, book.job_id)).toEqual(book);
  expect(overlapWarning(build, build.lines[0], true)).toContain('Same build and revision');
  expect(overlapWarning(build, build.lines[0], false)).toContain('Confirm the build');
  expect(overlapWarning({ ...build, sales_order: '' }, build.lines[0], true)).toContain(
    'Order unavailable',
  );
  expect(overlapWarning(build, { ...build.lines[0], quantity: '0' }, true)).toContain(
    'No positive',
  );
  expect(overlapWarning(build, { ...build.lines[0], match: 'unknown_revision' }, true)).toContain(
    'Revision unavailable',
  );
  expect(overlapWarning(build, { ...build.lines[0], match: 'different_revision' }, true)).toContain(
    'Different revision',
  );
});

it('rejects a different id, selected preparation, part, revision, packet or extra response data', () => {
  for (const change of [
    { job_id: book.preparation_id },
    { extra: 1 },
    { builds: [{ ...build, packet_number: 2 }] },
    ...[
      { part_number: 'OTHER' },
      { revision: 'R2' },
      { quantity: 'oops' },
      { match: 'unknown_revision' },
    ].map((change) => ({ builds: [{ ...build, lines: [{ ...build.lines[0], ...change }] }] })),
  ])
    expect(() =>
      readBookOverlap({ ...job, overlap: { ...book, ...change } }, job, book.job_id),
    ).toThrow();
  const other = preparedIndividual();
  expect(() => readBookOverlap({ ...other, overlap: book }, job, book.job_id)).toThrow();
  expect(() =>
    readBookOverlap(
      { ...job, overlap: book, context: { ...context, actor_sid: 'OTHER' } },
      job,
      book.job_id,
    ),
  ).toThrow();
});

it('retains a separate reason as part of generation identity without changing a manual item', () => {
  const separate = { book_job_id: book.job_id, packet_number: 1, reason: 'Separate repair' };
  const intent = {
    kind: 'generate' as const,
    expected_context: context,
    preparation_id: job.job_id,
    accepted_warning_ids: [],
    separate_request: separate,
  };
  const result = readIndividualJob(
    { ...generatedIndividual(), separate_request: separate },
    context,
  );
  expect(validIndividualIntent(intent)).toBe(true);
  expect(matchesIndividualIntent(result, intent)).toBe(true);
  expect(result.pdf!.packets[0].qty).toBe(3);
  expect(
    matchesIndividualIntent(result, {
      ...intent,
      separate_request: { ...separate, reason: 'Another' },
    }),
  ).toBe(false);
  for (const change of [{ packet_number: 0 }, { reason: ' ' }, { reason: 'A\nB' }, { qty: 2 }])
    expect(validIndividualIntent({ ...intent, separate_request: { ...separate, ...change } })).toBe(
      false,
    );
  expect(() => readIndividualJob({ ...job, separate_request: separate }, context)).toThrow();
});
