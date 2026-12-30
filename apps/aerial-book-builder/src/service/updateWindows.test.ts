import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { sidecarCall } from '../hooks/useSidecar';
import { UpdateWindowList } from './UpdateWindowList';
import { readOpenWindows, returnToWindow } from './updateWindows';

vi.mock('../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const call = vi.mocked(sidecarCall);
afterEach(() => call.mockReset());
const own = { current: true, mode: 'service' as const, token: '0123456789abcde0' };
const practice = { current: false, mode: 'practice' as const, token: '0123456789abcde1' };

it('lists both regular and Practice sessions without exposing identifiers, captions or a close action', async () => {
  call.mockResolvedValueOnce([own, practice]);
  const windows = await readOpenWindows();
  const html = renderToStaticMarkup(
    createElement(UpdateWindowList, { windows: windows!, onReturn: () => {} }),
  );
  expect(html).toContain('Companion');
  expect(html).toContain('UTEM-Practice');
  expect(html).toContain('This window');
  expect(html).toContain('Return to UTEM-Practice');
  expect(html).not.toContain(practice.token);
  expect(html).not.toContain('Close');
  expect(call.mock.calls).toEqual([['service.desktop.update-windows', {}]]);
});
it.each([
  [[]],
  [[own, own]],
  [[practice]],
  [[own, { ...practice, current: true }]],
  [[own, { ...practice, mode: 'unknown' }]],
  [[own, { ...practice, token: own.token }]],
  [[own, { ...practice, caption: 'private document title' }]],
  [[own, { ...practice, token: '0000000000000000' }]],
  [Array(33).fill(own)],
])('keeps only the general advice on an unverifiable list %j', async (value) => {
  call.mockResolvedValueOnce(value);
  expect(await readOpenWindows()).toBeNull();
});
it('returns to the requested window only and reports a failed focus without a retry', async () => {
  call.mockResolvedValueOnce(false);
  expect(await returnToWindow(practice)).toBe(false);
  expect(await returnToWindow(own)).toBe(false);
  expect(call.mock.calls).toEqual([
    ['service.desktop.focus-update-window', { token: practice.token }],
  ]);
});
