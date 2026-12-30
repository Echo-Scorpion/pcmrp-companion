import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { LeanOwner } from '../leanClient';
import { IllustratedStep } from '../ProcedureSheet';
import { ReferenceReader } from '../SopLinked';
import { LinkedStep } from './LinkedStep';

const source = { procedure_id: 'GAUGE', revision: '6' };
const changed = [{ ...source, revision: '9' }];

it('keeps a way back without displaying protected steps when access expires or a link loops', () => {
  function frame(cycle: boolean) {
    return renderToStaticMarkup(
      createElement(ReferenceReader, {
        owner: { valid: () => cycle } as LeanOwner,
        language: 'en',
        parent: { source: cycle ? source : { procedure_id: 'INS-10', revision: '3' }, step: 2 },
        trail: [{ link: source, requested: 'en' }],
        inline: true,
        follow: () => {},
        back: () => {},
      }),
    );
  }
  expect(frame(true)).toContain('This revision is already open.');
  expect(frame(false)).toContain('Check the revision and your access');
  for (const rendered of [frame(true), frame(false)]) {
    expect(rendered).toContain('Back to my steps');
    expect(rendered).not.toContain('sop-reference-step');
    expect(rendered).not.toContain('Reference language');
  }
});

function markup(paper: boolean, language: string) {
  const reference = createElement(LinkedStep, {
    owner: {} as LeanOwner,
    parent: { source: { procedure_id: 'INS-10', revision: '3' }, step: 2 },
    source,
    language,
    changed,
    disabled: false,
  });
  return renderToStaticMarkup(
    createElement(IllustratedStep, {
      paper,
      reference,
      index: 1,
      language,
      changed,
      step: {
        title: 'Parent check',
        instruction: 'Read the mark.',
        expected: 'Mark A',
        link: source,
        check: { kind: 'pass' },
      },
    }),
  );
}

it('keeps the exact printed cross-reference and historical warning separate from interactive controls', () => {
  const paper = markup(true, 'en');
  expect(paper).toContain('REV/GAUGE/6');
  expect(paper).toContain('Revision 9');
  expect(paper).toContain('sop-handwrite');
  expect(paper).not.toContain('<button');
  const interactive = markup(false, 'en');
  expect(interactive).toContain('Read here · GAUGE · Revision 6');
  expect(interactive).toContain('Open linked procedure · GAUGE · Revision 6');
  expect(interactive).toContain('Revision 9');
  expect(interactive).not.toContain('sop-handwrite');
});
it('localizes the link controls for the station without rendering or requesting a child on initial display', () => {
  expect(markup(false, 'es')).toContain('Leer aquí · GAUGE · Revisión 6');
  expect(markup(false, 'fr')).toContain('Lire ici · GAUGE · Révision 6');
  expect(markup(false, 'fr')).not.toContain('sop-reference-step');
});
