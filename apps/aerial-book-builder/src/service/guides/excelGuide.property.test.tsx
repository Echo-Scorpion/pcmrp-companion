import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import ExcelExport from '../ExcelExport';
import history from '../changeHistory.json';
import { bomExcelCourse } from './bomExcelCourse';
import { engineering } from './handbookEngineering';
import { everyday } from './handbookEveryday';
import { workflows } from './handbookWorkflows';
import { shellLessons } from './shellLessons';

it('names the visible Excel actions in every walkthrough that asks a reader to preview', () => {
  const html = renderToStaticMarkup(
    <ExcelExport
      workbook={async () => {
        throw new Error('Rendering must not save');
      }}
    />,
  );
  // Read what a sighted user can match, independently of the longer accessible names.
  const labels = [...html.matchAll(/<button\b[^>]*>(.*?)<\/button>/gs)].map(([, content]) =>
    content.replace(/<[^>]*>/g, '').trim(),
  );
  expect(labels).toEqual(['Export Excel', 'Preview']);
  const [save, preview] = labels;
  const course = Object.fromEntries(bomExcelCourse.guide.steps);
  const chapters = Object.fromEntries(
    [...engineering, ...everyday, ...workflows].flatMap(({ steps }) => steps),
  );
  const lesson = shellLessons.find(({ id }) => id === 'excel-preview');
  const release = history.releases.find(({ version }) => version === '0.1.61');
  for (const [step, instruction, expected] of [
    ['four carts', course['Catch a quantity counted twice'], `**${preview}** beside **${save}**`],
    ['depth', course['Compare the first two levels'], `Open **${preview}**`],
    ['first caption', bomExcelCourse.cues.join(' '), `Select ${preview} beside ${save}`],
    ['repeat caption', bomExcelCourse.cues.join(' '), `Open ${preview} again`],
    ['practice caption', bomExcelCourse.cues.join(' '), `Reopen ${preview} for two carts`],
    ['two carts', course['Try two carts without saving another file'], `Reopen **${preview}**`],
    ['engineering', chapters['Verify the workbook'], `**${preview}** next to **${save}**`],
    ['inventory', chapters['Inspect the preview'], `**${preview}** next to **${save}**`],
    ['BOM levels', chapters['Open the parent part'], `use **${preview}** beside it`],
    ['quick lesson', lesson?.steps.map(([title]) => title).join(' '), `${preview} next to ${save}`],
    [
      'release notes',
      release?.changes.find(({ area }) => area === 'Excel')?.text,
      'Select Preview',
    ],
  ] as const) {
    expect.soft(instruction, step).toContain(expected);
  }
});
