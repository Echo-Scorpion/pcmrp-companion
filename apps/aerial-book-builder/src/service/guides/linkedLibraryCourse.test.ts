import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sidecarCall } from '../../hooks/useSidecar';
import { linkedLibrary } from '../linkedLibrary';
import { browseFiles } from '../linkedLibraryFiles';
import { linkedLibraryCourse } from './linkedLibraryCourse';
import { recording } from './recordings';
import { visibleGuides } from './guideVisibility';
import { findGuides, indexGuides } from './guideSearch';
import {
  handoverPractice,
  type PracticeRequest,
} from '../../../tests/fixtures/courseLinkedLibrary';

vi.mock('../../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));

const context = {
  actor_sid: 'S-1-5-21-1-2-3-1001',
  instance_id: '11111111-1111-4111-8111-111111111111',
};
const client = linkedLibrary(context);
let fixture: ReturnType<typeof handoverPractice>;
beforeEach(() => {
  fixture = handoverPractice();
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('No network access for the handover exercise');
    }),
  );
  vi.mocked(sidecarCall).mockImplementation(async (method, params) => {
    expect(method).toBe('service.document-library');
    return fixture.run(params as PracticeRequest);
  });
});
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it('offers the full lesson to a Documents reader and keeps the supervisor-only approval example separate', () => {
  const { guide } = linkedLibraryCourse;
  const reader = visibleGuides(['documents']);
  expect(reader).toContain(guide);
  expect(reader.some((item) => item.id === 'course-documents')).toBe(false);
  expect(visibleGuides(['kanban'])).not.toContain(guide);
  for (const captions of [true, false]) {
    const search = indexGuides(reader, { captions });
    for (const terms of ['SharePoint handover', 'tote PowerPoint', 'WO-15 Excel workbook']) {
      expect(findGuides(search, terms)[0]?.id, terms).toBe(guide.id);
    }
  }
});

it('pairs chapter starts with readable timed captions and a verifiable handover answer', () => {
  const { guide, cues } = linkedLibraryCourse;
  const clip = recording(guide.id)!;
  expect(clip.duration).toBeGreaterThan(300);
  expect(clip.chapters.map((item) => item.text)).toEqual(cues);
  expect(new Set(cues).size).toBe(cues.length);
  for (const [index, chapter] of guide.course.chapters.entries()) {
    expect(guide.steps[index][0]).toBe(chapter.title);
    expect(clip.chapters[chapter.cue].start).toBeGreaterThan(
      index === 0 ? -1 : clip.chapters[guide.course.chapters[index - 1].cue].start,
    );
  }
  for (const caption of clip.chapters) {
    expect(caption.text.length).toBeLessThan(130);
    expect(caption.end - caption.start).toBeGreaterThanOrEqual(4);
  }
  for (const fact of ['0042', '12 pieces', 'W4', '14:30', 'DW-15 Rev A', 'Rev B']) {
    expect(guide.course.check).toContain(fact);
  }
});

it('keeps the current folder and the actual workbook and slide selectors aligned through a team update', async () => {
  expect(await client.list()).toEqual({ links: [], practice: true });
  const link = await client.link();
  expect(link?.name).toBe('Assembly handovers');
  const root = { id: link!.id, folders: [] };
  const top = await client.browse(root);
  expect(browseFiles(top.items, 'WO-15', 'any', 'name')).toEqual([]);
  const shift = { ...root, folders: ['Second shift'] };
  const list = await client.browse(shift);
  expect(list.items).toHaveLength(6);
  expect(browseFiles(list.items, 'WO-15', 'any', 'name')).toHaveLength(4);
  expect(browseFiles(list.items, 'WO-15', 'office', 'name')).toHaveLength(2);
  const workbooks = browseFiles(list.items, 'WO-15 & Excel', 'any', 'name');
  expect(workbooks.map((item) => item.name)).toEqual(['WO-15 kit list.xlsx']);
  const previous = workbooks[0];
  const before = await client.preview(shift, previous);
  expect(before.kind).toBe('office');
  if (before.kind !== 'office') throw new Error('Expected a practice workbook');
  expect(before.sections[0].rows).toContainEqual(['WO-15', 'FAB-001', '23', '0042']);
  expect(before.sections[1].rows).toContainEqual(['0042', '12', 'E2', '14:30']);
  const [slides] = browseFiles(list.items, 'WO-15 & PowerPoint', 'any', 'name');
  expect(slides.onlineOnly).toBe(true);
  await expect(client.preview(shift, slides)).rejects.toMatchObject({
    code: 'library-unavailable',
  });
  fixture.reconnect();
  const deck = await client.preview(shift, slides);
  if (deck.kind !== 'office') throw new Error('Expected a practice slide deck');
  expect(deck.sections.map((section) => section.title)).toEqual(['Slide 1', 'Slide 2']);
  expect(deck.sections[1].rows.flat().join(' ')).toContain('0042');
  fixture.moveTote();
  await expect(client.preview(shift, previous)).rejects.toMatchObject({ code: 'library-changed' });
  const next = (await client.browse(shift)).items;
  const [current] = browseFiles(next, '', 'office', 'recent');
  expect(current.name).toBe(previous.name);
  expect(current.version).not.toBe(previous.version);
  expect(current.modified).toBeGreaterThan(previous.modified);
  const after = await client.preview(shift, current);
  if (after.kind !== 'office') throw new Error('Expected an updated workbook');
  expect(after.sections[1].rows).toContainEqual(['0042', '12', 'W4', '14:30']);
  expect(before.sections[1].rows).toContainEqual(['0042', '12', 'E2', '14:30']);
  await client.unlink(link!.id);
  expect(await client.list()).toEqual({ links: [], practice: true });
  await expect(client.preview(shift, current)).rejects.toMatchObject({ code: 'library-denied' });
  expect(fixture.actions).not.toContain('open');
  expect(fetch).not.toHaveBeenCalled();
});

it('rejects a desktop open, unknown paths, a different account and a macro workbook inside the synthetic fixture', async () => {
  await client.list();
  const link = await client.link();
  const shift = { id: link!.id, folders: ['Second shift'] };
  const { items } = await client.browse(shift);
  const book = items.find((item) => item.name.endsWith('.xlsx'))!;
  const macro = items.find((item) => item.name.endsWith('.xlsm'))!;
  await expect(client.open(shift, book)).rejects.toMatchObject({ code: 'library-denied' });
  // The desktop refuses unsupported files before IPC. Check both that boundary and the
  // practice provider independently so an accidental change cannot launch an editor.
  const calls = fixture.actions.length;
  for (const action of ['preview', 'open'] as const) {
    await expect(client[action](shift, macro)).rejects.toMatchObject({
      code: 'library-invalid-response',
    });
  }
  expect(fixture.actions).toHaveLength(calls);
  expect(() =>
    fixture.run({
      expected_context: context,
      command: { action: 'preview', ...shift, item: macro },
    }),
  ).toThrow('library-format');
  await expect(client.browse({ ...shift, folders: ['Unknown'] })).rejects.toMatchObject({
    code: 'library-denied',
  });
  await expect(
    linkedLibrary({ ...context, actor_sid: 'another-employee' }).list(),
  ).rejects.toMatchObject({ code: 'library-denied' });
  expect(fetch).not.toHaveBeenCalled();
});
