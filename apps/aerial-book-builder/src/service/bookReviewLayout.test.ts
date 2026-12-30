import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import BookReadiness from './BookReadiness';
import BookReviewTools from './BookReviewTools';
import type { BookWorkResponse } from './generated/types.gen';
import { context } from './reportTestFixtures';

const book: BookWorkResponse = {
  contract: 'companion-v1',
  context,
  business_date: '2026-12-16',
  generation_id: 'a'.repeat(64),
  policy_revision: '3',
  delivery: null,
  error: null,
  state: 'completed',
  state_revision: '1',
  job_id: 'b'.repeat(32),
  operation: 'prepare',
  reviewed: null,
};

it('keeps the unit readiness row above the parts when Inventory disconnects', () => {
  const html = renderToStaticMarkup(
    createElement(BookReadiness, {
      online: false,
      context,
      selection: { scope: 'sales', numbers: ['SO1'] },
      automatic: true,
      onAccessLost: () => {},
    }),
  );
  expect(html).toContain('Unit readiness');
  expect(html).toContain('Offline');
  expect(html).not.toContain('Checking Inventory');
  expect(html).toMatch(/<button[^>]*disabled/);
});

it('keeps the same review actions above the parts but pauses inspection during replacement', () => {
  function actions(canInspect: boolean) {
    const html = renderToStaticMarkup(
      createElement(BookReviewTools, {
        book,
        canInspect,
        disabled: false,
        onAccessLost: () => {},
        openReview: () => {},
      }),
    );
    return Array.from(html.matchAll(/<button([^>]*)>(.*?)<\/button>/g), ([, attributes, body]) => ({
      label: body.replace(/<[^>]+>/g, ''),
      disabled: attributes.includes('disabled'),
    }));
  }
  const ready = actions(true);
  expect(ready).toHaveLength(4);
  expect(ready.every((button) => !button.disabled)).toBe(true);
  expect(actions(false)).toEqual(ready.map(({ label }) => ({ label, disabled: true })));
});
