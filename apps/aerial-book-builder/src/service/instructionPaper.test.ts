import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { ProcedureResponse, ProcedureStep, SopPaper } from './generated/types.gen';
import { IllustratedStep, ProcedureSheet } from './ProcedureSheet';
import { RevisionDetails } from './RevisionDetails';
import { checkCover, printLayout } from './sopCoverWork';
import { compareContent } from './procedureComparison/comparison';
import { PrintReview } from './procedurePaper/PrintReview';
import { SopPaperSettings } from './SopPaperSettings';
import { StationFaces } from './procedurePaper/StationCards';
import { stationAllowed } from './procedurePaper/stationAllowed';
import { paperFinish } from './instructionPaper';

const step: ProcedureStep = {
  title: 'Measure',
  instruction: 'Read the gauge.',
  expected: 'Left edge visible',
  photo: { mime: 'image/png', data: 'AAAA', alt: 'Face of the gauge' },
};

function approved(paper?: SopPaper): ProcedureResponse {
  const common = {
    procedure_id: 'CHK-1',
    title: 'Inspect the clip',
    station: 'Packing',
    operation: null,
    part_number: null,
    requires_reverification: false,
    revision_note: 'Changed fixture',
  };
  const selected = {
    ...common,
    revision: '3',
    status: 'approved' as const,
    languages: ['en'],
    changed_at: '2026-12-22',
    approvals: 1,
    signoffs: 1,
  };
  return {
    contract: 'companion-v1',
    context: {
      instance_id: '11111111-1111-4111-8111-111111111111',
      actor_sid: 'S-1-5-21-1-2-3-1001',
    },
    selected,
    current: selected,
    latest: selected,
    content: { ...common, language: 'en', steps: [step, step, step], paper },
    grid: ['111', '101', '111'],
    held: false,
    author: null,
    reviews: [],
    history: [selected],
    next_offset: null,
  };
}

it('shows the original date and the selected revision dates on screen and on approved sheets', () => {
  const detail = {
    ...approved({ full_images: true }),
    raised_on: '2025-11-12',
    saved_on: '2026-12-21',
  };
  const sheet = renderToStaticMarkup(createElement(ProcedureSheet, { detail, language: 'en' }));
  const screen = renderToStaticMarkup(createElement(RevisionDetails, { detail, language: 'en' }));
  for (const copy of [sheet, screen]) {
    expect(copy).toContain('Date raised 2025-11-12');
    expect(copy).toContain('Revision saved 2026-12-21');
    expect(copy).toContain('Approved 2026-12-22');
    expect(copy).toContain('Changed fixture');
  }
  expect(sheet).toContain('data-large="true"');
  expect(
    renderToStaticMarkup(createElement(RevisionDetails, { detail, language: 'es' })),
  ).toContain('Fecha de creación 2025-11-12');
  const olderService = renderToStaticMarkup(
    createElement(RevisionDetails, { detail: approved(), language: 'en' }),
  );
  expect(olderService).not.toMatch(/Date raised|Revision saved|undefined/);
});

it('keeps signer decisions in the authorized review while the sheet shows counts and UTC dates', () => {
  const detail = approved();
  detail.selected = {
    ...detail.selected,
    review_on: '2027-01-03',
    approvals: 2,
    signoffs: 2,
    changed_at: '2026-12-21T23:35:00-06:00',
  };
  detail.reviews = ['Alex West', 'Jordan Lee'].map((reviewer_name, n) => ({
    reviewer_name,
    reviewer: 'private identifier ' + n,
    decision: n === 0 ? 'reviewing' : 'approved',
    reviewed_at: detail.selected.changed_at,
    note: 'Private review note',
  }));
  const screen = (supervise: boolean) =>
    renderToStaticMarkup(createElement(RevisionDetails, { detail, language: 'en', supervise }));
  const sheet = renderToStaticMarkup(createElement(ProcedureSheet, { detail, language: 'en' }));
  expect(screen(true)).toContain('Alex West');
  expect(screen(true)).toContain('Jordan Lee');
  for (const output of [screen(true), screen(false), sheet]) {
    expect(output).toContain('Review by 2027-01-03');
    expect(output).toContain('Signatures 2/2');
    expect(output).not.toMatch(/private identifier|Private review note|2026-12-21/);
  }
  expect(sheet + screen(false)).not.toMatch(/Alex West|Jordan Lee/);
});

it('prints the approved mark and repeatable identity on a cover and both step groups, never a batch logo', () => {
  const original = approved({
    brand: { name: 'Depot <North>', logo: { ...step.photo!, alt: 'Blue clip' } },
  });
  const html = renderToStaticMarkup(
    createElement(ProcedureSheet, {
      detail: original,
      language: 'en',
      paper: {
        cover: true,
        steps_per_page: 2,
        header_colour: '#ffd722',
        footer_colour: '#143955',
        border_colour: '#7f255a',
        brand: { name: 'Wrong site' },
      },
    }),
  );
  expect(html.match(/Depot &lt;North&gt;/g)).toHaveLength(3);
  expect(html.match(/alt="Blue clip"/g)).toHaveLength(3);
  expect(html).not.toMatch(/Wrong site|alt="UTEM"/);
  expect(html.match(/<tfoot>.*?CHK-1.*?Revision 3.*?2026-12-22.*?<\/tfoot>/gs)).toHaveLength(3);
  expect(html).toContain('--sop-header:#ffd722');
  expect(html).toContain('--sop-header-text:black');
  expect(html).toContain('--sop-footer-text:white');
  expect(html).toContain('--sop-border:#7f255a');
});

it('opens the approved image at full width during a check while keeping its zoom and caption', () => {
  const view = (fullImages: boolean) =>
    renderToStaticMarkup(
      createElement(IllustratedStep, { step, language: 'en', index: 0, fullImages }),
    );
  expect(view(true)).toContain('data-full-images="true"');
  expect(view(false)).not.toContain('data-full-images="true"');
  expect(view(true)).toContain('class="sop-zoom"');
  expect(view(true)).toContain('alt="Face of the gauge"');
  expect(view(true)).toContain('Read the gauge.');
});

it('allows batch layout choices without copying the first department’s identity or task instructions', () => {
  const settings = printLayout({
    brand: { name: 'Depot' },
    cards: { pending_note: 'Call dock 3' },
    header_colour: '#336666',
    steps_per_page: 6,
    full_images: true,
  });
  expect(settings).toEqual({ header_colour: '#336666', steps_per_page: 6, full_images: true });
});

it('offers colors and layout for a print run and requires a draft to change identity or card instructions', () => {
  const draft = approved({
    brand: { name: 'Depot' },
    header_colour: '#ffdd22',
    header_text: 'white',
    footer_colour: '#228800',
    cards: { pending_note: 'Ask for a gauge', passed_first: true },
  }).content;
  const form = (editing: boolean) =>
    renderToStaticMarkup(
      createElement(SopPaperSettings, {
        paper: draft.paper,
        draft: editing ? draft : undefined,
        change: () => {},
        reading: () => {},
      }),
    );
  for (const choice of [
    'Header background',
    'Footer background',
    'Border color',
    'Header text',
    'Footer text',
  ]) {
    expect(form(false)).toContain(choice);
  }
  expect(form(false)).toContain('Using black');
  for (const field of [
    'Company name',
    'Company logo',
    'Pending label',
    'Passed label',
    'Ask for a gauge',
  ]) {
    expect(form(true)).toContain(field);
    expect(form(false)).not.toContain(field);
  }
});

it('uses the same approved SOP code on both faces, independent of color, order and pending instructions', () => {
  const detail = approved({
    cards: {
      passed_first: true,
      passed_label: 'Cleared',
      passed_colour: '#002244',
      passed_text: '#ffdd77',
      pending_label: 'CHECK',
      pending_colour: '#ffdd22',
      pending_text: '#fffcca',
      pending_note: 'Call <Dock 3>',
    },
  });
  const html = renderToStaticMarkup(
    createElement(StationFaces, { detail, language: 'en', size: 'small' }),
  );
  expect(html.indexOf('Cleared')).toBeLessThan(html.indexOf('CHECK'));
  expect(html).toContain('Pending or failed');
  expect(html).toContain('Passed');
  expect(html).toContain('--face:#002244;--face-text:#ffdd77');
  expect(html).toContain('--face:#ffdd22;--face-text:#000000');
  expect(html.match(/Call &lt;Dock 3&gt;/g)).toHaveLength(1);
  expect(html.match(/aria-label="SOP\/CHK-1"/g)).toHaveLength(2);
  expect(html.match(/fill="#fff"/g)).toHaveLength(2);
  expect(html.match(/Revision 3/g)).toHaveLength(2);
  expect(html).toContain('Inspect the clip');
  expect(html).not.toContain('TASK/');
});

it('offers reusable station cards only for an approved, current, printable, unheld procedure', () => {
  const detail = approved();
  expect(stationAllowed(detail)).toBe(true);
  expect(stationAllowed({ ...detail, held: true })).toBe(false);
  expect(stationAllowed({ ...detail, reader_print: false })).toBe(false);
  expect(stationAllowed({ ...detail, links_changed: [{ procedure_id: 'A', revision: '4' }] })).toBe(
    false,
  );
  expect(stationAllowed({ ...detail, current: { ...detail.selected, revision: '4' } })).toBe(false);
  expect(stationAllowed({ ...detail, selected: { ...detail.selected, status: 'draft' } })).toBe(
    false,
  );
});

it('requires a readable logo description and labels before submitting a revision', () => {
  expect(checkCover(approved({ brand: { logo: { ...step.photo!, alt: ' ' } } }).content)).toMatch(
    /logo/i,
  );
  expect(checkCover(approved({ cards: { pending_note: 'A\u202eB' } }).content)).toMatch(/pending/i);
  expect(checkCover(approved({ brand: {} }).content)).toBeNull();
});

it('shows the supervisor the mark, card prompts and visible style changes without exposing logo bytes', () => {
  const brand = { name: 'Bay', logo: { ...step.photo!, alt: 'Depot mark' } };
  const first = approved({ brand });
  const second = approved({
    brand: { name: 'Depot', logo: { ...brand.logo, data: 'BBBB' } },
    header_colour: '#ff7777',
    cards: { passed_label: 'Complete', pending_note: 'Call lead', passed_first: true },
  });
  const diff = compareContent(first.content, second.content).details;
  expect(diff.map((d) => d.field)).toEqual(
    expect.arrayContaining([
      'Company name',
      'Company logo',
      'Header background',
      'Pending message',
      'Passed label',
      'Passed side first',
    ]),
  );
  expect(JSON.stringify(diff)).not.toMatch(/AAAA|BBBB/);
  const html = renderToStaticMarkup(createElement(PrintReview, { paper: second.content.paper }));
  expect(html).toContain('Depot mark');
  expect(html).toContain('Call lead');
  expect(html).toContain('Complete');
  expect(html).toContain('#ff7777');
});

it('identifies the saved ink and border on a tracked PDF without changing the legacy finish', () => {
  expect(paperFinish({ colour: 'teal' })).toBe('teal');
  expect(
    paperFinish({
      header_colour: '#ffe611',
      header_text: 'white',
      footer_colour: '#001144',
      border_colour: '#772255',
    }),
  ).toBe('Header #ffe611 with black text · Footer #001144 with white text · Border #772255');
});

it.each([2, 4, 6] as const)('keeps all seven steps in order with up to %i per group', (count) => {
  const detail = approved({ steps_per_page: count, orientation: 'landscape', brand: {} });
  detail.content.steps = Array.from({ length: 7 }, (_, i) => ({
    ...step,
    title: 'Check ' + (i + 1),
  }));
  const html = renderToStaticMarkup(createElement(ProcedureSheet, { detail, language: 'en' }));
  expect(html).toContain('data-orientation="landscape"');
  expect(html).not.toContain('alt="UTEM"');
  const groups = html.split('class="sop-leaf"').slice(1);
  expect(groups).toHaveLength(Math.ceil(7 / count));
  for (const [i, group] of groups.entries()) {
    expect(group.match(/<h3[^>]*>Check [1-7]<\/h3>/g)).toHaveLength(Math.min(count, 7 - count * i));
  }
  expect(
    [...html.matchAll(/<h3[^>]*>Check ([1-7])<\/h3>/g)].map((match) => match[1]).join(''),
  ).toBe('1234567');
});
