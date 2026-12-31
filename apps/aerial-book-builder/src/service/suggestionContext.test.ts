import { describe, expect, it } from 'vitest';
import { suggestionContext, suggestionText } from './suggestionContext';

describe('suggestion context', () => {
  it('only accepts approved labels and numeric running versions', () => {
    expect(suggestionContext('quotes', '2.7.4', true)).toBe(
      'Supplier Quotes, comparison · Companion 2.7.4',
    );
    expect(suggestionContext('books', '2.7.4', true)).toBe('Book Builder · Companion 2.7.4');
    expect(suggestionContext('inventory', '2.7.4+private')).toBe('Inventory');
    expect(suggestionContext('reports', '2.7.4\nprivate')).toBe('Production Reports');
    expect(suggestionContext('unknown value' as 'quotes', '2.7.4')).toBe('');
    expect(suggestionContext('constructor' as 'inventory', '2.7.4')).toBe('');
  });

  it('allows a prior area, role and task but no record values, URLs or other labels', () => {
    expect(
      suggestionContext('settings', '2.7.4', false, {
        previous: 'books',
        role: 'Operator',
        section: 'users',
        work: 'draft',
        task: 'edit',
      }),
    ).toBe(
      'Settings, Users · Companion 2.7.4 · Operator · From Book Builder · Draft open · Creating or editing',
    );
    const unsafe = 'private account #123' as never;
    expect(
      suggestionContext('books', undefined, false, {
        previous: unsafe,
        role: unsafe,
        section: unsafe,
        work: unsafe,
        task: unsafe,
      }),
    ).toBe('Book Builder');
    expect(
      suggestionContext('settings', undefined, false, {
        previous: 'settings',
        section: 'constructor' as never,
        task: '__proto__' as never,
      }),
    ).toBe('Settings');
  });

  it('counts the preview only when opted in and always requires a message', () => {
    const context = 'Book Builder · Companion 2.7.4';
    expect(suggestionText('  Suggestion  ', '')).toEqual({
      text: 'Suggestion',
      length: 10,
      valid: true,
    });
    expect(suggestionText('  Suggestion  ', context).text).toBe(context + '\n\nSuggestion');
    expect(suggestionText('  ', context).valid).toBe(false);
    expect(suggestionText('😀'.repeat(4000), '').valid).toBe(true);
    expect(suggestionText('😀'.repeat(4000), context).valid).toBe(false);
  });
});
