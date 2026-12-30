import { afterEach, expect, it, vi } from 'vitest';
import type { SkillCoverage, TrainingEvent } from '../generated/types.gen';
import { LeanCommands } from '../leanCommands';
import { lean, type LeanOwner } from '../leanClient';
import { training } from '../skillsClient';
import {
  batchStatus,
  chooseRecord,
  commitBatch,
  inspectPdf,
  suggestedMatch,
  type CertificateRow,
} from './batch';

const context = {
  actor_sid: 'S-1-5-21-1-2-3-1001',
  instance_id: '11111111-1111-4111-8111-111111111111',
};
const envelope = { contract: 'companion-v1' as const, context };
const owner: LeanOwner = {
  context,
  commands: new LeanCommands(),
  supervise: true,
  purchasing: false,
  procedures: true,
  valid: () => true,
  lost: vi.fn(),
};
const signal = new AbortController().signal;
const day = '2026-12-25';
const t = (v: string) => v;
function pdf(name: string, id: string) {
  return new File(['%PDF-1.7\n', id, '\n%%EOF\n'], name, { type: 'application/pdf' });
}
function skill(person: string, skill_id = 'GAUGE'): SkillCoverage {
  return {
    target: {
      employee_id: person,
      employee: 'Same Name',
      skill_id,
      skill: 'Inspect clip',
      level: 3,
      station: 'Assembly',
      shift: 'Day',
    },
    version: '3',
    level: 3,
    assessed_on: day,
    expires_on: null,
    current_revision: null,
    assessed_revision: null,
    reverify_since: null,
    gaps: [],
  };
}
function grade(row: SkillCoverage): TrainingEvent {
  return {
    target: row.target,
    version: '2',
    recorded_by: context.actor_sid,
    recorded_at: day,
    assessment: { level: 3, assessed_on: day, kind: 'observed', evidence: 'Reviewed' },
  };
}
function server() {
  const history = new Map<string, TrainingEvent>();
  const tests = ['E1', 'E10', 'E2'].map((id) => skill(id));
  for (const record of tests) history.set(record.target.employee_id, grade(record));
  vi.spyOn(lean, 'skills').mockResolvedValue({
    ...envelope,
    today: day,
    items: tests,
    next_offset: null,
  });
  vi.spyOn(lean, 'history').mockImplementation(async (_, key) => {
    const evidence = history.get(key.employee_id)!;
    return {
      ...envelope,
      today: day,
      next_offset: null,
      events: key.version
        ? [evidence]
        : [{ ...evidence, version: '3', assessment: null }, evidence],
    };
  });
  const files = new Map<string, string[]>();
  const uploads = vi.spyOn(training, 'upload').mockImplementation(async (_, body) => {
    const event = history.get(body.employee_id)!;
    const parts = files.get(body.employee_id) ?? [];
    files.set(body.employee_id, parts);
    parts[body.offset / 184320] = body.data_base64;
    expect(body.expected_version).toBe('3');
    expect(body).not.toHaveProperty('filename');
    const bytes = body.offset + atob(body.data_base64).length;
    if (bytes === body.file.byte_length) {
      expect(body.assessment_version).toBe('2');
      event.certificate_addendum = {
        file: body.file,
        uploaded_by: context.actor_sid,
        uploaded_at: day,
      };
    } else expect(body).not.toHaveProperty('assessment_version');
    return { ...envelope, reference: body.upload_id, revision: String(bytes), outcome: 'saved' };
  });
  const download = vi.spyOn(training, 'file').mockImplementation(async (_, body) => {
    expect(body.version).toBe('2');
    const record = history.get(body.employee_id)!;
    return {
      ...envelope,
      ...body,
      skill_id: body.skill_id ?? null,
      file: record.certificate_addendum!.file,
      data_base64: files.get(body.employee_id)![(body.offset ?? 0) / 184320],
    };
  });
  return { history, uploads, download, tests };
}
afterEach(() => {
  vi.restoreAllMocks();
});

it('never guesses from a person name, a partial ID, a corrupt file or the wrong media type', async () => {
  const { uploads } = server();
  expect(suggestedMatch('E1__GAUGE.PDF')).toEqual({ employee_id: 'E1', skill_id: 'GAUGE' });
  for (const name of ['Same Name.pdf', 'E1.pdf', 'E1__GAUGE__LATEST.pdf', 'path/E1__GAUGE.pdf'])
    expect(suggestedMatch(name)).toBeNull();
  const matched = await inspectPdf(owner, pdf('E1__GAUGE.pdf', 'a'), signal);
  expect(matched.match).toMatchObject({
    employee_id: 'E1',
    assessment_version: '2',
    expected_version: '3',
  });
  expect(matched.checked).toBe(false);
  for (const file of [
    pdf('E1__GAUGE.png', 'a'),
    new File(['bad'], 'bad.pdf', { type: 'application/pdf' }),
    new File(['%PDF-1.4'], 'cut.pdf', { type: 'application/pdf' }),
    new File(['%PDF-1.4\n%%EOF'], 'x.pdf', { type: 'image/png' }),
  ]) {
    expect((await inspectPdf(owner, file, signal)).state).toBe('invalid');
  }
  for (const name of ['Same Name.pdf', 'E__GAUGE.pdf'])
    expect((await inspectPdf(owner, pdf(name, 'a'), signal)).state).toBe('unmatched');
  expect(uploads).not.toHaveBeenCalled();
});
it('finds duplicates by bytes, blocks two assignments to one result, and never grades a person', async () => {
  const { uploads, tests } = server();
  const same = await inspectPdf(owner, pdf('E1__GAUGE.pdf', 'clip'), signal);
  const dup = await inspectPdf(owner, pdf('E2__GAUGE.pdf', 'clip'), signal);
  expect(batchStatus([same, dup], dup)).toBe('duplicate');
  const other = await inspectPdf(owner, pdf('other.pdf', 'another'), signal);
  const mapped = await chooseRecord(owner, other, tests[0], signal);
  expect(batchStatus([same, mapped], mapped)).toBe('collision');
  expect(mapped.checked).toBe(false);
  await commitBatch(
    owner,
    [same, mapped, dup],
    signal,
    () => {},
    () => {},
    t,
  );
  expect(uploads).not.toHaveBeenCalled();
  const missing = await chooseRecord(
    owner,
    other,
    { ...tests[1], level: null, assessed_on: null },
    signal,
  );
  expect(missing.state).toBe('unassessed');
});
it('uploads only reviewed rows, verifies each original, and retries only missing confirmations', async () => {
  const { uploads, download } = server();
  const rows = await Promise.all(
    ['E1', 'E2', 'E10'].map(async (id, i) => ({
      ...(await inspectPdf(
        owner,
        pdf(id + '__GAUGE.pdf', i === 0 ? 'X'.repeat(184320) : id),
        signal,
      )),
      checked: i < 2,
    })),
  );
  const update = (row: CertificateRow) => {
    rows[rows.findIndex((other) => other.id === row.id)] = row;
  };
  download.mockRejectedValueOnce(new Error('reply dropped'));
  await commitBatch(owner, rows, signal, update, () => {}, t);
  expect(rows.map((row) => row.state)).toEqual(['retry', 'attached', 'ready']);
  expect(uploads.mock.calls.map(([, b]) => b.employee_id)).toEqual(['E1', 'E1', 'E2']);
  await commitBatch(owner, rows, signal, update, () => {}, t);
  expect(rows.map((row) => row.state)).toEqual(['attached', 'attached', 'ready']);
  expect(uploads).toHaveBeenCalledTimes(3);
  expect(download).toHaveBeenCalledTimes(4);
});
it('stops before a stale, revoked or already occupied grade and never exposes another employee', async () => {
  const { history, uploads, tests } = server();
  const first = await inspectPdf(owner, pdf('E1__GAUGE.pdf', 'ok'), signal);
  const old = history.get('E1')!;
  old.assessment!.certificate = first.selected!.file;
  expect((await chooseRecord(owner, first, tests[0], signal)).state).toBe('occupied');
  history.set('E1', { ...grade(tests[0]), version: '3' });
  const update = vi.fn();
  await commitBatch(owner, [{ ...first, checked: true }], signal, update, () => {}, t);
  expect(update).toHaveBeenCalledWith(
    expect.objectContaining({ state: 'changed', checked: false }),
  );
  await expect(
    commitBatch(
      { ...owner, supervise: false },
      [{ ...first, checked: true }],
      signal,
      update,
      () => {},
      t,
    ),
  ).rejects.toThrow();
  expect(uploads).not.toHaveBeenCalled();
});
