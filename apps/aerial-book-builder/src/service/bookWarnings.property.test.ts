import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { BookDeliveryReadiness } from './BookDeliveryReadiness';
import { BookWarnings } from './BookWarnings';
import { bookWarningsAccepted } from './bookBasis';
import { bookJob } from './bookTestFixtures';
import type { BookPreparationView, IndividualProblem } from './generated/types.gen';

function render(reviewed: BookPreparationView, disabled = false) {
  return renderToStaticMarkup(
    createElement(BookWarnings, {
      reviewed,
      disabled,
      accepted: false,
      onAcceptance: () => {},
    }),
  );
}

it('keeps saved Book warnings readable with any combination of missing historical evidence', () => {
  const book = bookJob();
  const id = book.job_id;
  for (const source of [undefined, { offline: true, is_stale: true, last_load: 'unavailable' }]) {
    for (const missing_drawings of [undefined, [], ['PIN']]) {
      for (const drawing_problems of [
        undefined,
        [],
        [{ part_number: 'FRAME', filename: 'a.pdf', reason: 'file_missing' }],
      ]) {
        const reviewed = {
          ...book.reviewed,
          source,
          missing_drawings,
          drawing_problems,
          warning_ids: [id + ':drawings', id + ':source'],
        } as unknown as BookPreparationView;
        const readiness = renderToStaticMarkup(
          createElement(BookDeliveryReadiness, {
            book: { ...book, reviewed },
            active: false,
            deny: () => {},
          }),
        );
        const notice = render(reviewed);
        expect(readiness.includes('Missing count unknown')).toBe(!missing_drawings);
        expect(readiness.includes('Problem count unknown')).toBe(!drawing_problems);
        expect(readiness + notice).not.toContain('Invalid Date');
        expect(notice).toContain('I accept these warnings');
        expect(notice).toContain('Review before building');
        expect(bookWarningsAccepted(reviewed, false)).toBe(false);
        expect(bookWarningsAccepted(reviewed, true)).toBe(true);
        if (!source) expect(notice).toContain('Source details unavailable');
        if (!missing_drawings?.length && !drawing_problems?.length)
          expect(notice).toContain('Drawing details unavailable');
      }
    }
  }
});

it('preserves each Book warning occurrence across the six-row disclosure boundary and review refresh', () => {
  const reviewed = bookJob().reviewed!;
  for (const count of [0, 1, 6, 7, 35, 101]) {
    for (const disabled of [true, false]) {
      const missing_drawings = Array.from({ length: count }, (_, i) => 'PIN-' + (i % 3));
      const review = {
        ...reviewed,
        missing_drawings,
        warning_ids: count ? [reviewed.preparation_id + ':drawings'] : [],
      };
      const html = render(review, disabled);
      expect(html.includes('<details')).toBe(count > 6);
      expect(html.includes('I accept these warnings')).toBe(!!count);
      expect(html.includes('type="checkbox" disabled')).toBe(disabled && !!count);
      expect(bookWarningsAccepted(review, false)).toBe(!count);
      expect(bookWarningsAccepted(review, true)).toBe(true);
      const labels = html.replace(/<[^>]*>/g, '');
      expect(labels.match(/PIN-\d/g) ?? []).toEqual(missing_drawings);
    }
  }
});

it('explains drawing failure reasons without exposing retained paths or inventing a warning acknowledgement', () => {
  const review = bookJob().reviewed!;
  for (const reason of [
    'root_unavailable',
    'no_association',
    'custom_file_missing',
    'file_missing',
    'unreadable_file',
  ] as const) {
    const problem: IndividualProblem = {
      reason,
      filename: 'hidden/folder/FRAME.pdf',
      part_number: 'FRAME',
    };
    const html = render({
      ...review,
      drawing_problems: [problem],
      warning_ids: [review.preparation_id + ':drawings'],
    });
    expect(html).toContain('FRAME');
    expect(html).not.toContain('hidden/folder');
    expect(html).not.toContain(reason);
  }
  for (const warning_ids of [null, undefined, 'unknown']) {
    const older = { ...review, warning_ids } as unknown as BookPreparationView;
    expect(render(older)).toContain('Warning list unavailable');
    expect(bookWarningsAccepted(older, true)).toBe(false);
  }
});
