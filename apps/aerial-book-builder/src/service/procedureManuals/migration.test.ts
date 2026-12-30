import { expect, it, vi } from 'vitest';
import { uiText } from '../interfaceLanguage';
import { manifest, manualRows, manualTemplate, prepareGroup, approvedGroup } from './migration';
import { checkDraft, sendDraft, type DraftChecks } from './submit';
import type { ControlledDetail } from '../generated/types.gen';
import type { Row } from '../controlledBatch/queue';

const first = new File(['%PDF-1.4 demo'], 'One.pdf', { type: 'application/pdf' });
const second = new File([Uint8Array.of(80, 75, 3, 4)], 'Two.docx', {
  type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
});
const records = [
  'Two.docx,WI-02,B,"Fit, part 2",Shop,en,Final,"Test, Scale",2027-01-15,Release original,Read 12.50 mm.,Log 0041.',
  'One.pdf,WI-01,A,Measure,Work cell,fr,,,,Nouveau,Mesurez.,Notez le résultat.',
];
const sheet = (lines = records) =>
  new File(['\ufeff' + manualTemplate + lines.join('\r\n')], 'manuals.csv');
const signal = new AbortController().signal;

it('localizes row and document checks while preserving the template and original instructions', () => {
  const t = uiText('es');
  const read = (record: string) => manualRows(manualTemplate + record, [first], t);
  expect(manualTemplate).toContain('Review date,Revision note,Instruction,Expected result');
  expect(read(records[1])[0].content.steps[0].instruction).toBe('Mesurez.');
  expect(() => read(records[1].replace('Work cell', ''))).toThrow(
    'Fila 2 · Escriba un título, la estación y el motivo de esta revisión.',
  );
  expect(() => read(records[1].replace(',A,', ',,'))).toThrow(
    'Fila 2 · Escriba una revisión de hasta 20',
  );
});

it('matches selected files exactly in manifest order and carries quantities, tags and leading zeros unchanged', async () => {
  const items = await manifest(sheet(), [first, second], signal);
  expect(items.map((item) => item.file.name)).toEqual(['Two.docx', 'One.pdf']);
  expect(items[0].draft).toMatchObject({
    code: 'WI-02',
    kind: 'sop',
    source: 'Other',
    label: 'B',
    title: 'Fit, part 2',
    tags: 'Test, Scale',
  });
  expect(items[0].content.steps[0]).toMatchObject({
    instruction: 'Read 12.50 mm.',
    expected: 'Log 0041.',
  });
  expect(items[0].content.tags).toEqual(['Test', 'Scale']);
  const checked = await prepareGroup(items, 0, signal);
  expect(checked.map((row) => row.id)).toEqual(['WI-02', 'WI-01']);
  expect(checked[0].upload).toBeUndefined();
  expect(checked[0].approval).toBeUndefined();
  expect(checked[0].intake?.file.byte_length).toBe(4);
});
it('previews hundreds of rows while reading only the active group of eight', async () => {
  const files = Array.from(
    { length: 212 },
    (_, i) => new File(['%PDF-1.' + i], i + '.pdf', { type: 'application/pdf' }),
  );
  const lines = files.map((f, i) =>
    records[1].replace('One.pdf', f.name).replace('WI-01', 'WI-' + i),
  );
  const read = vi.spyOn(files[8], 'arrayBuffer');
  const all = await manifest(sheet(lines), files, signal);
  expect(all).toHaveLength(212);
  expect(await prepareGroup(all, 0, signal)).toHaveLength(8);
  expect(read).not.toHaveBeenCalled();
  expect(await prepareGroup(all, 208, signal)).toHaveLength(4);
});
it('isolates one unreadable original in a mixed group without sending it for approval', async () => {
  const invalid = new File(['Incorrect file bytes'], second.name, { type: second.type });
  const plans = await manifest(sheet(), [first, invalid], signal);
  const rows = await prepareGroup(plans, 0, signal, uiText('es'));
  expect(rows[0]).toMatchObject({
    id: 'WI-02',
    selected: false,
    invalid: expect.stringContaining('WI-02'),
  });
  expect(rows[0].invalid).not.toContain('Choose the original');
  expect(rows[0].intake).toBeUndefined();
  expect(rows[1]).toMatchObject({
    id: 'WI-01',
    selected: true,
    intake: { file: { media_type: 'application/pdf' } },
  });
  expect(approvedGroup(plans, rows)).toEqual([]);
  await expect(prepareGroup(plans.slice(0, 1), 0, signal)).rejects.toThrow(/WI-02/);
});

it('cancels preparation mid-read without returning incomplete approval rows', async () => {
  const controller = new AbortController();
  const bad = new File(['Bad header'], second.name, { type: second.type });
  const plans = await manifest(sheet(), [first, bad], signal);
  vi.spyOn(bad, 'arrayBuffer').mockImplementation(async () => {
    controller.abort();
    throw Error('Late read failed');
  });
  await expect(prepareGroup(plans, 0, controller.signal)).rejects.toMatchObject({
    name: 'AbortError',
  });
});

it('keeps matching current originals for recovery and excludes every unverified, withdrawn or mismatched original', async () => {
  const plans = await manifest(sheet(), [first, second], signal);
  const rows = await prepareGroup(plans, 0, signal);
  const { detail } = await example();
  const file = rows[1].intake!.file;
  const verified = { ...detail, definition: { ...detail.definition, file } };
  const matching = { publication: verified.publication, card: { file } };
  const checked = { ...rows[1], verified, selected: false };
  expect(approvedGroup(plans, [rows[0], checked]).map((item) => item.source.code)).toEqual([
    'WI-01',
  ]);
  expect(
    approvedGroup(plans, [
      { ...rows[1], selected: false, history: { matching, labels: ['A'] } } as unknown as Row,
    ]),
  ).toHaveLength(1);
  expect(
    approvedGroup(plans, [
      ...rows,
      { ...checked, pending: true },
      { ...checked, id: 'WI-02' },
      {
        ...checked,
        verified: { ...verified, publication: { ...verified.publication, status: 'withdrawn' } },
      },
      {
        ...checked,
        verified: {
          ...verified,
          definition: { ...verified.definition, file: { ...file, sha256: 'a'.repeat(64) } },
        },
      },
    ]),
  ).toEqual([]);
});
it('refuses missing, extra, duplicate or unsafe rows, formula fields and invalid dates before any upload', async () => {
  for (const value of [
    '../Two.docx',
    'C:\\Two.docx',
    'https://example.invalid/Two.docx',
    'other.docx',
    'One.pdf',
  ])
    await expect(
      manifest(sheet([records[0].replace('Two.docx', value), records[1]]), [first, second], signal),
    ).rejects.toThrow();
  for (const [from, to] of [
    ['WI-02', 'wi-01'],
    ['2027-01-15', '2027-02-29'],
    ['Shop', '=FORMULA()'],
    ['Read 12.50 mm.', ''],
    ['Log 0041.', 'x'.repeat(1201)],
  ])
    await expect(
      manifest(sheet([records[0].replace(from, to), records[1]]), [first, second], signal),
    ).rejects.toThrow();
  await expect(manifest(sheet(), [first], signal)).rejects.toThrow();
  await expect(manifest(sheet([records[1]]), [first, second], signal)).rejects.toThrow();
  await expect(manifest(sheet(), [first, first], signal)).rejects.toThrow();
  expect(() => manualRows('File,URL\nOne.pdf,http://invalid', [first])).toThrow();
  const controller = new AbortController();
  controller.abort();
  await expect(manifest(sheet(), [first, second], controller.signal)).rejects.toMatchObject({
    name: 'AbortError',
  });
});

async function example() {
  const plan = (await manifest(sheet(), [first, second], signal))[1];
  const digest = 'c'.repeat(64);
  const source = { code: 'WI-01', revision: '4', page: 1, sha256: digest, manual: true as const };
  const detail = {
    publication: {
      code: 'WI-01',
      kind: 'sop',
      revision: '4',
      latest_revision: '4',
      status: 'current',
      label: 'A',
      title: 'Measure',
    },
    definition: { pages: 2, file: { sha256: digest, media_type: 'application/pdf' } },
  } as unknown as ControlledDetail;
  const api: DraftChecks = {
    author: 'owner',
    valid: () => true,
    read: async () => detail,
    reviewers: async () => ({
      people: [{ sid: 'reviewer', name: 'Sam' }],
      route: { required: ['reviewer'], rules: ['Control'], independent: true, unavailable: [] },
    }),
  };
  return { api, detail, plan, source };
}
it('rechecks the exact current document and required reviewers before saving a new private draft only', async () => {
  const { api, plan, source } = await example();
  const checked = await checkDraft(plan.content, source, api, signal);
  const save = vi.fn(async () => ({
    reference: 'WI-01',
    outcome: 'draft' as const,
    revision: '1',
  }));
  const done = vi.fn();
  await sendDraft(checked, api, save, done, signal);
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({
      expected_revision: '0',
      expected_status: null,
      approvers: ['reviewer'],
      content: expect.objectContaining({
        requires_reverification: true,
        steps: [expect.objectContaining({ document_source: source })],
      }),
    }),
    expect.any(Function),
  );
  expect(done).toHaveBeenCalledWith('WI-01');
  expect(plan.content.steps[0].document_source).toBeUndefined();
});
it('preserves an alternate approval pool and rejects a changed preview before saving a manual', async () => {
  const { api, plan, source } = await example();
  let preview = 'a'.repeat(64);
  api.reviewers = async () => ({
    people: [
      { sid: 'A', name: 'Ana' },
      { sid: 'B', name: 'Ben' },
    ],
    route: {
      required: [],
      rules: ['Control'],
      independent: true,
      unavailable: [],
      pools: [{ name: 'Control', members: ['A', 'B'] }],
      candidates: ['A', 'B'],
      pool_preview: preview,
    },
  });
  const checked = await checkDraft(plan.content, source, api, signal);
  const save = vi.fn(async () => ({
    reference: 'WI-01',
    outcome: 'draft' as const,
    revision: '1',
  }));
  const done = vi.fn();
  preview = 'b'.repeat(64);
  await expect(sendDraft(checked, api, save, done, signal)).rejects.toThrow(/reviewers changed/i);
  expect(save).not.toHaveBeenCalled();
  preview = 'a'.repeat(64);
  await sendDraft(checked, api, save, done, signal);
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({ pool_preview: preview }),
    expect.any(Function),
  );
  expect(save).not.toHaveBeenCalledWith(
    expect.objectContaining({ approvers: expect.anything() }),
    expect.any(Function),
  );
  expect(done).toHaveBeenCalledWith('WI-01');
});
it('blocks stale originals, changed review assignments, late access loss and a mismatched receipt', async () => {
  const { api, plan, source, detail } = await example();
  const checked = await checkDraft(plan.content, source, api, signal);
  const save = vi.fn(async () => ({
    reference: 'other',
    outcome: 'draft' as const,
    revision: '1',
  }));
  const done = vi.fn();
  for (const next of [
    { ...api, valid: () => false },
    {
      ...api,
      read: async () => ({
        ...detail,
        publication: { ...detail.publication, latest_revision: '5' },
      }),
    },
    { ...api, reviewers: async () => ({ people: [{ sid: 'other', name: 'Sam' }] }) },
  ])
    await expect(sendDraft(checked, next, save, done, signal)).rejects.toThrow();
  expect(save).not.toHaveBeenCalled();
  await expect(sendDraft(checked, api, save, done, signal)).rejects.toThrow(/receipt/i);
  expect(done).not.toHaveBeenCalled();
});
