import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  documentLessonFile,
  documentLessonService,
  plateChecks,
} from '../../../tests/e2e/guideDocumentsFixture';
import { sidecarCall } from '../../hooks/useSidecar';
import { controlledClient, prepareIntake } from '../controlledClient';
import { designProblem } from '../controlledModel';
import { documentsCaptions, documentsLessons } from './documentsLessons';
import { findGuides, indexGuides } from './guideSearch';
import { guides } from './library';

vi.mock('../../hooks/useSidecar', () => ({ sidecarCall: vi.fn() }));
const context = {
  instance_id: '11111111-1111-4111-8111-111111111111',
  actor_sid: 'S-1-5-21-1-2-3-1001',
};
const signal = new AbortController().signal;
const approval = { label: 'A', expected_revision: '0', confirmed: true, scope: {} };

beforeEach(() => {
  const fixture = documentLessonService();
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('No external requests in guide tests');
    }),
  );
  vi.mocked(sidecarCall).mockImplementation(async (method, params = {}) => {
    expect(method).toBe('service.http');
    return fixture(String(params.path), String(params.body), String(params.commandId ?? ''));
  });
});

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it('keeps authoring guides discoverable by employee questions with and without captions', () => {
  for (const captions of [true, false]) {
    const index = indexGuides(guides, { captions });
    for (const [question, id] of [
      ['How do I upload a PDF drawing?', 'upload-document'],
      ['Who can approve a new engineering document revision?', 'upload-document'],
      ['Can I upload a restricted file from SharePoint?', 'upload-document'],
      ['How do I design a new inspection form?', 'design-form'],
      ['How do I set measurement limits and units?', 'design-form'],
      ['Issue an inspection form to a job and serial', 'design-form'],
      ['Pin an approved drawing to a job and serial', 'use-documents'],
      ['How do I sign an inspection form?', 'use-forms'],
    ])
      expect(findGuides(index, question)[0]?.id, question).toBe(id);
  }
  expect(documentsLessons.map(({ id }) => id)).toEqual(Object.keys(documentsCaptions));
  for (const lesson of documentsLessons) {
    for (const related of lesson.related) expect(documentsCaptions[related]).toBeDefined();
    const cues = documentsCaptions[lesson.id];
    expect(cues.length).toBeGreaterThanOrEqual(4);
    expect(cues.length).toBeLessThanOrEqual(12);
    for (const text of cues) expect(text.length).toBeLessThan(130);
  }
});

it('approves the actual synthetic plate PDF and reopens the same bytes through the document client', async () => {
  const docs = controlledClient('documents', context, vi.fn());
  const file = documentLessonFile();
  const bytes = Uint8Array.from(file.buffer);
  const intake = await prepareIntake(new File([bytes], file.name, { type: file.mimeType }));
  const upload_id = await docs.stageFile(intake, signal, vi.fn());
  expect((await docs.list({ view: 'catalog', search: 'DW-26' }, signal)).items).toEqual([]);
  const { code, revision } = await docs.approveFile(
    {
      ...approval,
      code: 'DW-26',
      title: 'Four-hole mounting plate',
      kind: 'drawing',
      source: 'Engineering',
      reason: 'Identify the plate by its four mounting holes.',
      upload_id,
      sha256: intake.file.sha256,
    },
    signal,
  );
  const detail = await docs.read({ code, revision }, signal);
  expect(detail.publication).toMatchObject({ code: 'DW-26', label: 'A', status: 'current' });
  expect((await docs.original(detail, signal)).bytes).toEqual(bytes);
  expect(
    (await docs.list({ view: 'history', code: 'DW-15' }, signal)).items.map(
      (item) => item.publication.label,
    ),
  ).toEqual(['B', 'A']);
});

it('keeps both required measurements with the new issue and leaves earlier work unchanged', async () => {
  const forms = controlledClient('forms', context, vi.fn());
  const fields = plateChecks.map((check, index) => ({
    ...check,
    key: 'f' + (index + 1),
    kind: 'measurement' as const,
    required: true,
    unit: 'mm',
  }));
  expect(designProblem(fields)).toBeUndefined();
  const { code, revision } = await forms.approveForm(
    {
      ...approval,
      code: 'FI-26',
      title: 'Mounting plate inspection',
      fields,
      reason: 'Check both plate dimensions before assembly.',
    },
    signal,
  );
  const scope = { job: 'WO-26', serial: '31', operation: '1 · Finish' };
  const { link_id } = await forms.pin({ code, revision, scope }, signal);
  const record = await forms.read({ link_id }, signal);
  expect(record.link).toMatchObject({ scope, version: '0', stage: null });
  expect(record.entry).toBeNull();
  expect(record.definition.fields).toEqual(fields);
  expect(
    (await forms.list({ view: 'links', search: 'WO-15' }, signal)).items[0].publication.code,
  ).toBe('FI-15');
});
