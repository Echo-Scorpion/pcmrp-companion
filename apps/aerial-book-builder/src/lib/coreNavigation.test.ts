import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { TopNav } from '../components/TopNav';
import { QuantityCell } from '../components/QuantityCell';
import { CORE_HOME, resolveCorePath } from './coreNavigation';

describe('Production Core entry points', () => {
  it('does not restore retired modules from saved preferences', () => {
    for (const route of [
      '/daily-start',
      '/schedule/overview',
      '/reports',
      '/inventory/cycle-count',
      '//example.com',
      null,
    ]) {
      expect(resolveCorePath(route)).toBe(CORE_HOME);
    }
    expect(resolveCorePath('/inventory?search=FRAME')).toBe('/inventory?search=FRAME');
  });

  it('offers exactly the five core workflows', () => {
    const markup = renderToStaticMarkup(
      createElement(MemoryRouter, { initialEntries: [CORE_HOME] }, createElement(TopNav)),
    );
    expect(markup.match(/role="tab"/g)).toHaveLength(5);
    expect(markup.match(/aria-controls="core-module-panel"/g)).toHaveLength(5);
    expect(markup.match(/tabindex="0"/gi)).toHaveLength(1);
    expect(markup.match(/tabindex="-1"/gi)).toHaveLength(4);
    for (const label of [
      'Book Builder',
      'Production Orders',
      'Work Orders',
      'Inventory',
      'Drawings',
    ])
      expect(markup).toContain(`aria-label="${label}"`);
    expect(markup).not.toMatch(/Daily Start|Dashboard|Purchasing|Schedule|Cycle Count/);
  });

  it('shows effective inventory balances without an edit control', () => {
    const markup = renderToStaticMarkup(
      createElement(QuantityCell, { label: 'Stores', value: 10, effectiveValue: 7 }),
    );
    expect(markup).toContain('Stores: 7');
    expect(markup).toContain('-3');
    expect(markup).not.toMatch(/button|input|select|Click to edit/);
  });
});
