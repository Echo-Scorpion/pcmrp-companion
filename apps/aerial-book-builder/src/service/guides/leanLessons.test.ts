import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { leanGuideHandler, practiceBin, practiceSop } from '../../../tests/e2e/leanGuideFixture';
import { sidecarCall } from '../../hooks/useSidecar';
import { lean, type LeanOwner } from '../leanClient';
import { LeanCommands } from '../leanCommands';
import { KanbanSheets } from '../KanbanSheets';
import { kanban } from '../kanbanClient';
import { cardProblem } from '../kanbanCards';
import { checkContent, newProcedure } from '../procedureWork';
import { ReviewDraft } from '../ProcedureReview';
import { ProcedureSheet } from '../ProcedureSheet';
import ProcedureUse from '../ProcedureUse';
import { SkillGrid, TrainingEvidence } from '../SkillGrid';
import { findGuides, indexGuides } from './guideSearch';
import { leanCaptions, leanLessons } from './leanLessons';
import { guides } from './library';

vi.mock('../../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));

const owner: LeanOwner = {
  commands: new LeanCommands(),
  context: {
    instance_id: '11111111-1111-4111-8111-111111111111',
    actor_sid: 'S-1-5-21-1-2-3-1001',
  },
  supervise: true,
  purchasing: true,
  procedures: true,
  valid: () => true,
  lost: vi.fn(),
};
const signal = new AbortController().signal;

beforeEach(() => {
  owner.commands.clear();
  const fixture = leanGuideHandler();
  vi.mocked(sidecarCall).mockImplementation(async (method, params) => {
    expect(method).toBe('service.http');
    const { data, status } = fixture(
      String(params?.path),
      String(params?.body),
      String(params?.commandId ?? ''),
    );
    const bytes = new TextEncoder().encode(JSON.stringify(data));
    return {
      status,
      headers: { 'Content-Type': 'application/json' },
      bodyBase64: btoa(String.fromCharCode(...bytes)),
    };
  });
});

it('keeps each tour and task readable without a video and locally cross-linked', () => {
  expect(leanLessons.map((lesson) => lesson.id)).toEqual(Object.keys(leanCaptions));
  for (const lesson of leanLessons) {
    expect(lesson.steps.length).toBeGreaterThanOrEqual(3);
    for (const related of lesson.related) expect(leanCaptions[related]).toBeDefined();
    const captions = leanCaptions[lesson.id];
    expect(captions.length).toBeGreaterThanOrEqual(4);
    expect(captions.length).toBeLessThanOrEqual(12);
    expect(captions.every((text) => text.length > 0 && text.length < 130)).toBe(true);
    if ('kind' in lesson) {
      expect(lesson.id).toBe('overview-' + lesson.page);
      expect(lesson.terms).toContain('tour');
      expect(lesson.related as readonly string[]).toContain('use-' + lesson.page);
    }
  }
});

it('answers bin and SOP authoring questions with the written tasks even without captions', () => {
  const index = indexGuides(guides, { captions: false });
  for (const question of [
    'How do I make and print a new Kanban card for my bin?',
    'How do I replace a damaged bin label?',
    'Reprint a torn sticker',
  ])
    expect(findGuides(index, question)[0]?.id).toBe('setup-kanban');
  for (const question of [
    'How do I write a new SOP with pictures?',
    'How do I create a work instruction with pictures?',
    'Add a photo to a work instruction',
    'How can I send a new procedure for review and publish it?',
  ])
    expect(findGuides(index, question)[0]?.id).toBe('setup-procedures');
});

it('prints the new single bin set and replaces only its label under the same ID and version', async () => {
  expect(cardProblem(practiceBin)).toBeNull();
  const rows = [{ expected_version: '0', card: practiceBin }];
  const result = await lean.saveCards(owner, { rows }, signal);
  expect(result).toMatchObject({ outcome: 'saved', reference: 'BIN-25', revision: '1' });
  const read = () => kanban.cards(owner, { card_ids: [result.reference], show: 'all' }, signal);
  const { items } = await read();
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({ card: practiceBin, needs_label: true, refill: null });
  const preview = (template: 'both' | 'bin') =>
    renderToStaticMarkup(
      createElement(KanbanSheets, { rows: items, size: 'standard', template, pencil: true }),
    );
  const set = preview('both');
  expect(set.match(/aria-label="KB\/BIN-25\/1"/g)).toHaveLength(2);
  for (const value of [
    'Pull card',
    'Bin label',
    'CLIP-25',
    'Bay 4',
    'B3',
    '10 EA',
    '30 EA',
    'Stores',
  ])
    expect(set).toContain(value);
  const replacement = preview('bin');
  expect(replacement.match(/aria-label="KB\/BIN-25\/1"/g)).toHaveLength(1);
  expect(replacement).not.toContain('Pull card');
  await expect(lean.saveCards(owner, { rows }, signal)).rejects.toThrow(/changed/);
  expect((await read()).items).toEqual(items);
});

function practiceDraft(signoffs: 1 | 2) {
  const { procedure_id, title, station, revision_note, step, alt } = practiceSop;
  return {
    ...newProcedure({}),
    procedure_id,
    title,
    station,
    revision_note,
    signoffs,
    steps: [
      {
        ...step,
        check: { kind: 'pass' as const },
        photo: {
          mime: 'image/png' as const,
          alt,
          data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        },
      },
    ],
  };
}

it.each([1, 2] as const)(
  'publishes the illustrated draft only after %i distinct required reviews',
  async (signoffs) => {
    const content = practiceDraft(signoffs);
    expect(checkContent(content)).toBeNull();
    const draft = await lean.saveProcedure(
      owner,
      { expected_revision: '0', expected_status: null, content },
      signal,
    );
    expect(draft).toMatchObject({ reference: 'INS-25', revision: '1', outcome: 'draft' });
    const key = { procedure_id: draft.reference, revision: draft.revision };
    const load = () => lean.procedure(owner, key, signal);
    const pending = await load();
    expect(pending.current).toBeNull();
    const preview = renderToStaticMarkup(
      createElement(ProcedureUse, { owner, detail: pending, language: 'en', link: {} }),
    );
    expect(preview).toContain(practiceSop.alt);
    expect(preview).toContain(practiceSop.step.warning);
    expect(preview).not.toContain('Record checks');
    const review = renderToStaticMarkup(
      createElement(ReviewDraft, { owner, detail: pending, language: 'en', done: vi.fn() }),
    );
    expect(review).toContain(signoffs === 1 ? 'Approve revision' : 'Sign first review');
    const approve = {
      ...key,
      decision: 'approve' as const,
      reviewed_languages: ['en'],
      note: 'Checked the marks.',
    };
    await expect(
      lean.review(owner, { ...approve, reviewed_languages: [] }, signal),
    ).rejects.toThrow(/changed/);
    const signed = await lean.review(owner, approve, signal);
    if (signoffs === 2) {
      expect(signed.outcome).toBe('reviewing');
      expect((await load()).current).toBeNull();
      await expect(lean.review(owner, approve, signal)).rejects.toThrow(/changed/);
      const second = {
        ...owner,
        commands: new LeanCommands(),
        context: { ...owner.context, actor_sid: 'S-1-5-21-1-2-3-1002' },
      };
      await lean.review(second, approve, signal);
    }
    const published = await load();
    expect(published.current).toMatchObject({
      status: 'approved',
      revision: '1',
      approvals: signoffs,
    });
    expect(published.reviews).toHaveLength(signoffs);
    const station = renderToStaticMarkup(
      createElement(ProcedureUse, { owner, detail: published, language: 'en', link: {} }),
    );
    expect(station).toContain('Record work · Revision 1');
    expect(station).toContain('Record checks');
    expect((await lean.log(owner, { procedure_id: key.procedure_id }, signal)).entries).toEqual([]);
  },
);

it('prints a shared practice code and follows the same request after reopening the bin', async () => {
  const { items } = await kanban.cards(owner, {}, signal);
  const html = renderToStaticMarkup(
    createElement(KanbanSheets, { rows: items, size: 'standard', template: 'both', pencil: true }),
  );
  expect(html.match(/aria-label="KB\/BIN-24\/2"/g)).toHaveLength(3);
  for (const text of ['20 EA', '40 EA', 'A1', 'A2']) expect(html).toContain(text);
  for (const [index, action] of (['request', 'reorder', 'refill'] as const).entries()) {
    const ack = await lean.refill(
      owner,
      { card_id: 'BIN-24', version: '2', expected_event: String(index), action },
      signal,
    );
    expect(ack.reference).toBe('BIN-24/2/1');
    const latest = await kanban.cards(owner, { card_ids: ['BIN-24'] }, signal);
    expect(latest.items[0].refill?.state).toBe(['requested', 'reordered', 'refilled'][index]);
  }
});

it('shows the approved station check and the recorded failure on the same revision', async () => {
  const query = { procedure_id: 'INS-10' };
  const detail = await lean.procedure(owner, query, signal);
  const html = renderToStaticMarkup(createElement(ProcedureSheet, { detail, language: 'en' }));
  for (const text of ['Measure the spacing', 'Revision 3', 'Set aside any unmarked part.', '14 mm'])
    expect(html).toContain(text);
  const result = await lean.record(
    owner,
    {
      ...query,
      action: 'run',
      revision: '3',
      expected_current: '3',
      job: 'J55',
      operation: 'Inspect',
      language: 'en',
      answers: [{ step: 2, value: '14.2' }],
      note: '14.2 mm. Clip set aside for review.',
    },
    signal,
  );
  expect(result.outcome).toBe('held');
  const log = await lean.log(owner, { ...query, open_only: true }, signal);
  expect(log.entries[0]).toMatchObject({
    record_id: result.reference,
    failed: [2],
    revision: '3',
    job: 'J55',
  });
});

it('keeps the practice assessment and the original evidence when a new target is added', async () => {
  const person = { employee_id: 'E-18', skill_id: 'GAUGE' };
  async function matrix() {
    const data = await lean.skills(owner, {}, signal);
    return renderToStaticMarkup(createElement(SkillGrid, { rows: data.items, open: () => {} }));
  }
  expect(await matrix()).toContain('Re-verify');
  const original = await lean.history(owner, person, signal);
  await lean.assess(
    owner,
    {
      ...person,
      expected_version: '2',
      assessment: {
        kind: 'observed',
        level: 3,
        evidence: 'Checked spacing independently on fixture B.',
        assessed_on: '2026-12-24',
        procedure_id: 'INS-10',
        procedure_revision: '3',
      },
    },
    signal,
  );
  expect(await matrix()).toContain('Meets target');
  const { events } = await lean.history(owner, person, signal);
  expect(events.slice(1)).toEqual(original.events);
  expect(renderToStaticMarkup(createElement(TrainingEvidence, { events }))).toContain(
    'Observed on fixture A.',
  );
  await lean.target(
    owner,
    {
      expected_version: '0',
      target: { ...events[0].target, employee_id: 'E-19', employee: 'Practice Operator' },
    },
    signal,
  );
  expect(await matrix()).toContain('Not assessed');
});
