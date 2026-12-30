import { expect, it } from 'vitest';
import { uiText } from './interfaceLanguage';
import { issueText, UiFailure } from './interfaceLanguage/issue';
import type { ProcedureContent, ProcedureTranslation } from './generated/types.gen';
import { readTranslation, translationBook } from './sopTranslation';
import { alignTranslation } from './sopAuthor';

const content: ProcedureContent = {
  procedure_id: 'QA-123',
  title: 'Check the line',
  station: 'Fixture A',
  language: 'en',
  requires_reverification: true,
  revision_note: 'Training',
  steps: [
    {
      title: 'Inspect',
      instruction: 'Check the mark',
      expected: 'One line',
      warning: 'Stop if missing',
      fields: [{ label: 'Why', text: 'Avoid errors' }],
      photo: { data: 'abc', mime: 'image/png', alt: 'Mark' },
      check: { kind: 'choice', options: ['Blue', 'Green'] },
    },
  ],
};
const target: ProcedureTranslation = {
  language: 'es',
  title: '',
  steps: [alignTranslation({}, content.steps[0])],
};
async function translated() {
  const file = await translationBook(content, target);
  return file.sheets.map((sheet) => ({
    name: sheet.name,
    rows: [
      sheet.columns.map(String),
      ...sheet.rows.map((row) =>
        row.map((cell, index) =>
          sheet.name === 'Translate' && index === 3 ? 'ES ' + row[2] : String(cell ?? ''),
        ),
      ),
    ],
  }));
}
it('brings back titles, warnings, fields, captions and choice labels without changing the approved options', async () => {
  const result = await readTranslation(content, target, await translated());
  expect(result.steps[0]).toMatchObject({
    title: 'ES Inspect',
    warning: 'ES Stop if missing',
    fields: [{ label: 'ES Why', text: 'ES Avoid errors' }],
    captions: ['ES Mark'],
    choices: ['ES Blue', 'ES Green'],
  });
  expect(content.steps[0].check?.options).toEqual(['Blue', 'Green']);
  expect(target.title).toBe('');
});
it('localizes workbook diagnostics with the literal source field and exact row', async () => {
  const file = await translated();
  const rows = file.find((sheet) => sheet.name === 'Translate')!.rows;
  const at = rows.findIndex((row) => row[2] === 'Stop if missing');
  rows[at][3] = '';
  const issue = await readTranslation(content, target, file).catch((error: unknown) => error);
  expect(issue).toBeInstanceOf(UiFailure);
  if (issue instanceof UiFailure) {
    expect(issueText(issue, uiText('es'))).toContain(
      'Warning · escriba de 1 a 1200 caracteres en la fila ' + (at + 1) + '.',
    );
    expect(issueText(issue, uiText('en'))).toContain(
      'Warning · enter 1 to 1200 characters on row ' + (at + 1) + '.',
    );
  }
});

it('rejects a changed source, wrong language, changed rows and missing warnings before replacing any text', async () => {
  const file = await translated();
  const changed = structuredClone(content);
  changed.steps[0].critical = true;
  await expect(readTranslation(changed, target, file)).rejects.toThrow('source');
  await expect(readTranslation(content, { ...target, language: 'fr' }, file)).rejects.toThrow(
    'language',
  );
  const cells = file.find((sheet) => sheet.name === 'Translate')!.rows;
  cells.find((row) => row[2] === 'Stop if missing')![3] = '';
  await expect(readTranslation(content, target, file)).rejects.toThrow('Warning');
  cells.pop();
  await expect(readTranslation(content, target, file)).rejects.toThrow('rows');
});
