import { expect, it } from 'vitest';
import { systemIds, type SystemId } from '../companySystems';
import type { UserAccessResponse } from '../generated/types.gen';
import { guideAccessFor } from './guideAccess';
import { catalogFor } from './guideCatalog';
import { searchShelf } from './searchShelf';
import { sections } from './guide';
import { guides } from './library';
import { visibleGuides } from './guideVisibility';
import { chapters, goals, handbookFor } from './handbook';
import { glossaryFor, vocabulary } from './glossary';
import { lookupWords } from './handbookSearch';
import { findGuides, indexGuides } from './guideSearch';

const all = new Map(guides.map((guide) => [guide.id, guide]));
const manual = handbookFor(all, {
  ...shopAccess([...systemIds], [...systemIds]),
  role: 'Administrator',
});
const dictionary = glossaryFor(manual);
const index = indexGuides(manual, { captions: false });

it('links every example, role and term to a real task and keeps all pages teachable', () => {
  expect(manual).toHaveLength(chapters.length);
  expect(new Set(manual.map((item) => item.id)).size).toBe(manual.length);
  expect(new Set(manual.map(({ chapter }) => chapter.goal))).toEqual(new Set(Object.keys(goals)));
  expect(new Set(manual.map((item) => item.page))).toEqual(new Set(Object.keys(sections)));
  const terms = new Set(dictionary.map((entry) => entry.name));
  expect(terms.size).toBe(vocabulary.length);
  for (const chapter of chapters) {
    expect(chapter.steps.length, chapter.title).toBeGreaterThanOrEqual(3);
    expect(chapter.fix[1].length, chapter.title).toBeGreaterThan(25);
    expect(chapter.example.length, chapter.title).toBeGreaterThan(30);
    for (const id of chapter.see) expect(all.has(id), id).toBe(true);
    for (const word of chapter.words) expect(terms.has(word), word).toBe(true);
  }
});

it('finds each handbook title and distinguishes a real return from a count error', () => {
  for (const entry of manual)
    expect(findGuides(index, entry.title)[0]?.id, entry.title).toBe(entry.id);
  expect(findGuides(index, 'return count correction')[0]?.id).toBe('handbook-po-return');
  expect(findGuides(index, 'Spanish decals second panel')[0]?.id).toBe('handbook-copy-assembly');
  expect(findGuides(index, 'first day')[0]?.id).toBe('handbook-welcome');
  expect(findGuides(index, 'material limit')[0]?.id).toBe('handbook-production-report');
});

it.each([
  ['link the SharePoint folder to open Word', 'office-folder'],
  ['export BOM through level 2', 'bom-levels'],
  ['station QR photo', 'station-photo'],
  ['visitor link Live PDF', 'station-photo'],
  ['posted guide offline', 'station-photo'],
  ['batch revision ZIP', 'instruction-batch'],
  ['reuse an approved Spanish translation', 'instruction-language'],
  ['mark a photo with an arrow', 'instruction-markup'],
  ['import Word into SOP', 'instruction-files'],
  ['missed red card check', 'missed-station-check'],
  ['group training quiz', 'skills-group'],
  ['sign my training slip', 'skills-slip'],
  ['tracked paper copy placement', 'instruction-copy'],
  ['approved drawing page 2 source', 'instruction-source'],
  ['read linked procedure here', 'instruction-reference'],
  ['missing unit check draft', 'instruction-layout'],
  ['writing assistant rough notes', 'instruction-writing'],
  ['narrate my screen microphone', 'instruction-narration'],
  ['find stills from video', 'instruction-stills'],
  ['requalify affected learners', 'skills-requalify'],
  ['named matrices required level', 'skills-matrix'],
  ['observe group session', 'skills-session'],
  ['check who is affected', 'instruction-impact'],
  ['approval rules reading groups', 'instruction-rules'],
  ['turn off reader printing', 'instruction-rules'],
  ['shop reminders scheduled checks', 'check-reminders'],
  ['shop reminders my training', 'training-reminders'],
  ['partial bin refill', 'kanban-partial'],
  ['someone else added parts while I was typing', 'kanban-partial'],
  ['did my bin refill save', 'kanban-partial'],
  ['Kanban discard old entry', 'kanban-partial'],
  ['verify original save bin refill', 'kanban-partial'],
  ['supplier quote refill balance', 'kanban-quote'],
  ['search SharePoint subfolders', 'office-folder'],
  ['start controlled copy from SharePoint', 'document-intake'],
  ['share a draft review in order', 'instruction-handover'],
  ['prepare supplier email BCC', 'kanban-inquiry'],
])('finds a concrete worked example for %s', (query, slug) => {
  expect(
    findGuides(index, query)
      .slice(0, 3)
      .map((item) => item.id),
  ).toContain('handbook-' + slug);
});

it.each([
  ['editable BOM workbook', 'bom-levels', 'won’t recalculate totals or change the BOM'],
  [
    'upload several DOCX manuals',
    'upload-document',
    'Set the type to **SOP** for each Word manual',
  ],
])('finds the instructions for %s in the first three Help results', (query, slug, answer) => {
  const guide = findGuides(index, query)
    .slice(0, 3)
    .find(({ id }) => id === 'handbook-' + slug);
  expect(guide, query).toBeDefined();
  expect([guide?.outcome, ...(guide?.steps.flat() ?? [])].join(' ')).toContain(answer);
});

it('distinguishes using a code from revising a whole folder or assigning a team', () => {
  const access: UserAccessResponse = {
    contract: 'companion-v1',
    context: { actor_sid: 'lee', instance_id: 'example' },
    role: 'Operator',
    permissions: {
      assign_part_types: false,
      manage_part_types: false,
      manage_users: false,
      submit_suggestions: false,
    },
    systems: { revision: '1', enabled: ['skills', 'procedures', 'documents'], supervised: [] },
  };
  const desk = catalogFor(guideAccessFor(access), access);
  for (const example of ['station-photo', 'office-folder', 'skills-slip'])
    expect(desk.chapters.has('handbook-' + example), example).toBe(true);
  for (const example of [
    'instruction-batch',
    'instruction-language',
    'instruction-files',
    'instruction-markup',
    'skills-group',
    'missed-station-check',
  ])
    expect(desk.chapters.has('handbook-' + example), example).toBe(false);
});

it.each([
  ['What does B.O.M. mean?', 'BOM'],
  ['What is a bill of materials?', 'BOM'],
  ['P/O', 'PO'],
  ['s.o.', 'Sales order'],
  ['what does wip stand for?', 'WIP'],
  ['define reciever', 'Receiver'],
  ['request for quote', 'RFQ'],
  ['Explain a work order', 'Work Order'],
  ['what is uom', 'Stock unit'],
  ['ea', 'Stock unit'],
  ['FT', 'Stock unit'],
  ['customer PO', 'Customer PO'],
  ['how do I change a PO date?', undefined],
  ['zzxqmy', undefined],
])('explains %s without confusing tasks or short codes', (query, expected) => {
  expect(lookupWords(dictionary, query!, '').answer?.name).toBe(expected);
});

it('removes links, vocabulary and examples when a system or the original task is unavailable', () => {
  for (const system of systemIds) {
    const visible = visibleGuides([system]);
    const byId = new Map(visible.map((guide) => [guide.id, guide]));
    for (const item of handbookFor(byId)) {
      expect(byId.get(item.chapter.lesson)?.page).toBe(item.page);
      for (const link of item.related ?? []) expect(byId.has(link)).toBe(true);
    }
  }
  const basics = handbookFor(new Map(visibleGuides([]).map((guide) => [guide.id, guide])));
  const words = glossaryFor(basics);
  for (const label of ['Kanban', 'SOP', 'WIP', 'Form issue', 'Assessment']) {
    expect(lookupWords(words, label, '').answer, label).toBeUndefined();
  }
  expect(lookupWords(dictionary, 'BOM', 'sales').matches).toHaveLength(0);
  const inventory = lookupWords(dictionary, 'stock unit', 'inventory');
  expect(inventory.answer?.chapters.every((chapter) => chapter.page === 'inventory')).toBe(true);
});

const local = catalogFor([], null);
const home = (query: string) =>
  searchShelf(local, {
    shelf: 'home',
    current: 'inventory',
    goal: '',
    filter: '',
    query,
    complete: new Set(),
    review: new Set(),
  });

it.each([
  ['Printer jam', 'recovery-task-binder'],
  ['The printer jammed', 'recovery-task-binder'],
  ['Paper jam', 'recovery-task-binder'],
  ['What does BOM mean?', 'handbook-edit-bom'],
  ['First day', 'handbook-welcome'],
  ['New here', 'handbook-welcome'],
  ['Find a part', 'find-part'],
  ['My count is off', 'inventory-task-stock-recount'],
  ['How do I make a work order?', 'work-order'],
  ['How do I print a book?', 'book-print'],
])('opens the intended first answer for “%s”', (query, first) => {
  expect(home(query).first?.id).toBe(first);
});

it('offers an example for a short answer and avoids guessing on the empty home page', () => {
  expect(home('').first).toBeUndefined();
  expect(home('Find a part').examples[0]?.id).toBe('handbook-find-part');
  expect(home('I need to order parts').examples[0]?.id).toBe('handbook-po-draft');
});

it('uses the supervisor grant for each system even on an administrator account', () => {
  const access: UserAccessResponse = {
    contract: 'companion-v1',
    context: { instance_id: 'local', actor_sid: 'reader' },
    role: 'Administrator',
    permissions: {
      assign_part_types: true,
      manage_part_types: true,
      manage_users: true,
      submit_suggestions: true,
      purchasing: true,
    },
    systems: { revision: '1', enabled: ['kanban', 'dispatch'], supervised: ['dispatch'] },
  };
  const allowed = catalogFor(guideAccessFor(access), access);
  expect(allowed.chapters.has('handbook-use-kanban')).toBe(true);
  expect(allowed.chapters.has('handbook-setup-kanban')).toBe(false);
  expect(allowed.chapters.has('handbook-release-dispatch')).toBe(true);
  const changed = { ...access, systems: { ...access.systems!, supervised: [] } };
  const revoked = catalogFor(guideAccessFor(changed), changed);
  expect(revoked.chapters.has('handbook-release-dispatch')).toBe(false);
  expect(revoked.chapters.has('handbook-use-dispatch')).toBe(true);
  expect(revoked.manualIndex.some(({ guide }) => guide.id === 'handbook-release-dispatch')).toBe(
    false,
  );
});

function shopAccess(enabled: SystemId[], supervised: SystemId[] = []): UserAccessResponse {
  return {
    contract: 'companion-v1',
    context: { actor_sid: 'tester', instance_id: 'sample' },
    role: 'Operator',
    permissions: {
      assign_part_types: false,
      manage_part_types: false,
      manage_users: false,
      submit_suggestions: false,
      purchasing: false,
      prepare_purchases: false,
    },
    systems: { revision: '1', enabled, supervised },
  };
}

const shelfFor = (access: UserAccessResponse) => catalogFor(guideAccessFor(access), access);

it('shows the controlled page and supplier quote examples only when both sides of the task are available', () => {
  const access = shopAccess(['procedures', 'kanban'], ['procedures', 'kanban']);
  const sources = 'handbook-instruction-source';
  const quotes = 'handbook-kanban-quote';
  const expectVisibility = (source: boolean, quote: boolean) => {
    const shelf = shelfFor(access);
    for (const [id, visible] of [
      [sources, source],
      [quotes, quote],
      ['handbook-kanban-inquiry', quote],
    ] as const) {
      expect(shelf.chapters.has(id), id).toBe(visible);
      expect(
        shelf.manualIndex.some(({ guide }) => guide.id === id),
        id,
      ).toBe(visible);
      expect(
        shelf.words.some(({ chapters }) => chapters.some((item) => item.id === id)),
        id,
      ).toBe(visible);
    }
  };
  expectVisibility(false, false);
  access.systems!.enabled.push('documents');
  expect(shelfFor(access).chapters.has('handbook-document-intake')).toBe(false);
  access.permissions.purchasing = true;
  expectVisibility(true, false);
  access.systems!.supervised.push('documents');
  expect(shelfFor(access).chapters.has('handbook-document-intake')).toBe(true);
  access.permissions.prepare_purchases = true;
  expectVisibility(true, true);
  access.permissions.purchasing = false;
  expectVisibility(true, false);
  access.role = 'Administrator';
  access.systems!.supervised = [];
  expectVisibility(false, false);
  expect(shelfFor(access).chapters.has('handbook-document-intake')).toBe(false);
});

it('separates the station reader, supervisor and company rules on Procedures', () => {
  const access = shopAccess(['procedures']);
  const reader = ['instruction-reference', 'check-reminders'];
  const supervisor = [
    'instruction-copy',
    'instruction-impact',
    'instruction-layout',
    'instruction-stills',
    'instruction-narration',
    'instruction-writing',
    'instruction-handover',
  ];
  const allowed = (chapters: string[], visible: boolean) => {
    const shelf = shelfFor(access);
    for (const id of chapters) expect(shelf.chapters.has('handbook-' + id), id).toBe(visible);
  };
  allowed(reader, true);
  allowed(supervisor, false);
  access.systems!.supervised.push('procedures');
  allowed(supervisor, true);
  allowed(['instruction-rules'], false);
  access.role = 'Administrator';
  allowed(['instruction-rules'], true);
  access.systems!.supervised = [];
  allowed(['instruction-rules', ...supervisor], false);
  allowed(reader, true);
});

it('keeps shared team records out of the employee’s lesson list and offers personal reminders by system', () => {
  const access = shopAccess(['skills']);
  const restricted = ['skills-matrix', 'skills-session', 'skills-requalify'];
  const learner = shelfFor(access);
  expect(learner.chapters.has('handbook-training-reminders')).toBe(true);
  expect(learner.chapters.has('handbook-check-reminders')).toBe(false);
  for (const id of restricted) expect(learner.chapters.has('handbook-' + id), id).toBe(false);
  access.systems!.supervised.push('skills');
  const trainer = shelfFor(access);
  for (const id of restricted) expect(trainer.chapters.has('handbook-' + id), id).toBe(true);
  const floor = shelfFor(shopAccess(['kanban']));
  expect(floor.chapters.has('handbook-kanban-partial')).toBe(true);
  expect(floor.chapters.has('handbook-kanban-quote')).toBe(false);
});

it('finds the right order task for a viewer, a preparer and a full buyer using everyday wording', () => {
  for (const duty of ['view', 'prepare', 'buyer']) {
    const access = shopAccess([]);
    access.permissions.purchasing = true;
    access.permissions.prepare_purchases = duty !== 'view';
    access.permissions.approve_purchases = duty === 'buyer';
    access.permissions.receive_purchases = duty === 'buyer';
    const desk = shelfFor(access);
    expect(desk.byId.has('course-buying'), duty).toBe(duty === 'buyer');
    for (const query of [
      'ordering parts',
      'How do I order parts?',
      'ORDERING PARTS!',
      'ordering supplies',
    ]) {
      for (const shelf of ['home', 'manual'] as const) {
        const result = searchShelf(desk, {
          shelf,
          current: 'inventory',
          goal: '',
          filter: '',
          query,
          complete: new Set(),
          review: new Set(),
        });
        expect(result.first?.id, [query, duty, shelf].join(' ')).toBe(
          shelf === 'manual' ? 'handbook-po-draft' : 'po-draft',
        );
      }
    }
    for (const lesson of [desk.byId.get('po-draft'), desk.chapters.get('handbook-po-draft')]) {
      const open = lesson!.steps[0][1];
      expect(open).toContain('**View quotes**');
      expect(open).toContain('**Start from a quote**');
      expect(open).toMatch(/buyer.*RFQ|RFQ.*buyer/);
    }
  }
});

it('steps through committing a bench before comparing and gives planners a safe delivery handoff', () => {
  for (const purchasing of [false, true]) {
    const person = shopAccess(['planning'], ['planning']);
    person.permissions.purchasing = purchasing;
    const desk = shelfFor(person);
    const plan = desk.chapters.get('handbook-use-planning')!;
    const steps = plan.steps.map(([, text]) => text).join(' ');
    expect(steps).toMatch(
      /Assign all unassigned jobs.+Add work center.+every job for (that|the) part.+Run comparison/,
    );
    expect(steps).toMatch(/Waiting on.+Test receipt.+Stage receipt.+Run comparison/);
    expect(steps).toMatch(/Purchasing.+buyer|buyer.+Purchasing/);
  }
});
