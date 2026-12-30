import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { ProcedureContent, ProcedureResponse, ProcedureSummary } from './generated/types.gen';
import { checkCover, coverSuggestions, printLayout, verifyCover } from './sopCoverWork';
import { SopPaperSettings } from './SopPaperSettings';
import { SopCoverEditor, SopCoverReview } from './SopCover';
import { UiLanguageContext } from './interfaceLanguage';
import { ProcedureSheet } from './ProcedureSheet';

const content: ProcedureContent = {
  procedure_id: 'INS-10',
  title: 'Inspect the left edge',
  language: 'en',
  station: 'Bay 4',
  requires_reverification: true,
  revision_note: 'Clarify the label.',
  steps: [
    {
      title: 'Identify',
      instruction: 'Face the label.',
      expected: 'Left edge visible',
      fields: [{ label: 'Tools', text: 'Gauge A' }],
      warning: 'Check the fixture.',
    },
    {
      title: 'Measure',
      instruction: 'Read the gauge.',
      expected: '12 to 14 mm',
      check: { kind: 'measure', minimum: '12', maximum: '14', unit: 'mm' },
      critical: true,
      link: { procedure_id: 'GAUGE', revision: '6' },
    },
  ],
  translations: [
    {
      language: 'es',
      title: 'Inspección',
      steps: [
        {
          title: 'Identificar',
          instruction: 'Mire la etiqueta.',
          expected: 'Borde izquierdo visible',
          warning: 'Revise el soporte.',
          fields: [{ label: 'Herramientas', text: 'Medidor A' }],
        },
        { title: 'Medir', instruction: 'Lea el medidor.', expected: '12 a 14 mm' },
      ],
    },
  ],
  paper: {
    cover: true,
    cover_notes: {
      language: 'en',
      sections: [
        { position: 1, heading: 'Purpose', text: 'Final fit check' },
        {
          position: 5,
          heading: 'Safety',
          text: 'Check the fixture.',
          quote: { step: 1, field: 'warning' },
        },
      ],
    },
  },
};

it('offers only attributed extracts from the author’s steps and never infers a role or a tool', () => {
  expect(coverSuggestions(content, 3)).toEqual([]);
  expect(coverSuggestions(content, 4)).toEqual([
    { text: 'Gauge A', quote: { step: 1, field: 'detail', label: 'Tools' } },
  ]);
  expect(coverSuggestions(content, 5)).toEqual([
    { text: 'Check the fixture.', quote: { step: 1, field: 'warning' } },
  ]);
  expect(coverSuggestions(content, 6)).toEqual([
    { text: '12 to 14 mm', quote: { step: 2, field: 'expected' } },
  ]);
  expect(coverSuggestions({ ...content, steps: [content.steps[1]] }, 4)).toEqual([]);
});

it('requires review after changing, reordering, translating or removing a quoted source', () => {
  expect(checkCover(content)).toBeNull();
  const draft = structuredClone(content);
  draft.steps.reverse();
  expect(checkCover(draft)).toContain('Safety');
  draft.steps.reverse();
  draft.steps[0].warning = 'Use the red fixture.';
  expect(checkCover(draft)).toContain('Safety');
  draft.steps = [];
  expect(checkCover(draft)).toContain('Safety');
  expect(checkCover({ ...content, language: 'fr' })).toContain('language');
  expect(checkCover({ ...content, paper: { ...content.paper, cover: false } })).toContain('cover');
  draft.paper!.cover_notes!.sections[1].quote = null;
  draft.paper!.cover_notes!.sections[1].text = 'Manual notes';
  expect(checkCover(draft)).toBeNull();
  draft.paper!.cover_notes!.sections[1].heading = 'PURPOSE ';
  expect(checkCover(draft)).toContain('different');
});

it('offers seven editable sections on drafts and read-only wording for the supervisor', () => {
  const options = { paper: content.paper, change: () => {} };
  const setup = renderToStaticMarkup(
    createElement(SopPaperSettings, { ...options, draft: content }),
  );
  for (const heading of [
    'Purpose',
    'Scope',
    'Responsibilities',
    'Equipment',
    'Safety',
    'Quality checks',
    'Records',
  ])
    expect(setup).toContain(heading);
  expect(setup).toContain('Final fit check');
  const review = renderToStaticMarkup(createElement(SopCoverReview, { content }));
  expect(review).toContain('Final fit check');
  expect(review).toContain('Check the fixture.');
  expect(review).toContain('Step 1');
  expect(review).not.toContain('textarea');
  const preview = renderToStaticMarkup(createElement(SopPaperSettings, options));
  expect(preview).not.toMatch(/Final fit check|textarea/);
});

it('localizes source references and empty section choices without changing saved cover headings', () => {
  const rendered = renderToStaticMarkup(
    createElement(
      UiLanguageContext.Provider,
      { value: 'es' },
      createElement(SopCoverEditor, { draft: content, change: () => {} }),
      createElement(SopCoverReview, { content }),
    ),
  );
  expect(rendered).toContain('Paso 1 · Advertencia');
  expect(rendered).toContain('>Alcance<');
  expect(rendered).toContain('Encabezado de la sección «Propósito»');
  expect(rendered).toContain('>Purpose<');
  expect(rendered).toContain('Check the fixture.');
});

const selected: ProcedureSummary = {
  procedure_id: content.procedure_id,
  title: content.title,
  station: content.station,
  revision: '3',
  status: 'approved',
  languages: ['en', 'es'],
  changed_at: '2026-11-02',
  revision_note: content.revision_note,
  requires_reverification: true,
  approvals: 1,
  signoffs: 1,
  operation: null,
  part_number: null,
};
const current = { ...selected, revision: '4', revision_note: 'Later limit' };
const detail: ProcedureResponse = {
  contract: 'companion-v1',
  context: {
    instance_id: '11111111-1111-4111-8111-111111111111',
    actor_sid: 'S-1-5-21-1-2-3-1001',
  },
  selected,
  content,
  current,
  latest: current,
  held: true,
  author: 'private-author',
  author_name: 'Lee Example',
  reviews: [
    {
      reviewer: 'private-reviewer',
      reviewer_name: 'Jo Example',
      decision: 'approved',
      reviewed_at: '2026-11-02',
      note: 'Fit confirmed',
    },
  ],
  history: [
    current,
    selected,
    { ...selected, revision: '2', status: 'returned', revision_note: 'Private draft' },
    { ...selected, revision: '1', revision_note: 'Initial issue' },
  ],
  next_offset: null,
  links_changed: [{ procedure_id: 'GAUGE', revision: '9' }],
  grid: ['111', '101', '111'],
  link_grids: { 'GAUGE/6': ['111', '000', '111'] },
  history_grid: ['111', '000', '111'],
};

it('keeps the specific approved cover and hold on Letter output even with another batch layout', () => {
  const paper = {
    cover: true,
    orientation: 'landscape' as const,
    watermark: 'Practice',
    cover_notes: {
      language: 'en',
      sections: [{ position: 1, heading: 'Unapproved', text: '<img src="bad">' }],
    },
  };
  const sheet = (data: ProcedureResponse, language = 'en') =>
    renderToStaticMarkup(createElement(ProcedureSheet, { detail: data, language, paper }));
  const html = sheet(detail);
  const cover = html.slice(0, html.indexOf('</table>'));
  const steps = html.slice(html.indexOf('</table>'));
  expect(steps).toContain('REV/GAUGE/6');
  expect(steps).not.toContain('SOP/GAUGE');
  expect(cover).toContain('aria-label="HISTORY/' + detail.selected.procedure_id + '"');
  expect(steps).not.toContain('HISTORY/');
  expect(sheet({ ...detail, history_grid: undefined })).not.toContain('HISTORY/');
  for (const value of [
    'landscape',
    'Practice',
    'Hold · Contact',
    'Revision 3',
    'Revision 4',
    'Initial issue',
    'Final fit check',
    'Safety',
    'Step 1',
    'Lee Example',
    'Jo Example',
    'Fit confirmed',
    'aria-label="REV/GAUGE/6"',
    'Revision 9',
    'Critical step',
  ])
    expect(cover).toContain(value);
  expect(cover).not.toMatch(
    /Private draft|Later limit|private-author|private-reviewer|Unapproved|<button/,
  );
  expect(cover.match(/<thead>.*?Hold · Contact.*?<\/thead>/s)).toBeTruthy();
  const hidden = sheet({
    ...detail,
    author_name: null,
    reviews: detail.reviews.map((item) => ({
      ...item,
      reviewer_name: null,
      reviewed_at: '2026-12-31T23:00:00-06:00',
    })),
  });
  expect(hidden).not.toMatch(/private-author|private-reviewer|2026-12-31/);
  expect(hidden).toContain('2027-01-01');
  expect(hidden).toContain('Name unavailable');
  const translated = sheet(detail, 'es');
  expect(translated).toContain('Notas');
  expect(translated).toContain('Revise el soporte.');
  expect(translated).not.toMatch(/Final fit check|Check the fixture\.|Unapproved/);
  const legacy = sheet({ ...detail, content: { ...content, paper: undefined } });
  expect(legacy).not.toMatch(/Unapproved|src="bad"|Final fit check/);
  expect(sheet({ ...detail, selected: { ...selected, status: 'draft' } })).toBe('');
});

it('requires the same author and reviewer visibility and linked codes when rechecking a copy', () => {
  expect(printLayout({ ...content.paper, cover: false, full_images: true })).toEqual({
    cover: false,
    full_images: true,
  });
  expect(() => verifyCover(detail, structuredClone(detail))).not.toThrow();
  for (const change of [
    { author: null, author_name: null, reviews: [] },
    { link_grids: {} },
    { history: [selected] },
  ])
    expect(() => verifyCover(detail, { ...detail, ...change })).toThrow(/preview/);
});

it('opens a pinned link only in the interactive copy and treats a saved heading as plain text', () => {
  const copy = structuredClone(detail);
  copy.content.paper!.cover_notes!.sections[0].heading = '<img src="bad">';
  const html = renderToStaticMarkup(
    createElement(ProcedureSheet, {
      detail: copy,
      language: 'en',
      openLink: () => {},
    }),
  );
  expect(html).toContain('Open linked procedure · REV/GAUGE/6');
  expect(html).toContain('&lt;img src=&quot;bad&quot;&gt;');
  expect(html).not.toContain('<img src="bad">');
});

it('marks only the superseded reference when two steps link different revisions of one procedure', () => {
  const copy = structuredClone(detail);
  copy.content.steps[0].link = { procedure_id: 'GAUGE', revision: '9' };
  const html = renderToStaticMarkup(
    createElement(ProcedureSheet, { detail: copy, language: 'en' }),
  );
  expect(html).toContain('REV/GAUGE/9');
  expect(html).toContain('REV/GAUGE/6');
  // One warning on the cover and one beside the old step.
  expect(html.match(/Linked procedure changed/g)).toHaveLength(2);
});
