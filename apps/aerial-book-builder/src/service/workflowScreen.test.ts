import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { workflowScreen } from './workflowScreen';

it('shares one import with a waiting visitor and mounts only with current props', async () => {
  const view = vi.fn(({ part }: { part: string }) => createElement('b', null, part));
  const load = vi.fn(async () => ({ default: view }));
  const Screen = workflowScreen(load, 'Parts');
  expect(load).not.toHaveBeenCalled();
  await Promise.all([Screen.preload(), Screen.preload()]);
  for (const hidden of [{ active: false }, { visible: false }]) {
    expect(renderToStaticMarkup(createElement(Screen, { part: 'HIDDEN', ...hidden }))).toBe('');
  }
  expect(view).not.toHaveBeenCalled();
  expect(renderToStaticMarkup(createElement(Screen, { part: 'NEW' }))).toBe('<b>NEW</b>');
  expect(renderToStaticMarkup(createElement(Screen, { part: 'OTHER' }))).toBe('<b>OTHER</b>');
  expect(load).toHaveBeenCalledTimes(1);
});

it('lets a visitor retry a failed speculative import', async () => {
  const load = vi.fn(async () => ({ default: () => createElement('p', null, 'Visible') }));
  load.mockRejectedValueOnce(new Error('optional asset unavailable'));
  const Screen = workflowScreen(load, 'Parts');
  await Screen.preload();
  expect(renderToStaticMarkup(createElement(Screen))).toContain('Opening Parts');
  await Screen.preload();
  expect(renderToStaticMarkup(createElement(Screen))).toBe('<p>Visible</p>');
  expect(load).toHaveBeenCalledTimes(2);
});
