import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { BookDeliveryReadiness } from './BookDeliveryReadiness';
import { QuoteReadiness } from './QuoteReadiness';
import type { BookWorkResponse } from './generated/types.gen';
import { SourceCheckContext } from './sourceCheck';

const context = {
  actor_sid: 'S-1-5-21-1-2-3-101',
  instance_id: '11111111-1111-4111-8111-111111111111',
};
const captured = '2026-12-16T09:15:00Z';
const checked = '2026-12-17T12:00:00Z';
const stock = {
  context,
  generation: 'a'.repeat(64),
  captured,
  unavailable: false,
  check: {
    outcome: 'unchanged' as const,
    checked_at: checked,
    last_success_at: checked,
    overdue: false,
  },
};
it('shows an old supplier catalog beside a successful stock check and keeps missing records explicit', () => {
  const quote = createElement(QuoteReadiness, {
    owner: { context, role: 'Operator' },
    parts: ['PIN', 'PLATE'],
    captures: [{ partno: 'PIN', captured_at: captured, stale: true, status: 'available' }, null],
    check: () => {},
  });
  const html = renderToStaticMarkup(
    createElement(SourceCheckContext.Provider, { value: stock }, quote),
  );
  expect(html).toContain('PCMRP checked, data unchanged');
  expect(html).toContain('1 stale');
  expect(html).toContain('1 unknown');
  expect(html).toContain(new Date(captured).toLocaleString());
  const other = renderToStaticMarkup(
    createElement(
      SourceCheckContext.Provider,
      { value: { ...stock, context: { ...context, actor_sid: context.actor_sid + '2' } } },
      quote,
    ),
  );
  expect(other).not.toContain('PCMRP checked');
  expect(other).not.toContain(context.actor_sid);
});

const freshness = { is_stale: false, offline: false, last_load: captured };
const book: BookWorkResponse = {
  contract: 'companion-v1',
  context,
  business_date: '2026-12-16',
  generation_id: stock.generation,
  policy_revision: '3',
  delivery: null,
  error: null,
  state: 'completed',
  state_revision: '1',
  job_id: 'b'.repeat(32),
  operation: 'prepare',
  reviewed: {
    planning: {
      as_of_date: '2026-12-16',
      mode: 'canonical',
      authoritative_path: 'canonical',
      freshness,
      policy_version: '3',
      snapshot_id: 'example',
      writes_permitted: false,
    },
    warning_ids: [],
    preparation_id: 'b'.repeat(32),
    root_parts: ['PIN'],
    source: freshness,
    missing_drawings: ['PIN'],
    drawing_problems: [],
  },
};
it('keeps legacy Books unknown, preserves omissions and never applies a later stock check to an older Book', () => {
  const old = renderToStaticMarkup(
    createElement(
      SourceCheckContext.Provider,
      { value: { ...stock, generation: 'b'.repeat(64) } },
      createElement(BookDeliveryReadiness, { book, active: true, deny: () => {} }),
    ),
  );
  expect(old).toContain('Drawing set unverified');
  expect(old).toContain('Missing 1');
  expect(old).not.toContain('Check drawings');
  expect(old).not.toContain('data unchanged');
  const current = renderToStaticMarkup(
    createElement(BookDeliveryReadiness, {
      book: {
        ...book,
        reviewed: {
          ...book.reviewed!,
          library: { resource_id: context.instance_id, generation_id: 'c'.repeat(64) },
        },
      },
      active: true,
      deny: () => {},
    }),
  );
  expect(current).toContain('Check drawings');
  expect(current).not.toContain('match the checked publication');
});

it('keeps a retained Book usable when the original drawing counts or capture time were omitted', () => {
  // Early Book workers omitted these fields entirely. Keep the published API strict.
  const older = JSON.parse(JSON.stringify(book)) as Record<string, unknown> & {
    reviewed: Record<string, unknown>;
  };
  delete older.reviewed.drawing_problems;
  delete older.reviewed.source;
  const read = () =>
    renderToStaticMarkup(
      createElement(BookDeliveryReadiness, {
        book: older as unknown as BookWorkResponse,
        active: true,
        deny: () => {},
      }),
    );
  expect(read()).toContain('Problem count unknown');
  expect(read()).toContain('Capture time unknown');
  expect(read()).toContain('Missing 1');
  delete older.reviewed.missing_drawings;
  expect(read()).toContain('Missing count unknown');
  expect(read()).not.toContain('match the checked publication');
});
