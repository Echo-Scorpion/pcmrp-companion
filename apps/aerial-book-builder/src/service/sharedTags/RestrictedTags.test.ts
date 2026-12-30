import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { RestrictedTags } from './RestrictedTags';
import { appendRestricted } from './selection';

it('adds a selected approved label while preserving typed tags, caps and case-insensitive matches', () => {
  const next = appendRestricted([' Other ', ' ', 'Café'], 'Stock', ['Stock']);
  expect(next).toEqual(['Other', 'Café', 'Stock']);
  expect(appendRestricted(['Café'], 'CAFE\u0301', ['CAFE\u0301'])).toBeNull();
  expect(appendRestricted(['Other'], 'Any other tag', ['Stock'])).toBeNull();
  expect(appendRestricted([], 'a,b', ['a,b'])).toBeNull();
  expect(
    appendRestricted(
      Array.from({ length: 8 }, (_, i) => String(i)),
      'Stock',
      ['Stock'],
    ),
  ).toBeNull();
});

it('shows only the labels in this signed response and omits the picker for unprivileged results', () => {
  const render = (choices?: string[]) =>
    renderToStaticMarkup(
      createElement(RestrictedTags, { choices, values: ['Fixture'], change: vi.fn() }),
    );
  expect(render()).toBe('');
  expect(render([])).toBe('');
  const html = render(['Fixture', 'Inspection']);
  expect(html).toContain('Add a restricted tag');
  expect(html).toContain('Inspection');
  expect(html).not.toContain('value="Fixture"');
});
