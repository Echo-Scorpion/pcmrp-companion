import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { StationScan } from './index';

it('starts as an ordinary non-submit button inside the station form, without opening a camera', () => {
  const onCode = vi.fn();
  const html = renderToStaticMarkup(createElement(StationScan, { target: 'kanban', onCode }));
  expect(html).toContain('type="button"');
  expect(html).toContain('aria-haspopup="dialog"');
  expect(html).toContain('Scan code');
  expect(html).not.toMatch(/<dialog|<video|<input|<form|submit/);
  expect(onCode).not.toHaveBeenCalled();
});
