import { Buffer } from 'node:buffer';
import { createElement as h } from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { ControlledResponses, type ResponseEdits } from './ControlledResponses';
import { ResponseComparison } from './ControlledResponseHistory';
import { PrintedCopy } from './ControlledOutput';
import {
  controlledClient,
  selectedRecord,
  verifyOutput,
  type ControlledClient,
} from './controlledClient';
import { approvalChanges } from './controlledLibrary';
import { evidenceWorkbook } from './controlledExcel';
import { useControlledLoad } from './useControlledTask';
import type { ControlledDetail, ControlledEntry, ControlledField } from './generated/types.gen';

vi.mock('./useControlledTask', async (original) => ({
  ...(await original<typeof import('./useControlledTask')>()),
  useControlledLoad: vi.fn(),
}));

const actor = { sid: 'S-1-5-21-1-2-3-1001', name: 'Sample inspector', at: '2026-12-24T00:00:00Z' };
const context = { actor_sid: actor.sid, instance_id: '11111111-1111-4111-8111-111111111111' };
const linkId = '11111111-1111-4111-8111-111111111112';
const client = controlledClient('forms', context, vi.fn());
const field: ControlledField = {
  key: 'finish',
  label: 'Surface',
  kind: 'pass_fail',
  required: true,
};
const signal = new AbortController().signal;

function issued(
  version: number,
  latest: number,
  stage: ControlledEntry['stage'],
  status: ControlledDetail['publication']['status'] = 'current',
): ControlledDetail {
  const verdict = version % 2 ? 'Pass' : 'Fail';
  return {
    contract: 'companion-v1',
    context,
    publication: {
      code: 'FI-07',
      title: 'Finish inspection',
      kind: 'form',
      label: 'A',
      revision: '1',
      scope: {},
      latest_revision: status === 'current' ? '1' : '2',
      latest_label: status === 'current' ? 'A' : 'B',
      approved: actor,
      reason: 'Inspect both sides',
      status,
      withdrawn: status === 'withdrawn' ? actor : null,
      withdrawal_reason: status === 'withdrawn' ? 'Gauge replaced' : null,
    },
    definition: {
      fields: [field],
      instructions: '',
      file: null,
      pages: null,
      source: null,
      reference: null,
    },
    link: {
      link_id: linkId,
      scope: { job: 'WO-07', serial: '0007', operation: '1 · Finish' },
      note: '',
      issued: actor,
      version: String(latest),
      stage: latest === version ? stage : 'correct',
      updated: actor,
      exceptions: latest % 2 ? [] : [field.key],
    },
    entry: {
      stage,
      version: String(version),
      answers: [{ key: field.key, value: verdict }],
      exceptions: verdict === 'Fail' ? [field.key] : [],
      recorded: actor,
      note: verdict === 'Fail' ? 'Hold for review' : '',
      reason: stage === 'correct' ? 'Gauge corrected' : '',
    },
  };
}

function screen(detail: ControlledDetail, supervisor: boolean, edits?: ResponseEdits) {
  return render(
    h(ControlledResponses, {
      client,
      detail,
      edits,
      supervisor,
      editBom: false,
      onEdit: vi.fn(),
      onDone: vi.fn(),
      onVersion: vi.fn(),
    }),
  );
}

it('keeps every selected signed response historical on screen and on paper after later corrections', () => {
  for (const latest of [2, 3, 4, 5]) {
    for (let chosen = 1; chosen <= latest; chosen++) {
      for (const status of ['current', 'superseded', 'withdrawn'] as const) {
        const detail = issued(chosen, latest, chosen === 1 ? 'complete' : 'correct', status);
        const supervisor = screen(detail, true);
        const member = screen(detail, false);
        const paper = render(h(PrintedCopy, { detail, blank: false }));
        for (const view of [member, supervisor, paper]) {
          expect(view).toContain('Response ' + chosen + ' of ' + latest);
          expect(view).toContain(chosen % 2 ? 'Pass' : 'Fail');
          expect(view.includes('Historical evidence.')).toBe(chosen !== latest);
          if (chosen !== latest) {
            expect(view).toContain(
              'Latest response ' + latest + ' · Corrected' + (latest % 2 ? '.' : ' · Exception.'),
            );
            expect(view).not.toContain('Approved copy');
          }
        }
        expect(member).not.toContain('Correct evidence');
        expect(supervisor.includes('Correct evidence')).toBe(chosen === latest);
        expect(paper.includes('WITHDRAWN')).toBe(status === 'withdrawn');
      }
    }
  }
});

it('keeps unsubmitted answers read-only across changed heads and withdraws every draft action', () => {
  for (const version of [1, 2, 3]) {
    for (const status of ['current', 'superseded', 'withdrawn'] as const) {
      for (const offset of [0, 1]) {
        const edits: ResponseEdits = {
          version: String(version - offset),
          linkId,
          correct: false,
          values: { finish: 'Pass' },
          note: 'Local gauge',
          reason: '',
          signed: true,
        };
        for (const supervisor of [false, true]) {
          const view = screen(issued(version, version, 'draft', status), supervisor, edits);
          const editable = status !== 'withdrawn' && offset === 0;
          expect(view).toContain('Local gauge');
          expect(view.includes('Save draft')).toBe(editable);
          expect(view.includes('Complete and sign')).toBe(editable);
          expect(view.includes('Discard local entries')).toBe(!editable);
          if (!editable) expect(view).toContain('read-only');
        }
      }
    }
  }
});

it('never relabels retained answers or notes as local work on a different issue', () => {
  for (const stage of ['draft', 'complete', 'correct'] as const) {
    for (const correct of [true, false]) {
      const detail = issued(2, 2, stage);
      const view = screen(detail, true, {
        linkId: '11111111-1111-4111-8111-111111111113',
        version: '2',
        correct,
        values: { finish: 'Pass' },
        note: 'Other serial notes',
        reason: 'Other serial reason',
        signed: true,
      });
      expect(view).toContain('belong to a different issue');
      expect(view).toContain('Hold for review');
      expect(view).toContain('Discard local entries');
      expect(view).not.toMatch(/Other serial|Save draft|Sign correction|Complete and sign/);
    }
  }
});

it('rechecks the original form selection and rejects a changed head or status before output', async () => {
  for (const status of ['current', 'superseded', 'withdrawn'] as const) {
    for (const newVersion of [1, 2, 3]) {
      const detail = issued(1, 1, 'complete');
      const next = issued(1, newVersion, 'complete', status);
      const read = vi
        .fn<ControlledClient['read']>()
        .mockResolvedValueOnce(detail)
        .mockResolvedValue(next);
      const refresh = selectedRecord({ read }, { link_id: linkId });
      await refresh(signal);
      expect(await refresh(signal)).toBe(next);
      const dirty = vi.fn();
      const proof = verifyOutput({ read }, detail, signal, dirty);
      if (newVersion === 1 && status === 'current') await expect(proof).resolves.toBe(next);
      else await expect(proof).rejects.toThrow(/changed/);
      expect(dirty).toHaveBeenCalledTimes(newVersion === 1 && status === 'current' ? 0 : 1);
      expect(read.mock.calls.map(([selection]) => selection)).toEqual([
        { link_id: linkId },
        { link_id: linkId, version: '1' },
        { link_id: linkId, version: '1' },
      ]);
    }
  }
});

it('compares missing and literal optional answers without collapsing the placeholder into a typed dash', () => {
  const optional = { ...field, kind: 'text' as const, required: false };
  for (const oldAnswer of [undefined, '—', 'No answer', '0']) {
    for (const savedAnswer of [undefined, '—', 'No answer', '0']) {
      const detail = issued(2, 2, 'correct');
      const old = issued(1, 2, 'complete');
      const optionalEntry = (entry: ControlledEntry, value?: string) => ({
        ...entry,
        exceptions: [],
        answers: value === undefined ? [] : [{ key: field.key, value }],
      });
      detail.definition.fields = [optional];
      detail.entry = optionalEntry(detail.entry!, savedAnswer);
      detail.link!.exceptions = [];
      vi.mocked(useControlledLoad).mockReturnValue({
        data: optionalEntry(old.entry!, oldAnswer),
        error: undefined,
        retry: vi.fn(),
      });
      const comparison = render(h(ResponseComparison, { detail, client, close: vi.fn() }));
      const row = comparison.match(
        /<tr data-changed="(true|false)"><th[^>]*>Surface[\s\S]*?<\/tr>/,
      );
      expect(row?.[1]).toBe(String(oldAnswer !== savedAnswer));
      if (oldAnswer === undefined || savedAnswer === undefined)
        expect(row?.[0]).toContain('<em>No answer</em>');
    }
  }
});

it('shows distinct typed limits and choices in revision comparison even when flattened text collides', () => {
  function compare(a: ControlledField, b: ControlledField) {
    const earlier = issued(1, 1, 'complete');
    const later = issued(1, 1, 'complete');
    earlier.definition.fields = [a];
    later.definition.fields = [b];
    const row = approvalChanges(earlier, later).find((row) => row.name === field.label)!;
    expect(row.changed).toBe(true);
    expect(row.before).not.toBe(row.after);
  }
  const count = { ...field, kind: 'integer' as const };
  for (const minimum of ['0', '1', '-4', '999999999999999']) {
    compare({ ...count, unit: 'At least ' + minimum }, { ...count, minimum });
    compare({ ...count, unit: 'mm · At least ' + minimum }, { ...count, unit: 'mm', minimum });
  }
  for (const split of ['Small', 'Side · A', '1']) {
    compare(
      { ...field, kind: 'choice', choices: ['Left / ' + split, 'Right'] },
      { ...field, kind: 'choice', choices: ['Left', split + ' / Right'] },
    );
  }
});

it('exports complete version sequences up to the native response limit and rejects a changing final read', async () => {
  for (const latest of [1, 2, 3, 499, 500, 501]) {
    const detail = issued(1, latest, 'complete');
    const read = vi
      .fn<ControlledClient['read']>()
      .mockImplementation(async ({ version }) =>
        issued(Number(version), latest, version === '1' ? 'complete' : 'correct'),
      );
    const progress = vi.fn();
    const operation = evidenceWorkbook({ read }, detail, signal, progress);
    if (latest === 501) {
      await expect(operation).rejects.toThrow(/500/);
      expect(read).not.toHaveBeenCalled();
      continue;
    }
    const [history, answers] = (await operation).sheets;
    expect(
      read.mock.calls.every(([target]) => target.for_export && target.link_id === linkId),
    ).toBe(true);
    expect(history.rows).toHaveLength(latest);
    expect(answers.rows).toHaveLength(latest);
    expect(answers.rows.map((row) => [row[0], row[1], row[7], row[12]])).toEqual(
      Array.from({ length: latest }, (_, i) => [
        linkId,
        String(i + 1),
        i % 2 ? 'Fail' : 'Pass',
        i % 2 ? 'Exception' : null,
      ]),
    );
    expect(progress).toHaveBeenLastCalledWith(latest, latest);
  }
  const original = issued(1, 1, 'complete');
  const read = vi
    .fn<ControlledClient['read']>()
    .mockResolvedValueOnce(original)
    .mockResolvedValueOnce(issued(1, 2, 'complete'));
  await expect(evidenceWorkbook({ read }, original, signal, vi.fn())).rejects.toThrow(/changed/);
});

it('stops form history at the first version beyond the native UTF-8 text budget', async () => {
  const choices = Array.from({ length: 20 }, (_, i) => '測'.repeat(118) + i);
  const fields: ControlledField[] = [
    field,
    ...Array.from({ length: 12 }, (_, i) => ({
      key: 'f' + i,
      label: 'Optional ' + i,
      kind: 'choice' as const,
      required: false,
      choices,
    })),
  ];
  function sample(v: number, latest: number) {
    const detail = issued(v, latest, v === 1 ? 'complete' : 'correct');
    detail.definition.fields = fields;
    return detail;
  }
  // Measure emitted cells independently. Version 1 is a completion, then
  // even/odd corrections alternate. The first three rows are historical.
  const pilot = await evidenceWorkbook(
    { read: async ({ version }) => sample(Number(version), 4) },
    sample(1, 4),
    signal,
    vi.fn(),
  );
  const [history, answers] = pilot.sheets;
  const sizes = [0, 1, 2].map((i) =>
    [history.rows[i], ...answers.rows.slice(i * fields.length, (i + 1) * fields.length)]
      .flat()
      .reduce<number>(
        (bytes, value) => bytes + (typeof value === 'string' ? Buffer.byteLength(value) : 0),
        0,
      ),
  );
  const limit = 24 * 1024 * 1024;
  let total = 0;
  let overflow = 0;
  for (let i = 1; i <= 500; i++) {
    const addedDigits = (String(i).length - 1) * (fields.length + 1);
    total += sizes[i === 1 ? 0 : i % 2 ? 2 : 1] + addedDigits;
    if (total > limit) {
      overflow = i;
      break;
    }
  }
  expect(overflow).toBeGreaterThan(3);
  expect(overflow).toBeLessThan(500);
  const read = vi
    .fn<ControlledClient['read']>()
    .mockImplementation(async ({ version }) => sample(Number(version), 500));
  const progress = vi.fn();
  await expect(evidenceWorkbook({ read }, sample(1, 500), signal, progress)).rejects.toThrow(
    '24 MiB',
  );
  expect(progress).toHaveBeenLastCalledWith(overflow - 1, 500);
  expect(read).toHaveBeenCalledTimes(overflow);
  expect(read.mock.lastCall?.[0]).toMatchObject({ version: String(overflow), for_export: true });
});
