import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { UserAccessResponse } from '../generated/types.gen';
import { guideAccessFor } from './guideAccess';
import { GuideArticle } from './GuideArticle';
import { catalogFor, type GuideCatalog } from './guideCatalog';
import { searchShelf } from './searchShelf';
import { recording } from './recordings';

function reader(enabled: boolean, supervised: boolean) {
  const access: UserAccessResponse = {
    contract: 'companion-v1',
    context: { instance_id: 'test', actor_sid: 'reader' },
    role: 'Operator',
    permissions: {
      assign_part_types: false,
      manage_part_types: false,
      manage_users: false,
      submit_suggestions: false,
      purchasing: false,
    },
    systems: {
      revision: '1',
      enabled: enabled ? ['skills'] : [],
      supervised: supervised ? ['skills'] : [],
    },
  };
  return catalogFor(guideAccessFor(access), access);
}

const supervisor = reader(true, true);
const learner = reader(true, false);
const disabled = [reader(false, false), reader(false, true)];

function search(catalog: GuideCatalog, query: string, shelf: 'manual' | 'home' = 'manual') {
  return searchShelf(catalog, {
    shelf,
    query,
    current: 'inventory',
    filter: '',
    goal: '',
    complete: new Set(),
    review: new Set(),
  });
}

// The controls and decision points come from the three shop workflows. Keywords
// alone must not pass for instructions, and a handoff is not a completed save.
const journeys = [
  {
    queries: ['private course link', 'email a training link', 'text a learner a link'],
    heading: /link/i,
    actions: /course link.*create link.*open draft/i,
    safety: [
      /windows/i,
      /recipient|right (?:person|learner)/i,
      /copy private link/i,
      /nothing .*sent|does not send|has not sent|send .*app|send .*yourself|draft only/i,
    ],
    result: /draft|learner|recipient|sent/i,
  },
  {
    queries: ['sign on a phone or tablet', 'two signatures on a phone', 'pair a tablet'],
    heading: /phone|tablet|signature/i,
    actions:
      /make phone code.*send both signatures.*check phone.*verif\w* .*evidence.*record assessment/i,
    safety: [/(?:match|compare|check).*code/i, /trainer/i, /operator/i],
    result: /saved|recorded|training record|reopen/i,
  },
  {
    queries: ['upload certificates', 'match training PDFs', 'attach several certificates'],
    heading: /certificate|pdf/i,
    actions: /choose pdfs.*review pdf.*reviewed.*attach reviewed pdfs/i,
    safety: [
      /choose a training record/i,
      /employee (?:id|number|code)/i,
      /skill/i,
      /duplicate|same assessment twice|already on file|no match/i,
    ],
    result: /attached|on file|unchanged|same (?:grade|level)/i,
  },
];

const cases = journeys.flatMap((job) => job.queries.map((query) => ({ ...job, query })));

it.each(cases)('Skills Help teaches the supervisor job for "$query"', (job) => {
  const guide = search(supervisor, job.query).first;
  expect(guide?.page).toBe('skills');
  if (!guide) throw Error(job.query);
  const pasted = '  ' + job.query.toUpperCase().replaceAll(' ', '  ') + '?';
  expect(search(supervisor, pasted, 'home').examples[0]?.id).toBe(guide.id);

  const html = renderToStaticMarkup(
    createElement(GuideArticle, {
      reader: { current: null },
      guide,
      catalog: supervisor,
      watch: false,
      complete: false,
      review: false,
      temporary: true,
      back: () => {},
      dismiss: () => {},
      toggle: () => {},
      open: () => {},
      remember: () => {},
    }),
  );
  expect(html.match(/<h2\b[^>]*>([^<]+)<\/h2>/)?.[1]).toMatch(job.heading);
  expect(html).toMatch(/<h3>Worked example<\/h3>\s*<p>\S/);
  const steps = guide.steps.flat().join(' ').replaceAll('**', '').replace(/\s+/g, ' ');
  expect(steps).toMatch(job.actions);
  for (const safeguard of job.safety) expect(steps + ' ' + guide.outcome).toMatch(safeguard);
  const answer = html.match(/<h3>Check your result<\/h3>\s*<p>(.*?)<\/p>/s)?.[1];
  expect(answer).toMatch(job.result);

  for (const restricted of [learner, ...disabled]) {
    expect(restricted.byId.has(guide.id)).toBe(false);
    expect(search(restricted, job.query).items.some((hit) => hit.id === guide.id)).toBe(false);
  }
});

it('connects all three supervisor jobs to the same full training example without offering it to other readers', () => {
  const lesson = 'course-training-records';
  const example = supervisor.byId.get(lesson);
  expect(example?.course?.chapters.map((chapter) => chapter.title)).toEqual([
    'Share one private lesson',
    'Review the result together',
    'Collect two signatures',
    'Save the assessment',
    'Check five certificate files',
    'Match and retry the right record',
  ]);
  const clip = recording(lesson);
  expect(clip?.duration).toBeGreaterThanOrEqual(300);
  expect(clip?.chapters.length).toBe(70);
  for (const query of cases) {
    const article = search(supervisor, query.query).first;
    expect(article?.related).toContain(lesson);
  }
  for (const restricted of [learner, ...disabled]) expect(restricted.byId.has(lesson)).toBe(false);
});

it('keeps exactly the two personal Skills chapters for a learner, across all grant combinations', () => {
  const titles = [
    'Open a training slip and sign your own work',
    'Return to your unfinished lesson from Shop reminders',
  ];
  const skills = (catalog: GuideCatalog) =>
    catalog.manual.filter((chapter) => chapter.page === 'skills').map((chapter) => chapter.title);
  for (const enabled of [false, true]) {
    for (const supervised of [false, true]) {
      const visible = skills(reader(enabled, supervised));
      if (!enabled) expect(visible).toEqual([]);
      else if (!supervised) expect(visible.sort()).toEqual(titles);
      else expect(visible).toEqual(expect.arrayContaining(titles));
    }
  }
});

it('Skills Help keeps personal training after supervision ends but hides it when disabled', () => {
  const personal = search(learner, 'sign my training slip').first;
  expect(personal?.page).toBe('skills');
  if (!personal) throw Error('Missing learner instructions');
  expect(supervisor.byId.has(personal.id)).toBe(true);
  for (const off of disabled) expect(off.byId.has(personal.id)).toBe(false);
});
