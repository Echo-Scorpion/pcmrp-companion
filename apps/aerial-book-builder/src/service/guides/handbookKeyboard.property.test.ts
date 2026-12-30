import { expect, it } from 'vitest';
import { guideKey } from './guideKeys';

it('only intended Help shortcuts consume keys across fields, results, modifiers and composition', () => {
  const keys = [
    '/',
    'k',
    'K',
    'Enter',
    'ArrowDown',
    'ArrowUp',
    'ArrowLeft',
    'ArrowRight',
    'Home',
    'End',
    'Escape',
    'Tab',
    ' ',
    'Backspace',
    'F1',
  ];
  const sources = ['query', 'field', 'result', 'other'] as const;
  const plain = {
    query: ['Enter open', 'ArrowDown next'],
    result: ['/ search', 'ArrowDown next', 'ArrowUp previous', 'Home first', 'End last'],
    field: [],
    other: ['/ search'],
  };
  for (const source of sources) {
    for (let mask = 0; mask < 32; mask++) {
      const flags = {
        ctrlKey: !!(mask & 1),
        metaKey: !!(mask & 2),
        altKey: !!(mask & 4),
        shiftKey: !!(mask & 8),
        isComposing: !!(mask & 16),
      };
      const taken = keys.flatMap((key) => {
        const action = guideKey({ ...flags, key }, source);
        return action ? [key + ' ' + action] : [];
      });
      // A positive list exposes accidental captures such as slash inside
      // a caption search, Enter during composition, and modified arrows.
      const expected = mask === 0 ? plain[source] : mask < 4 ? ['k search', 'K search'] : [];
      expect(taken, source + ' / ' + JSON.stringify(flags)).toEqual(expected);
    }
  }
});
