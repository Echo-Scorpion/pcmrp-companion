import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { HistoryActor } from './HistoryActor';

describe('history labels', () => {
  const sid = 'S-1-5-21-1-2-3-1001';
  const markup = (id: string | null, name?: string | null) =>
    renderToStaticMarkup(createElement(HistoryActor, { id, name }));

  it('shows a plain name and retains the distinct audit key for employees with the same name', () => {
    expect(markup(sid, 'Ari Stone')).toContain('>Ari Stone<');
    expect(markup(sid, 'Ari Stone')).toContain('title="Account ID ' + sid + '"');
    expect(markup(sid, 'Ari Stone')).not.toBe(markup(sid + '1', 'Ari Stone'));
  });

  it('distinguishes an unknown account from redacted details and older named events', () => {
    expect(markup(sid)).toContain('>Account ending in 1001<');
    expect(markup(sid, 'OFFICE\\Jules')).toContain('>Jules<');
    expect(markup(sid, sid)).toContain('>Account ending in 1001<');
    expect(markup(null, 'Restricted reviewer')).toBe('');
    expect(markup('Practice operator', null)).toContain('>Practice operator<');
  });
});
