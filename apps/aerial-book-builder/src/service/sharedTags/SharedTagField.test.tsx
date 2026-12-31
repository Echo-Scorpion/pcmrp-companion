import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { SharedTagField } from './SharedTagField';
import { validTagSettings } from './selection';

const settings = { revision: '2', choices: ['Café', 'Drawing'], allow_new: false };

it('lets employees retain and remove existing labels without inventing new ones in list-only mode', () => {
  const field = (allow_new: boolean) =>
    renderToStaticMarkup(
      <SharedTagField
        label="Tags"
        value={'Vintage,Cafe\u0301'}
        supplied={{ ...settings, allow_new }}
        change={vi.fn()}
      />,
    );
  const strict = field(false);
  expect(strict).toContain('Remove tag Vintage');
  expect(strict).not.toContain('<input');
  expect(strict).not.toContain('<option value="Café"');
  expect(strict).toContain('<option value="Drawing"');
  expect(field(true)).toContain('<input');
});

it('checks phone settings before offering choices while accepting previous services', () => {
  for (const valid of [settings, undefined, null, { ...settings, choices: [] }])
    expect(validTagSettings(valid)).toBe(true);
  for (const changes of [
    { revision: '01' },
    { allow_new: 'false' },
    { choices: ['A', 'a'] },
    { choices: ['A|B'] },
    { choices: ['A/B'] },
    { choices: ['www.example.invalid'] },
    { choices: ['Site\\Bin'] },
    { choices: ['  '] },
    { choices: ['a'.repeat(29)] },
    { choices: [null] },
    { choices: ['Café', 'CAFE\u0301'] },
  ])
    expect(validTagSettings({ ...settings, ...changes })).toBe(false);
});
