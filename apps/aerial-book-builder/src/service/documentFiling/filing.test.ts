import { expect, it } from 'vitest';
import { folderChoices, childFolder, nextDocumentNumber, publicationType } from './filing';

it('shows one level of folders and searches all descendants including their parent names', () => {
  const folders = ['Forming › Tools', 'Plant › Tools', 'Plant › Mill › Fixtures', 'Plant', 'Store'];
  expect(folderChoices(folders, '', '')).toEqual(['Forming', 'Plant', 'Store']);
  expect(folderChoices(folders, 'Plant', '')).toEqual(['Plant › Mill', 'Plant › Tools']);
  expect(folderChoices(folders, '', 'TOol')).toEqual(['Forming › Tools', 'Plant › Tools']);
  expect(folderChoices(folders, 'Plant', 'fix')).toEqual(['Plant › Mill › Fixtures']);
  expect(childFolder('Plant', ' press ', folders)).toBe('Plant › press');
  for (const name of [
    '..',
    'TOOLS',
    'Root/Path',
    'a'.repeat(56),
    'www.example.invalid',
    'Part › Check',
  ])
    expect(childFolder('Plant', name, folders)).toBeUndefined();
});

it('supplies unused batch numbers without stealing values from filenames or replacing custom labels', () => {
  expect(nextDocumentNumber('DOC-000009', ['DOC-000009', 'doc-000010'])).toBe('DOC-000011');
  expect(nextDocumentNumber('DOC-999999', ['DOC-999999'])).toBe('DOC-1000000');
  expect(nextDocumentNumber(undefined, [])).toBeUndefined();
  expect(publicationType({ kind: 'drawing' })).toBe('Drawing');
  expect(
    publicationType({
      kind: 'drawing',
      document_type: { id: 'drawing', name: 'Part print', kind: 'drawing' },
    }),
  ).toBe('Part print');
});
